import { Man, RATES } from './man';
import type { World } from './world';

export type Urgency = 'thirst' | 'energy' | 'explore' | 'none';

/** Seek water once thirst exceeds this. */
const THIRST_SEEK = 50;
const ENERGY_URGENT = 25;

export interface BrainDecision {
  urgency: Urgency;
  detail: string;
}

/**
 * Rule-based brain: each tick pick the most urgent need and act.
 * No AI / combining / food yet.
 */
export class Brain {
  private sleeping = false;
  lastDecision: BrainDecision = { urgency: 'none', detail: 'idle' };

  decide(man: Man, world: World): BrainDecision {
    if (!man.alive) {
      this.lastDecision = { urgency: 'none', detail: 'dead' };
      return this.lastDecision;
    }

    // Finish in-progress sleep until rested.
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
    const energyUrgent = man.energy <= ENERGY_URGENT;

    // Thirst above threshold beats energy unless energy is critical and thirst is not near death.
    if (thirstUrgent && (!energyUrgent || man.thirst >= 80 || man.energy > 10)) {
      return this.seekDrink(man, world);
    }

    if (energyUrgent) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'lying down to sleep' };
      return this.lastDecision;
    }

    return this.explore(man, world);
  }

  private seekDrink(man: Man, world: World): BrainDecision {
    // Standing on a bank tile next to known water → drink.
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
      // Should be adjacent; drink if so, else explore.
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
