import type { GridPos } from './iso';

export type ManAction = 'idle' | 'walk' | 'drink' | 'sleep' | 'dead';

export interface ManStats {
  thirst: number;
  hunger: number;
  energy: number;
  intelligence: number;
}

/**
 * Need rates per in-game hour.
 * Thirst 0→100 in ~24h, hunger ~48h,
 * energy drains over ~16 waking hours, refills in ~8h sleep.
 */
export const RATES = {
  thirstPerHour: 100 / 24,
  hungerPerHour: 100 / 48,
  energyDrainPerHour: 100 / 16,
  energySleepPerHour: 100 / 8,
  /** Drinking from a bank fills him up. */
  drinkRelief: 100,
  sleepUntil: 95,
} as const;

export type DeathCause = 'thirst' | 'hunger';

export class Man {
  x: number;
  y: number;
  thirst = 0;
  hunger = 0;
  energy = 80;
  intelligence = 1;
  action: ManAction = 'idle';
  alive = true;
  deathCause: DeathCause | null = null;
  /** Continuous lerp between tiles (0..1). */
  moveT = 1;
  fromX: number;
  fromY: number;

  constructor(spawn: GridPos) {
    this.x = spawn.x;
    this.y = spawn.y;
    this.fromX = spawn.x;
    this.fromY = spawn.y;
  }

  get pos(): GridPos {
    return { x: this.x, y: this.y };
  }

  get stats(): ManStats {
    return {
      thirst: this.thirst,
      hunger: this.hunger,
      energy: this.energy,
      intelligence: this.intelligence,
    };
  }

  get moving(): boolean {
    return this.moveT < 1;
  }

  /**
   * Advance needs by elapsed in-game hours.
   * Energy drains while awake; refills while sleeping.
   */
  advanceNeeds(gameHours: number, sleeping: boolean): void {
    if (!this.alive || gameHours <= 0) return;

    this.thirst = Math.min(100, this.thirst + RATES.thirstPerHour * gameHours);
    this.hunger = Math.min(100, this.hunger + RATES.hungerPerHour * gameHours);

    if (sleeping) {
      this.energy = Math.min(100, this.energy + RATES.energySleepPerHour * gameHours);
      this.action = 'sleep';
    } else {
      this.energy = Math.max(0, this.energy - RATES.energyDrainPerHour * gameHours);
      if (this.moving) this.action = 'walk';
      else if (this.action === 'drink') {
        /* keep brief drink pose until brain overwrites */
      } else if (this.action !== 'sleep') {
        this.action = 'idle';
      }
    }

    if (this.thirst >= 100) {
      this.alive = false;
      this.action = 'dead';
      this.deathCause = 'thirst';
    } else if (this.hunger >= 100) {
      this.alive = false;
      this.action = 'dead';
      this.deathCause = 'hunger';
    }
  }

  beginMove(to: GridPos): void {
    this.fromX = this.x;
    this.fromY = this.y;
    this.x = to.x;
    this.y = to.y;
    this.moveT = 0;
    this.action = 'walk';
  }

  /** Advance movement by a fraction of one tile (1 = full tile). */
  advanceMove(amount: number): void {
    if (this.moveT >= 1) return;
    this.moveT = Math.min(1, this.moveT + amount);
  }

  /** Interpolated grid position for rendering (smooth, no snap). */
  renderPos(): GridPos {
    if (this.moveT >= 1) return { x: this.x, y: this.y };
    const t = this.moveT;
    // Smoothstep for less mechanical motion.
    const s = t * t * (3 - 2 * t);
    return {
      x: this.fromX + (this.x - this.fromX) * s,
      y: this.fromY + (this.y - this.fromY) * s,
    };
  }

  drink(): void {
    this.thirst = Math.max(0, this.thirst - RATES.drinkRelief);
    this.action = 'drink';
  }

  startSleep(): void {
    this.action = 'sleep';
  }

  isRested(): boolean {
    return this.energy >= RATES.sleepUntil;
  }
}
