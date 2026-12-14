/**
 * Headless check: ManDisplayLoco groundSpeed / yaw / walkability.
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
  // Prefer continuing forward when possible.
  const prev = path.length >= 2 ? path[path.length - 2]! : null
  opts.sort((a, b) => {
    if (!prev) return 0
    const da = Math.abs(a.x - (cx + (cx - prev.x))) + Math.abs(a.y - (cy + (cy - prev.y)))
    const db = Math.abs(b.x - (cx + (cx - prev.x))) + Math.abs(b.y - (cy + (cy - prev.y)))
    return da - db
  })
  const n = opts[0]!
  cx = n.x
  cy = n.y
  path.push({ x: cx, y: cy })
}

console.log('spawn', man.x, man.y, 'pathLen', path.length, 'WALK_TPS', WALK_TILES_PER_SEC)
console.log('path', path.map((p) => `${p.x},${p.y}`).join(' → '))

const dt = 1 / 60
let pathI = 1
const speedSamples: number[] = []
let maxYawStep = 0
let prevYaw = NaN
let blockedHits = 0
let positions: string[] = []

for (let frame = 0; frame < 60 * 20; frame++) {
  if (man.moving) {
    man.advanceMove(dt / TILE_WALK_SECONDS)
  } else if (pathI < path.length) {
    man.beginMove(path[pathI]!)
    pathI += 1
  }

  const s = loco.update(man, world, dt, 1, false)
  speedSamples.push(s.groundSpeed)
  if (!Number.isNaN(prevYaw)) {
    let d = s.yaw - prevYaw
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    maxYawStep = Math.max(maxYawStep, Math.abs(d))
  }
  prevYaw = s.yaw

  if (frame % 15 === 0) {
    positions.push(
      `t=${(frame / 60).toFixed(2)} pos=${s.x.toFixed(2)},${s.y.toFixed(2)} spd=${s.groundSpeed.toFixed(3)} yaw=${((s.yaw * 180) / Math.PI).toFixed(0)} arr=${s.arrived} simMoving=${man.moving}`,
    )
  }

  // Point inside a blocked tile square?
  for (let by = Math.floor(s.y) - 1; by <= Math.floor(s.y) + 1; by++) {
    for (let bx = Math.floor(s.x) - 1; bx <= Math.floor(s.x) + 1; bx++) {
      if (!world.inBounds(bx, by) || world.isWalkable(bx, by)) continue
      if (Math.abs(s.x - bx) < 0.5 && Math.abs(s.y - by) < 0.5) blockedHits += 1
    }
  }
}

const moving = speedSamples.filter((v) => v > 0.04)
console.log({
  frames: speedSamples.length,
  movingFrames: moving.length,
  avgMoveSpeed: moving.length ? moving.reduce((a, b) => a + b, 0) / moving.length : 0,
  maxSpeed: Math.max(...speedSamples),
  maxYawStepDeg: (maxYawStep * 180) / Math.PI,
  blockedHits,
  firstSpeeds: speedSamples.slice(0, 45).map((v) => +v.toFixed(3)),
})
console.log(positions.slice(0, 25).join('\n'))
