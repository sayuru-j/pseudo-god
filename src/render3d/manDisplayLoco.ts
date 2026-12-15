import type { Man } from '../man'
import type { World } from '../world'
import { WALK_SPEED_MPS, TILE_METERS } from '../iso'

/** Visual walk rate at 1× — matches sim TILE_WALK_SECONDS. */
export const WALK_TILES_PER_SEC = WALK_SPEED_MPS / TILE_METERS
export const RUN_TILES_PER_SEC = WALK_TILES_PER_SEC * 1.85

const EASE_TAU_S = 0.3
const TURN_RATE_RAD_S = Math.PI * 2 // 360°/s
const SHARP_TURN_RAD = (120 * Math.PI) / 180
const SHARP_TURN_SLOW = 0.4
const ARRIVE_EPS = 0.02
const SPEED_JITTER = 0.05
/** Sub-samples per tile-edge for the curve polyline. */
const EDGE_SAMPLES = 8
/** EMA blend for waypoint-push intervals. */
const INTERVAL_EMA_ALPHA = 0.35
const CADENCE_MIN_FACTOR = 0.35
const CADENCE_MAX_FACTOR = 1.2

export interface LocoState {
  x: number
  y: number
  yaw: number
  /** Actual distance moved this frame / dt (0 if he didn't move). */
  groundSpeed: number
  /** True when fully stopped on the sim tile. */
  arrived: boolean
}

/**
 * Render-only locomotion: hold-back buffer (always know the next tile),
 * cadence-matched speed, Catmull-Rom with look-ahead, ease, capped turn.
 * Sim tile path / timing stay authoritative.
 */
export class ManDisplayLoco {
  private ready = false
  private x = 0
  private y = 0
  private yaw = Math.PI / 4
  private visualSpeed = 0
  private readonly waypoints: { x: number; y: number }[] = []
  private lastSimX = Number.NaN
  private lastSimY = Number.NaN
  /** Recent tile centres for Catmull-Rom `prev`. */
  private readonly history: { x: number; y: number }[] = []
  /** Dense samples for the active segment (walkability-validated). */
  private samples: { x: number; y: number }[] = []
  private sampleI = 0
  private jitter = 1
  private seed = 0
  /** Desired facing for this frame (applied once in update). */
  private faceYaw: number | null = null

  /** Accumulated real time (seconds) for cadence measurement. */
  private clock = 0
  private lastPushClock = -1
  /** EMA of real-time interval between waypoint pushes. */
  private intervalEma = -1
  private logAcc = 0

  reset(seed: number): void {
    this.ready = false
    this.waypoints.length = 0
    this.history.length = 0
    this.samples = []
    this.sampleI = 0
    this.visualSpeed = 0
    this.lastSimX = Number.NaN
    this.lastSimY = Number.NaN
    this.seed = seed >>> 0
    this.jitter = 1
    this.faceYaw = null
    this.clock = 0
    this.lastPushClock = -1
    this.intervalEma = -1
    this.logAcc = 0
  }

