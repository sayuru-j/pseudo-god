/**
 * Collision acceptance (sim only): seed 1000.
 * - Never stands on tree/rock tiles for 2 in-game days
 * - Two runs → identical first 50 tile positions
 * - Never stuck (no move) for > 4 game hours while alive & awake
 *
 * Usage: npx tsx scripts/collision-accept.mts
 */
import {
  createSimCore,
  revealStartCore,
  stepSimMinute,
  type SimCore,
} from '../src/simCore.ts'
import { GAME_MINUTE_HOURS } from '../src/iso.ts'
import { isSolidBlocker, isWaterTile } from '../src/world.ts'

const SEED = 1000
const DAYS = 2
const MINUTES = Math.round((DAYS * 24) / GAME_MINUTE_HOURS)
const FIRST_N = 50
const STUCK_LIMIT_MINUTES = Math.round(4 / GAME_MINUTE_HOURS)

function runOnce(): { path: string[]; violations: string[]; stuck: boolean } {
  const sim = createSimCore(SEED)
  revealStartCore(sim)
  const path: string[] = [`${sim.man.x},${sim.man.y}`]
  const violations: string[] = []
  let lastTile = `${sim.man.x},${sim.man.y}`
  let stuckMinutes = 0
  let stuck = false

  for (let i = 0; i < MINUTES; i++) {
    if (!sim.man.alive) break
    stepSimMinute(sim)
    assertNotOnSolid(sim, violations)
    const key = `${sim.man.x},${sim.man.y}`
    if (key !== lastTile) {
      lastTile = key
      stuckMinutes = 0
      if (path.length < FIRST_N) path.push(key)
    } else if (sim.man.action !== 'sleep' && sim.man.moveT >= 1) {
      stuckMinutes += 1
      if (stuckMinutes >= STUCK_LIMIT_MINUTES) stuck = true
    }
  }
  return { path, violations, stuck }
}

function assertNotOnSolid(sim: SimCore, violations: string[]): void {
  const t = sim.world.get(sim.man.x, sim.man.y)
  if (isSolidBlocker(t) || isWaterTile(t)) {
    violations.push(
      `hour=${sim.gameHours.toFixed(2)} pos=${sim.man.x},${sim.man.y} tile=${t}`,
    )
  }
}

const a = runOnce()
const b = runOnce()

const pathMatch = a.path.join('|') === b.path.join('|')
const ok =
  a.violations.length === 0 &&
  b.violations.length === 0 &&
  !a.stuck &&
  !b.stuck &&
  pathMatch &&
  a.path.length >= Math.min(FIRST_N, 10)

console.log('seed', SEED)
console.log('first', FIRST_N, 'tiles (run A):', a.path.join(' → '))
console.log('path match A/B:', pathMatch)
console.log('violations A:', a.violations.length, a.violations.slice(0, 5))
console.log('violations B:', b.violations.length)
console.log('stuck A/B:', a.stuck, b.stuck)
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
