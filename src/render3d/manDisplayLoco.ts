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
const MAX_LAG_TILES = 0.5
const ARRIVE_EPS = 0.02
const SPEED_JITTER = 0.05
/** Sub-samples per tile-edge for the string-pulled polyline. */
const EDGE_SAMPLES = 6

export interface LocoState {
  x: number
  y: number
  yaw: number
  /** Ground speed in tiles/sec (includes simSpeed). */
  groundSpeed: number
  /** True when fully stopped on the sim tile. */
  arrived: boolean
}

/**
 * Render-only locomotion: string-pulled path (walkability-safe), ease,
 * capped turn rate, lag cap. Sim tile path / timing stay authoritative.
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
  /** Recent tile centres (for string-pull look-ahead). */
  private readonly history: { x: number; y: number }[] = []
  /** Dense samples for the active path (walkability-validated). */
  private samples: { x: number; y: number }[] = []
  private sampleI = 0
  private jitter = 1
  private seed = 0
  /** Desired facing for this frame (applied once in update). */
  private faceYaw: number | null = null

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
      this.refreshJitter(man.x, man.y)
      this.rebuildSamples(world)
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

    if (this.samples.length < 2) this.rebuildSamples(world)

    const sick = man.walkSpeedFactor
    const base =
      (scared ? RUN_TILES_PER_SEC : WALK_TILES_PER_SEC) * sick * this.jitter

    const simTarget = man.moving
      ? man.renderPos()
      : { x: man.x, y: man.y }
    const lagToSim = Math.hypot(simTarget.x - this.x, simTarget.y - this.y)
    const queueDepth = this.waypoints.length
    const movingVisually =
      queueDepth > 0 ||
      man.moving ||
      Math.hypot(man.x - this.x, man.y - this.y) > ARRIVE_EPS

    let desired = movingVisually ? base * simSpeed : 0

    const look = this.peekDirection()
    if (look) {
      const targetYaw = Math.atan2(look.dx, look.dy)
      this.faceYaw = targetYaw
      const turn = absAngleDiff(this.yaw, targetYaw)
      if (turn > SHARP_TURN_RAD) desired *= SHARP_TURN_SLOW
    }

    if (lagToSim > MAX_LAG_TILES) {
      desired = Math.max(
        desired,
        base * simSpeed * (1 + (lagToSim - MAX_LAG_TILES) * 2),
      )
    }

    const alpha = 1 - Math.exp(-Math.max(0, dt) / EASE_TAU_S)
    this.visualSpeed += (desired - this.visualSpeed) * alpha
    if (this.visualSpeed < 1e-4) this.visualSpeed = 0

    let travel = this.visualSpeed * Math.max(0, dt)

    if (lagToSim > MAX_LAG_TILES + 1e-3 && man.moving && queueDepth <= 1) {
      travel = Math.max(travel, lagToSim - MAX_LAG_TILES)
    }

    this.advanceAlongSamples(travel, world)

    // One capped turn per frame (never per micro-step).
    if (this.faceYaw !== null) this.turnToward(this.faceYaw, dt)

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
      } else if (this.samples.length < 2) {
        const step = Math.min(d, Math.max(this.visualSpeed * dt, d * alpha))
        this.x += (dx / d) * step
        this.y += (dy / d) * step
        this.turnToward(Math.atan2(dx, dy), dt)
      }
    }

    const groundSpeed =
      this.visualSpeed > 1e-4
        ? this.visualSpeed
        : Math.hypot(man.x - this.x, man.y - this.y) > ARRIVE_EPS
          ? this.visualSpeed
          : 0

    return {
      x: this.x,
      y: this.y,
      yaw: this.yaw,
      groundSpeed,
      arrived: !man.moving && this.waypoints.length === 0 && groundSpeed < 1e-3,
    }
  }

  /**
   * Seed feet + waypoint queue. If the sim is already mid-stride, queue the
   * destination so we never skip the first tile (that skip caused diagonal
   * shortcuts through trees).
   */
  private bootstrap(man: Man): void {
    if (man.moving) {
      this.x = man.fromX
      this.y = man.fromY
      this.waypoints.push({ x: man.x, y: man.y })
      this.history.push({ x: man.fromX, y: man.fromY })
      this.faceYaw = Math.atan2(man.x - man.fromX, man.y - man.fromY)
      if (Number.isFinite(this.faceYaw)) this.yaw = this.faceYaw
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
   * Build samples for the NEXT waypoint only.
   * Corridor-safe quadratic chamfer (stays inside the two tiles of this edge)
   * so turns read as curves without clipping blockers. Falls back to a
   * densified straight edge when the chamfer would leave the corridor.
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
    const ahead = this.waypoints.length >= 2 ? this.waypoints[1]! : null

    const curved = corridorCurve(from, to, anchor, ahead, world)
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

  private advanceAlongSamples(travel: number, world: World): void {
    if (travel <= 0) return
    let remaining = travel
    let guard = 64
    while (remaining > 1e-6 && guard-- > 0) {
      if (this.sampleI >= this.samples.length - 1) {
        if (this.waypoints.length === 0) break
        const arrived = this.waypoints.shift()!
        this.x = arrived.x
        this.y = arrived.y
        this.pushHistory(arrived.x, arrived.y)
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

      // Facing is applied once per frame in update(); only record intent here.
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
    // Upcoming turn: pull the control point into the inside of the L, still
    // inside this edge's two tiles.
    if (Math.abs(cross) > 0.05) {
      const ilen = Math.hypot(ix, iy) || 1
      const olen = Math.hypot(ox, oy) || 1
      ctrl = {
        x: to.x - (ix / ilen) * 0.35 + (ox / olen) * 0.2,
        y: to.y - (iy / ilen) * 0.35 + (oy / olen) * 0.2,
      }
      // Soften: blend toward mid so we don't over-chamfer.
      ctrl.x = mid.x * 0.35 + ctrl.x * 0.65
      ctrl.y = mid.y * 0.35 + ctrl.y * 0.65
    }
  }

  // Keep control point inside the corridor of tileA ∪ tileB (= `to`).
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
  // Project onto the segment a→b (safe centre-line).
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

  // Exact diagonal between tile centres: require both ortho corner cells.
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
