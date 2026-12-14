/**
 * Sight / exploration acceptance: seed 1000.
 * - Identical explored-tile count after 1 in-game day (two runs)
 * - FRESHWATER or SEA discovered before man stands adjacent to water
 *
 * Usage: npx tsx scripts/sight-accept.mts
 */
import {
  createSimCore,
  revealStartCore,
  stepSimMinute,
  type SimCore,
} from '../src/simCore.ts'
import { GAME_MINUTE_HOURS } from '../src/iso.ts'
import { isWaterTile } from '../src/world.ts'

const SEED = 1000
const DAY_MINUTES = Math.round(24 / GAME_MINUTE_HOURS)

function countKnown(sim: SimCore): number {
  let n = 0
  const w = sim.world
  for (let y = 0; y < w.size; y++) {
    for (let x = 0; x < w.size; x++) {
      if (w.known[y]![x] !== null) n += 1
    }
  }
  return n
}

function adjacentWater(sim: SimCore): boolean {
  const { x, y } = sim.man
  for (const d of [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ]) {
    const tx = x + d.x
    const ty = y + d.y
    if (!sim.world.inBounds(tx, ty)) continue
    if (isWaterTile(sim.world.get(tx, ty))) return true
  }
  return false
}

function runOnce(): {
  known: number
  waterBeforeShore: boolean
  waterType: string | null
} {
  const sim = createSimCore(SEED)
  const events = revealStartCore(sim)
  let waterType: string | null = null
  let waterBeforeShore = false

  const noteWater = (type: string | undefined) => {
    if (!type) return
    if (type !== 'freshwater' && type !== 'sea') return
    if (waterType) return
    waterType = type
    waterBeforeShore = !adjacentWater(sim)
  }

  for (const ev of events) {
    if (ev.kind === 'discovery') noteWater(ev.type)
  }

  for (let i = 0; i < DAY_MINUTES; i++) {
    if (!sim.man.alive) break
    const r = stepSimMinute(sim)
    for (const ev of r.events) {
      if (ev.kind === 'discovery') noteWater(ev.type)
    }
  }
  return { known: countKnown(sim), waterBeforeShore, waterType }
}

const a = runOnce()
const b = runOnce()
const match = a.known === b.known
const ok = match && a.waterBeforeShore && a.waterType !== null

console.log('seed', SEED)
console.log('known after 1 day A/B:', a.known, b.known, 'match:', match)
console.log(
  'water discovery:',
  a.waterType,
  'before adjacent shore:',
  a.waterBeforeShore,
)
console.log(ok ? 'PASS' : 'FAIL')
process.exit(ok ? 0 : 1)
