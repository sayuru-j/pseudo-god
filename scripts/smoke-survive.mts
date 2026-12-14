/**
 * Headless smoke: seed 69 must craft sharp stone by Day 2 and live to Day 10.
 */
import { Brain } from '../src/brain.ts';
import { GAME_MINUTE_HOURS, WALK_PER_GAME_MINUTE } from '../src/iso.ts';
import { Man } from '../src/man.ts';
import { World } from '../src/world.ts';

const START_HOURS = 6;
const TARGET_DAY = 10;
const targetHours = (TARGET_DAY - 1) * 24 + 23.99; // end of day 10

const world = new World(69);
const man = new Man(world.findSpawn());
const brain = new Brain(69);
let gameHours = START_HOURS;
world.advanceTime(gameHours);
world.revealAround(man.pos);

let sharpDay: number | null = null;
const dayOf = (h: number) => Math.floor(h / 24) + 1;

while (gameHours < targetHours && man.alive) {
  gameHours += GAME_MINUTE_HOURS;
  world.advanceTime(gameHours);
  man.tickCalendar(gameHours);
  brain.tickCraftDay(man.calendarDay);

  const sleeping = man.action === 'sleep';
  man.advanceNeeds(GAME_MINUTE_HOURS, sleeping);
  brain.noteIdleTime(man, GAME_MINUTE_HOURS);
  if (!man.alive) break;

  if (man.moving) {
    man.advanceMove(WALK_PER_GAME_MINUTE * man.walkSpeedFactor);
    if (!man.moving) world.revealAround(man.pos);
    else continue;
  }

  brain.decide(man, world);
  world.revealAround(man.pos);

  if (sharpDay === null && man.foundRecipes.has('sharp-stone')) {
    sharpDay = dayOf(gameHours);
  }
}

const endDay = dayOf(gameHours);
console.log({
  alive: man.alive,
  endDay,
  sharpDay,
  recipes: [...man.foundRecipes],
  inventory: man.inventory,
  thirst: man.thirst.toFixed(1),
  hunger: man.hunger.toFixed(1),
  energy: man.energy.toFixed(1),
  death: man.deathCause,
  intel: man.intelligence,
});

const okSharp = sharpDay !== null && sharpDay <= 2;
const okLive = man.alive && endDay >= 10;
if (!okSharp || !okLive) {
  console.error('FAIL', { okSharp, okLive });
  process.exit(1);
}
console.log('PASS: sharp stone by Day', sharpDay, ', alive through Day', endDay);