  /**
   * Advance one frame. `simSpeed` scales motion with the clock;
   * returns ground speed for animation sync.
   */
  update(
    man: Man,
    world: World,
    dt: number,
    simSpeed: number,
    scared: boolean,
  ): LocoState {
    this.faceYaw = null
    const dtClamped = Math.max(0, dt)
    this.clock += dtClamped

    if (!this.ready) {
      this.bootstrap(man)
      return {
        x: this.x,
        y: this.y,
        yaw: this.yaw,
        groundSpeed: 0,
        arrived: !man.moving,
      }
    }

    // Pull new sim destinations into the queue (authoritative tile path).
    if (man.x !== this.lastSimX || man.y !== this.lastSimY) {
      this.waypoints.push({ x: man.x, y: man.y })
      this.lastSimX = man.x
      this.lastSimY = man.y
      this.noteWaypointPush()
      this.refreshJitter(man.x, man.y)
      // Rebuild only when we have look-ahead (or flushing) and no active samples.
      if (this.samples.length < 2 && this.canAdvance(man)) {
        this.rebuildSamples(world)
      }
    }

    // Pick/gather: freeze on the sim tile so the pick clip isn't walked over.
    if (man.isGathering || man.action === 'gather') {
      this.waypoints.length = 0
      this.samples = []
      this.sampleI = 0
      this.visualSpeed = 0
      this.x = man.x
      this.y = man.y
      this.lastSimX = man.x
      this.lastSimY = man.y
      return {
        x: this.x,
        y: this.y,
        yaw: this.yaw,
        groundSpeed: 0,
        arrived: true,
      }
    }

    const paused = simSpeed <= 1e-6
    if (paused) {
      return {
        x: this.x,
        y: this.y,
        yaw: this.yaw,
        groundSpeed: 0,
        arrived: false,
      }
    }

    const sick = man.walkSpeedFactor
    const base =
      (scared ? RUN_TILES_PER_SEC : WALK_TILES_PER_SEC) * sick * this.jitter
    const canAdvance = this.canAdvance(man)

    if (canAdvance && this.samples.length < 2) this.rebuildSamples(world)

    // Cadence: one tile in roughly the measured push interval.
    const segLen = this.nextSegmentLength()
    const interval =
      this.intervalEma > 0.05 ? this.intervalEma : segLen / Math.max(base, 1e-3)
    let cadence = segLen / interval
    cadence = Math.min(
      CADENCE_MAX_FACTOR * base,
      Math.max(CADENCE_MIN_FACTOR * base, cadence),
    )

    // Hold-back: while waiting for look-ahead, keep visualSpeed near cadence
    // (no collapse → spike). Only travel when canAdvance.
    let desired = 0
    if (canAdvance && this.waypoints.length > 0) {
      desired = cadence * simSpeed
    } else if (man.moving && this.waypoints.length > 0) {
      // Stalled briefly for look-ahead — hold speed target, don't move yet.
      desired = cadence * simSpeed
    } else if (
      !man.moving &&
      this.waypoints.length === 0 &&
      Math.hypot(man.x - this.x, man.y - this.y) > ARRIVE_EPS
    ) {
      desired = cadence * simSpeed
    }

    const look = this.peekDirection()
    if (look) {
      const targetYaw = Math.atan2(look.dx, look.dy)
      this.faceYaw = targetYaw
      const turn = absAngleDiff(this.yaw, targetYaw)
      if (turn > SHARP_TURN_RAD) desired *= SHARP_TURN_SLOW
    }

    const alpha = 1 - Math.exp(-dtClamped / EASE_TAU_S)
    this.visualSpeed += (desired - this.visualSpeed) * alpha
    if (this.visualSpeed < 1e-4) this.visualSpeed = 0

    const x0 = this.x
    const y0 = this.y

    if (canAdvance) {
      const travel = this.visualSpeed * dtClamped
      this.advanceAlongSamples(travel, world, man)
    }

    // One capped turn per frame (never per micro-step).
    if (this.faceYaw !== null) this.turnToward(this.faceYaw, dtClamped)

    if (!man.moving && this.waypoints.length === 0) {
      const dx = man.x - this.x
      const dy = man.y - this.y
      const d = Math.hypot(dx, dy)
      if (d <= ARRIVE_EPS || this.visualSpeed < 1e-3) {
        this.x = man.x
        this.y = man.y
        this.visualSpeed = 0
        this.samples = []
        this.sampleI = 0
      } else {
        const step = Math.min(d, Math.max(this.visualSpeed * dtClamped, d * alpha))
        this.x += (dx / d) * step
        this.y += (dy / d) * step
        this.turnToward(Math.atan2(dx, dy), dtClamped)
      }
    }

    const moved = Math.hypot(this.x - x0, this.y - y0)
    const groundSpeed = dtClamped > 1e-6 && moved > 1e-6 ? moved / dtClamped : 0

    this.logAcc += dtClamped
    if (this.logAcc >= 1) {
      this.logAcc = 0
      console.info(
        `[render3d] loco vSpeed=${this.visualSpeed.toFixed(3)} gSpeed=${groundSpeed.toFixed(3)} queue=${this.waypoints.length} moved=${moved.toFixed(4)}`,
      )
    }

    return {
      x: this.x,
      y: this.y,
      yaw: this.yaw,
      groundSpeed,
      arrived: !man.moving && this.waypoints.length === 0 && groundSpeed < 1e-3,
    }
  }

