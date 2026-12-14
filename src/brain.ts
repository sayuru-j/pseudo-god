import { Man, RATES } from './man';
import { isBerryTile, type TileType, type World } from './world';

export type Urgency = 'thirst' | 'hunger' | 'energy' | 'explore' | 'none';

const THIRST_SEEK = 50;
const HUNGER_SEEK = 45;
const ENERGY_URGENT = 25;

const FRESH = new Set<TileType>(['freshwater']);
const ANY_WATER = new Set<TileType>(['freshwater', 'sea']);

export interface BrainDecision {
  urgency: Urgency;
  detail: string;
}

/**
 * Rule-based brain: each tick pick the most urgent need and act.
 */
export class Brain {
  private sleeping = false;
  private readonly avoidedFood = new Set<TileType>();
  private firstAteBerry = false;
  private loggedSickRed = false;
  private loggedSalty = false;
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

  /** Kinds of water he will currently try to drink. */
  private drinkAllow(man: Man): ReadonlySet<TileType> {
    return man.knowsSeaIsSalty ? FRESH : ANY_WATER;
  }

  private seekDrink(man: Man, world: World): BrainDecision {
    const allow = this.drinkAllow(man);

    const beside = world.adjacentKnownWater(man.pos, allow);
    if (beside) {
      return this.drinkTile(man, world, beside);
    }

    const stand = world.nearestWaterApproach(man.pos, allow);
    if (!stand) {
      // After learning salty with no freshwater known — keep exploring.
      if (man.knowsSeaIsSalty) {
        return this.explore(man, world, 'seeking freshwater');
      }
      return this.explore(man, world, 'seeking water (unknown)');
    }

    if (stand.x === man.x && stand.y === man.y) {
      const again = world.adjacentKnownWater(man.pos, allow);
      if (again) return this.drinkTile(man, world, again);
      return this.explore(man, world, 'blocked from water');
    }

    const step = world.stepToward(man.pos, stand);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: 'thirst',
        detail: man.knowsSeaIsSalty
          ? `walking to freshwater (${stand.x},${stand.y})`
          : `walking to water bank (${stand.x},${stand.y})`,
      };
      return this.lastDecision;
    }

    return this.explore(man, world, 'blocked from water');
  }

  private drinkTile(man: Man, _world: World, kind: TileType): BrainDecision {
    if (kind === 'sea') {
      man.drinkSea();
      if (!this.loggedSalty) {
        this.loggedSalty = true;
        this.pendingLogs.push('drank sea water. Salty. Sick.');
      }
      this.lastDecision = { urgency: 'thirst', detail: 'drank sea — salty!' };
      return this.lastDecision;
    }

    man.drink();
    this.lastDecision = { urgency: 'thirst', detail: 'drinking freshwater' };
    return this.lastDecision;
  }

  private seekFood(man: Man, world: World): BrainDecision {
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
