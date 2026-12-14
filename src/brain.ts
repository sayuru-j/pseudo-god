import { Man, RATES } from './man';
import { isBerryTile, type TileType, type World } from './world';

export type Urgency = 'thirst' | 'hunger' | 'energy' | 'explore' | 'none';

const THIRST_SEEK = 50;
const HUNGER_SEEK = 45;
const ENERGY_URGENT = 25;

export interface BrainDecision {
  urgency: Urgency;
  detail: string;
}

/**
 * Rule-based brain: each tick pick the most urgent need and act.
 */
export class Brain {
  private sleeping = false;
  /** Bush types that made him sick — never eat again. */
  private readonly avoidedFood = new Set<TileType>();
  private firstAteBerry = false;
  private loggedSickRed = false;
  /** One-shot discovery log lines for the UI. */
  pendingLogs: string[] = [];
  lastDecision: BrainDecision = { urgency: 'none', detail: 'idle' };

  decide(man: Man, world: World): BrainDecision {
    if (!man.alive) {
      this.lastDecision = { urgency: 'none', detail: 'dead' };
      return this.lastDecision;
    }

    if (this.sleeping) {
      if (man.isRested()) {
        this.sleeping = false;
      } else {
        man.startSleep();
        this.lastDecision = { urgency: 'energy', detail: 'sleeping' };
        return this.lastDecision;
      }
    }

    const thirstUrgent = man.thirst > THIRST_SEEK;
    const hungerUrgent = man.hunger > HUNGER_SEEK;
    const energyUrgent = man.energy <= ENERGY_URGENT;

    if (thirstUrgent && (!energyUrgent || man.thirst >= 80 || man.energy > 10)) {
      return this.seekDrink(man, world);
    }

    if (hungerUrgent && (!energyUrgent || man.hunger >= 80)) {
      return this.seekFood(man, world);
    }

    if (energyUrgent) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'lying down to sleep' };
      return this.lastDecision;
    }

    if (man.hunger > 30) {
      const bush = world.nearestEdibleBush(man.pos, this.avoidedFood);
      if (bush) return this.seekFood(man, world);
    }

    return this.explore(man, world);
  }

  takePendingLogs(): string[] {
    const logs = this.pendingLogs;
    this.pendingLogs = [];
    return logs;
  }

  private seekDrink(man: Man, world: World): BrainDecision {
    if (world.isAdjacentToKnownWater(man.pos)) {
      man.drink();
      this.lastDecision = { urgency: 'thirst', detail: 'drinking' };
      return this.lastDecision;
    }

    const stand = world.nearestWaterApproach(man.pos);
    if (!stand) {
      return this.explore(man, world, 'seeking water (unknown)');
    }

    if (stand.x === man.x && stand.y === man.y) {
      if (world.isAdjacentToKnownWater(man.pos)) {
        man.drink();
        this.lastDecision = { urgency: 'thirst', detail: 'drinking' };
        return this.lastDecision;
      }
      return this.explore(man, world, 'blocked from water');
    }

    const step = world.stepToward(man.pos, stand);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: 'thirst',
        detail: `walking to water bank (${stand.x},${stand.y})`,
      };
      return this.lastDecision;
    }

    return this.explore(man, world, 'blocked from water');
  }

  private seekFood(man: Man, world: World): BrainDecision {
    // Standing on a discovered bush with fruit → eat.
    const here = world.get(man.x, man.y);
    if (
      isBerryTile(here) &&
      world.known[man.y]![man.x] !== null &&
      world.hasBerries[man.y]![man.x] &&
      !this.avoidedFood.has(here)
    ) {
      return this.eatAt(man, world, man.x, man.y);
    }

    const bush = world.nearestEdibleBush(man.pos, this.avoidedFood);
    if (!bush) {
      return this.explore(man, world, 'seeking food (unknown)');
    }

    if (bush.x === man.x && bush.y === man.y) {
      return this.eatAt(man, world, bush.x, bush.y);
    }

    const step = world.stepToward(man.pos, bush);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: 'hunger',
        detail: `walking to berry bush (${bush.x},${bush.y})`,
      };
      return this.lastDecision;
    }

    return this.explore(man, world, 'blocked from food');
  }

  private eatAt(man: Man, world: World, x: number, y: number): BrainDecision {
    const type = world.get(x, y);
    if (!world.pickBerries(x, y)) {
      this.lastDecision = { urgency: 'hunger', detail: 'bush empty' };
      return this.lastDecision;
    }

    if (type === 'poisonBerry') {
      man.eatPoisonBerry();
      this.avoidedFood.add('poisonBerry');
      if (!this.loggedSickRed) {
        this.loggedSickRed = true;
        this.pendingLogs.push('Got sick from RED BERRY');
        this.pendingLogs.push('Learned: RED BERRY is dangerous');
      }
      this.lastDecision = { urgency: 'hunger', detail: 'ate red berries — sick' };
      return this.lastDecision;
    }

    man.eatBerry();
    if (!this.firstAteBerry) {
      this.firstAteBerry = true;
      this.pendingLogs.push('First ate BERRY');
    }
    this.lastDecision = { urgency: 'hunger', detail: 'eating berries' };
    return this.lastDecision;
  }

  private explore(man: Man, world: World, reason = 'exploring'): BrainDecision {
    const fogStep = world.stepIntoFog(man.pos);
    if (fogStep) {
      man.beginMove(fogStep);
      this.lastDecision = { urgency: 'explore', detail: reason };
      return this.lastDecision;
    }

    const step = world.randomStep(man.pos);
    if (step) {
      man.beginMove(step);
      this.lastDecision = { urgency: 'explore', detail: reason };
      return this.lastDecision;
    }

    if (man.energy < RATES.sleepUntil) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'stuck — sleeping' };
    } else {
      this.lastDecision = { urgency: 'none', detail: 'stuck' };
    }
    return this.lastDecision;
  }
}
