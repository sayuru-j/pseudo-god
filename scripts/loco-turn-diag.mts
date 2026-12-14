/**
 * Walk an L-shaped path past blocked tiles; ensure display never enters them.
 */
import { ManDisplayLoco } from '../src/render3d/manDisplayLoco.ts'
import { World } from '../src/world.ts'
import { Man } from '../src/man.ts'
import { TILE_WALK_SECONDS } from '../src/iso.ts'

const world = new World(1000)
const man = new Man(world.spawn)
const loco = new ManDisplayLoco()
loco.reset(world.seed)

// Find an L that turns beside a blocked neighbour.
let path: { x: number; y: number }[] | null = null
outer: for (let y = 0; y < world.size; y++) {
  for (let x = 0; x < world.size; x++) {
    if (!world.isWalkable(x, y)) continue
    // (x,y)→(x+1,y)→(x+1,y+1) with (x,y+1) blocked → classic corner.
    if (!world.isWalkable(x + 1, y) || !world.isWalkable(x + 1, y + 1)) continue
    if (world.isWalkable(x, y + 1)) continue
    path = [
      { x, y },
      { x: x + 1, y },
      { x: x + 1, y: y + 1 },
      { x: x + 1, y: y + 2 },
      { x: x + 2, y: y + 2 },
    ].filter((p) => world.isWalkable(p.x, p.y))
    if (path.length >= 4) break outer
  }
}
if (!path) {
  console.log('FAIL no L corner found')
  process.exit(1)
}

man.x = path[0]!.x
man.y = path[0]!.y
man.fromX = man.x
man.fromY = man.y
man.moveT = 1
loco.reset(world.seed)

console.log('L path', path.map((p) => `${p.x},${p.y}`).join(' → '))

const dt = 1 / 60
let pathI = 1
let blockedHits = 0
let maxYawStep = 0
let prevYaw = NaN
const samples: string[] = []

for (let frame = 0; frame < 60 * 12; frame++) {
  if (man.moving) man.advanceMove(dt / TILE_WALK_SECONDS)
  else if (pathI < path.length) {
    man.beginMove(path[pathI]!)
    pathI += 1
  }
  const s = loco.update(man, world, dt, 1, false)
  if (!Number.isNaN(prevYaw)) {
    let d = s.yaw - prevYaw
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    maxYawStep = Math.max(maxYawStep, Math.abs(d))
  }
  prevYaw = s.yaw
  if (frame % 20 === 0) {
    samples.push(
      `${s.x.toFixed(2)},${s.y.toFixed(2)} yaw=${((s.yaw * 180) / Math.PI).toFixed(0)}`,
    )
  }
  for (let by = Math.floor(s.y) - 1; by <= Math.floor(s.y) + 1; by++) {
    for (let bx = Math.floor(s.x) - 1; bx <= Math.floor(s.x) + 1; bx++) {
      if (!world.inBounds(bx, by) || world.isWalkable(bx, by)) continue
      if (Math.abs(s.x - bx) < 0.49 && Math.abs(s.y - by) < 0.49) blockedHits += 1
    }
  }
}

console.log({
  blockedHits,
  maxYawStepDeg: (maxYawStep * 180) / Math.PI,
  ok: blockedHits === 0 && maxYawStep <= (Math.PI * 2) / 60 + 1e-6,
})
console.log(samples.join('\n'))
process.exit(blockedHits === 0 ? 0 : 1)