  /**
   * Hold-back: while the sim is walking we need look-ahead (queue ≥ 2).
   * When the sim has stopped, flush whatever remains.
   */
  private canAdvance(man: Man): boolean {
    if (!man.moving) return this.waypoints.length > 0
    return this.waypoints.length >= 2
  }

  private noteWaypointPush(): void {
    if (this.lastPushClock >= 0) {
      const interval = this.clock - this.lastPushClock
      if (interval > 0.05) {
        this.intervalEma =
          this.intervalEma < 0
            ? interval
            : this.intervalEma * (1 - INTERVAL_EMA_ALPHA) +
              interval * INTERVAL_EMA_ALPHA
      }
    }
    this.lastPushClock = this.clock
  }

  private nextSegmentLength(): number {
    const next = this.waypoints[0]
    if (!next) return 1
    const ax =
      this.history.length > 0
        ? this.history[this.history.length - 1]!.x
        : Math.round(this.x)
    const ay =
      this.history.length > 0
        ? this.history[this.history.length - 1]!.y
        : Math.round(this.y)
    const len = Math.hypot(next.x - ax, next.y - ay)
    return Math.max(len, 1e-3)
  }

  /**
   * Seed feet + waypoint queue. If the sim is already mid-stride, queue the
   * destination so we never skip the first tile.
   */
  private bootstrap(man: Man): void {
    if (man.moving) {
      this.x = man.fromX
      this.y = man.fromY
      this.waypoints.push({ x: man.x, y: man.y })
      this.history.push({ x: man.fromX, y: man.fromY })
      this.faceYaw = Math.atan2(man.x - man.fromX, man.y - man.fromY)
      if (Number.isFinite(this.faceYaw)) this.yaw = this.faceYaw
      this.noteWaypointPush()
    } else {
      const p = man.renderPos()
      this.x = p.x
      this.y = p.y
      this.history.push({ x: man.x, y: man.y })
    }
    this.lastSimX = man.x
    this.lastSimY = man.y
    this.refreshJitter(man.x, man.y)
    this.ready = true
  }

  private refreshJitter(tx: number, ty: number): void {
    let h =
      (this.seed ^
        Math.imul(tx + 1, 0x85ebca6b) ^
        Math.imul(ty + 1, 0xc2b2ae35)) >>>
      0
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0
    const u = (h >>> 0) / 4294967296
    this.jitter = 1 + (u - 0.5) * 2 * SPEED_JITTER
  }

  /**
   * Catmull-Rom through [prev, from, to, ahead] with corridor/walkability
   * checks; fall back to chamfer, then straight.
   */
  private rebuildSamples(world: World): void {
    const next = this.waypoints[0]
    if (!next) {
      this.samples = []
      this.sampleI = 0
      return
    }

    const anchor =
      this.history.length > 0
        ? this.history[this.history.length - 1]!
        : { x: Math.round(this.x), y: Math.round(this.y) }
    const from = { x: this.x, y: this.y }
    const to = { x: next.x, y: next.y }
    const ahead =
      this.waypoints.length >= 2
        ? this.waypoints[1]!
        : { x: to.x * 2 - anchor.x, y: to.y * 2 - anchor.y }
    const prev =
      this.history.length >= 2
        ? this.history[this.history.length - 2]!
        : { x: anchor.x * 2 - to.x, y: anchor.y * 2 - to.y }

    const cr = catmullRomSegment(prev, from, to, ahead, anchor, world)
    if (cr) {
      this.samples = cr
    } else {
      const curved = corridorCurve(from, to, anchor, this.waypoints[1] ?? null, world)
      if (curved) {
        this.samples = curved
      } else if (segmentWalkable(world, from.x, from.y, to.x, to.y)) {
        this.samples = densify(from, to, EDGE_SAMPLES)
      } else {
        this.samples = densify(
          { x: anchor.x, y: anchor.y },
          { x: next.x, y: next.y },
          EDGE_SAMPLES,
        )
        this.samples[0] = { x: this.x, y: this.y }
      }
    }
    this.sampleI = 0
  }

