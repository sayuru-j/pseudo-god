/**
 * Headless check: hold-back + cadence + no rewind + groundSpeed truth.
 */
import { ManDisplayLoco, WALK_TILES_PER_SEC } from '../src/render3d/manDisplayLoco.ts'
import { World } from '../src/world.ts'
import { Man } from '../src/man.ts'
import { TILE_WALK_SECONDS } from '../src/iso.ts'

const world = new World(1000)
const man = new Man(world.spawn)
const loco = new ManDisplayLoco()
loco.reset(world.seed)

const path: { x: number; y: number }[] = [{ x: man.x, y: man.y }]
let cx = man.x
let cy = man.y
for (let i = 0; i < 16; i++) {
  const opts = world.walkableNeighbours({ x: cx, y: cy })
  if (!opts.length) break
  const prev = path.length >= 2 ? path[path.length - 2]! : null
  opts.sort((a, b) => {
    if (!prev) return 0
    const da =
      Math.abs(a.x - (cx + (cx - prev.x))) + Math.abs(a.y - (cy + (cy - prev.y)))
    const db =
      Math.abs(b.x - (cx + (cx - prev.x))) + Math.abs(b.y - (cy + (cy - prev.y)))
    return da - db
  })
  const n = opts[0]!
  cx = n.x
  cy = n.y
  path.push({ x: cx, y: cy })
}

console.log('spawn', man.x, man.y, 'pathLen', path.length, 'WALK_TPS', WALK_TILES_PER_SEC)

const dt = 1 / 60
let pathI = 1
let maxYawStep = 0
let prevYaw = NaN
let rewindHits = 0
let stillWhileMoving = 0
let stillWhileMovingFrames = 0
let movingFrames = 0
let prevX = man.x
let prevY = man.y
const notes: string[] = []

for (let frame = 0; frame < 60 * 40; frame++) {
  if (man.moving) {
    man.advanceMove(dt / TILE_WALK_SECONDS)
  } else if (pathI < path.length) {
    man.beginMove(path[pathI]!)
    pathI += 1
  }

  const s = loco.update(man, world, dt, 1, false)

  if (man.moving) {
    movingFrames += 1
    if (s.groundSpeed < 1e-4) {
      stillWhileMoving += 1
      stillWhileMovingFrames += 1
    }
  }

  const step = Math.hypot(s.x - prevX, s.y - prevY)
  // Dot with recent travel — crude rewind check vs last waypoint direction
  if (step > 1e-4 && pathI >= 2) {
    const goal = path[Math.min(pathI - 1, path.length - 1)]!
    const toGoal = Math.hypot(goal.x - prevX, goal.y - prevY)
    const toGoal2 = Math.hypot(goal.x - s.x, goal.y - s.y)
    if (toGoal2 > toGoal + 0.05) rewindHits += 1
  }
  prevX = s.x
  prevY = s.y

  if (!Number.isNaN(prevYaw)) {
    let d = s.yaw - prevYaw
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    maxYawStep = Math.max(maxYawStep, Math.abs(d))
  }
  prevYaw = s.yaw

  if (frame % 60 === 0) {
    notes.push(
      `t=${(frame / 60).toFixed(0)}s pos=${s.x.toFixed(2)},${s.y.toFixed(2)} g=${s.groundSpeed.toFixed(3)} arr=${s.arrived} simMoving=${man.moving}`,
    )
  }
}

console.log({
  movingFrames,
  stillWhileMovingFrames,
  stillRatio: movingFrames ? stillWhileMovingFrames / movingFrames : 0,
  rewindHits,
  maxYawStepDeg: (maxYawStep * 180) / Math.PI,
})
console.log(notes.join('\n'))