  private peekDirection(): { dx: number; dy: number } | null {
    if (this.samples.length >= 2) {
      const a = this.samples[Math.min(this.sampleI, this.samples.length - 2)]!
      const b = this.samples[Math.min(this.sampleI + 1, this.samples.length - 1)]!
      const dx = b.x - a.x
      const dy = b.y - a.y
      if (Math.hypot(dx, dy) > 1e-6) return { dx, dy }
    }
    if (this.waypoints.length > 0) {
      const w = this.waypoints[0]!
      return { dx: w.x - this.x, dy: w.y - this.y }
    }
    return null
  }

  private advanceAlongSamples(travel: number, world: World, man: Man): void {
    if (travel <= 0) return
    let remaining = travel
    let guard = 64
    while (remaining > 1e-6 && guard-- > 0) {
      if (this.sampleI >= this.samples.length - 1) {
        if (this.waypoints.length === 0) break
        // Hold-back: don't consume into a segment without look-ahead while sim walks.
        if (man.moving && this.waypoints.length < 2) break

        const arrived = this.waypoints.shift()!
        // Never move backward: only snap forward onto the waypoint.
        const dx = arrived.x - this.x
        const dy = arrived.y - this.y
        if (dx * dx + dy * dy > 1e-10) {
          this.x = arrived.x
          this.y = arrived.y
        }
        this.pushHistory(arrived.x, arrived.y)

        if (!this.canAdvance(man)) {
          this.samples = []
          this.sampleI = 0
          break
        }
        this.rebuildSamples(world)
        if (this.samples.length < 2) break
        continue
      }

      const b = this.samples[this.sampleI + 1]!
      const dx = b.x - this.x
      const dy = b.y - this.y
      const dist = Math.hypot(dx, dy)
      if (dist < 1e-6) {
        this.sampleI += 1
        continue
      }

      // Curve tangent → facing (applied once per frame in update).
      this.faceYaw = Math.atan2(dx, dy)

      if (remaining >= dist) {
        this.x = b.x
        this.y = b.y
        remaining -= dist
        this.sampleI += 1
      } else {
        this.x += (dx / dist) * remaining
        this.y += (dy / dist) * remaining
        remaining = 0
      }
    }
  }

  private pushHistory(x: number, y: number): void {
    const last = this.history[this.history.length - 1]
    if (last && last.x === x && last.y === y) return
    this.history.push({ x, y })
    if (this.history.length > 8) this.history.shift()
  }

  private turnToward(targetYaw: number, dt: number): void {
    let diff = targetYaw - this.yaw
    while (diff > Math.PI) diff -= Math.PI * 2
    while (diff < -Math.PI) diff += Math.PI * 2
    const maxStep = TURN_RATE_RAD_S * Math.max(0, dt)
    if (Math.abs(diff) <= maxStep) this.yaw = targetYaw
    else this.yaw += Math.sign(diff) * maxStep
  }
}

function densify(
  a: { x: number; y: number },
  b: { x: number; y: number },
  steps: number,
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  const n = Math.max(2, steps)
  for (let i = 0; i <= n; i++) {
    const t = i / n
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  }
  return out
}

function catmullRom1d(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  t: number,
): number {
  const t2 = t * t
  const t3 = t2 * t
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  )
}

/**
 * Catmull-Rom from `from`→`to` with control `prev`/`ahead`.
 * Samples must stay in the corridor of tileA∪to and pass walkability.
 */
function catmullRomSegment(
  prev: { x: number; y: number },
  from: { x: number; y: number },
  to: { x: number; y: number },
  ahead: { x: number; y: number },
  tileA: { x: number; y: number },
  world: World,
): { x: number; y: number }[] | null {
  const curve: { x: number; y: number }[] = []
  for (let i = 0; i <= EDGE_SAMPLES; i++) {
    const t = i / EDGE_SAMPLES
    const x = catmullRom1d(prev.x, from.x, to.x, ahead.x, t)
    const y = catmullRom1d(prev.y, from.y, to.y, ahead.y, t)
    if (!inCorridor(x, y, tileA, to) || !world.isWalkable(Math.round(x), Math.round(y))) {
      return null
    }
    if (i > 0 && !segmentWalkable(world, curve[i - 1]!.x, curve[i - 1]!.y, x, y)) {
      return null
    }
    curve.push({ x, y })
  }
  return curve.length >= 2 ? curve : null
}

/**
 * Quadratic bezier from `from` → `to` with a turn chamfer that stays inside
 * the union of the two tile squares for this edge (never the blocked diagonal).
 */
function corridorCurve(
  from: { x: number; y: number },
  to: { x: number; y: number },
  tileA: { x: number; y: number },
  ahead: { x: number; y: number } | null,
  world: World,
): { x: number; y: number }[] | null {
  const mid = { x: (from.x + to.x) * 0.5, y: (from.y + to.y) * 0.5 }
  let ctrl = { ...mid }

  if (ahead) {
    const ix = to.x - from.x
    const iy = to.y - from.y
    const ox = ahead.x - to.x
    const oy = ahead.y - to.y
    const cross = ix * oy - iy * ox
    if (Math.abs(cross) > 0.05) {
      const ilen = Math.hypot(ix, iy) || 1
      const olen = Math.hypot(ox, oy) || 1
      ctrl = {
        x: to.x - (ix / ilen) * 0.35 + (ox / olen) * 0.2,
        y: to.y - (iy / ilen) * 0.35 + (oy / olen) * 0.2,
      }
      ctrl.x = mid.x * 0.35 + ctrl.x * 0.65
      ctrl.y = mid.y * 0.35 + ctrl.y * 0.65
    }
  }

  ctrl = clampToCorridor(ctrl, tileA, to)

  const curve: { x: number; y: number }[] = []
  for (let i = 0; i <= EDGE_SAMPLES; i++) {
    const t = i / EDGE_SAMPLES
    const u = 1 - t
    const x = u * u * from.x + 2 * u * t * ctrl.x + t * t * to.x
    const y = u * u * from.y + 2 * u * t * ctrl.y + t * t * to.y
    if (!inCorridor(x, y, tileA, to) || !world.isWalkable(Math.round(x), Math.round(y))) {
      return null
    }
    if (i > 0 && !segmentWalkable(world, curve[i - 1]!.x, curve[i - 1]!.y, x, y)) {
      return null
    }
    curve.push({ x, y })
  }
  return curve.length >= 2 ? curve : null
}

function inCorridor(
  x: number,
  y: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
): boolean {
  return inTileSquare(x, y, a) || inTileSquare(x, y, b)
}

function inTileSquare(x: number, y: number, t: { x: number; y: number }): boolean {
  return Math.abs(x - t.x) <= 0.5 + 1e-4 && Math.abs(y - t.y) <= 0.5 + 1e-4
}

function clampToCorridor(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number } {
  if (inCorridor(p.x, p.y, a, b)) return p
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy || 1
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  t = Math.min(1, Math.max(0, t))
  return { x: a.x + dx * t, y: a.y + dy * t }
}

/**
 * True if every grid cell the segment touches is walkable.
 * Blocks diagonal corner-cuts through trees/rocks.
 */
function segmentWalkable(
  world: World,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  for (const cell of supercoverCells(x0, y0, x1, y1)) {
    if (!world.isWalkable(cell.x, cell.y)) return false
  }
  return true
}

/** All unit grid cells a continuous segment touches. */
function supercoverCells(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = []
  const seen = new Set<string>()
  const add = (ix: number, iy: number): void => {
    const key = `${ix},${iy}`
    if (seen.has(key)) return
    seen.add(key)
    cells.push({ x: ix, y: iy })
  }

  const dist = Math.hypot(x1 - x0, y1 - y0)
  const steps = Math.max(2, Math.ceil(dist * 8))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const x = x0 + (x1 - x0) * t
    const y = y0 + (y1 - y0) * t
    add(Math.round(x), Math.round(y))
    add(Math.floor(x + 1e-6), Math.floor(y + 1e-6))
  }

  const ax = Math.round(x0)
  const ay = Math.round(y0)
  const bx = Math.round(x1)
  const by = Math.round(y1)
  if (Math.abs(bx - ax) === 1 && Math.abs(by - ay) === 1) {
    add(ax, by)
    add(bx, ay)
  }
  return cells
}

function absAngleDiff(a: number, b: number): number {
  let d = b - a
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return Math.abs(d)
}
