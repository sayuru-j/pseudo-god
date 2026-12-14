import type { GridPos } from './iso';

export type ManAction = 'idle' | 'walk' | 'drink' | 'eat' | 'sleep' | 'dead';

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
  drinkRelief: 100,
  berryHungerRelief: 30,
  poisonEnergyDrain: 35,
  poisonThirstHit: 25,
  sleepUntil: 95,
  /** Food sickness lasts this many in-game hours. */
  sickDurationHours: 6,
  /** Walk speed multiplier while sick. */
  sickWalkFactor: 0.45,
  maxIntelligence: 5,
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
  /** Remaining in-game hours of food sickness. */
  sickRemainingHours = 0;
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

  get isSick(): boolean {
    return this.sickRemainingHours > 0;
  }

  /** 1 = normal, lower while sick. */
  get walkSpeedFactor(): number {
    return this.isSick ? RATES.sickWalkFactor : 1;
  }

  /**
   * Advance needs by elapsed in-game hours.
   * Energy drains while awake; refills while sleeping.
   */
  advanceNeeds(gameHours: number, sleeping: boolean): void {
    if (!this.alive || gameHours <= 0) return;

    if (this.sickRemainingHours > 0) {
      this.sickRemainingHours = Math.max(0, this.sickRemainingHours - gameHours);
    }

    this.thirst = Math.min(100, this.thirst + RATES.thirstPerHour * gameHours);
    this.hunger = Math.min(100, this.hunger + RATES.hungerPerHour * gameHours);

    if (sleeping) {
      this.energy = Math.min(100, this.energy + RATES.energySleepPerHour * gameHours);
      this.action = 'sleep';
    } else {
      this.energy = Math.max(0, this.energy - RATES.energyDrainPerHour * gameHours);
      if (this.moving) this.action = 'walk';
      else if (this.action === 'drink' || this.action === 'eat') {
        /* keep brief pose until brain overwrites */
      } else if (this.action !== 'sleep') {
        this.action = 'idle';
      }
    }

    this.checkDeath();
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

  /** Eat safe berries — restores hunger. */
  eatBerry(): void {
    this.hunger = Math.max(0, this.hunger - RATES.berryHungerRelief);
    this.action = 'eat';
  }

  /**
   * Eat poisonous berries — drains energy/thirst, starts sickness.
   * Raises intelligence by 1 (capped at maxIntelligence).
   * @returns true if intelligence increased.
   */
  eatPoisonBerry(): boolean {
    this.energy = Math.max(0, this.energy - RATES.poisonEnergyDrain);
    this.thirst = Math.min(100, this.thirst + RATES.poisonThirstHit);
    this.sickRemainingHours = RATES.sickDurationHours;
    this.action = 'eat';

    let raised = false;
    if (this.intelligence < RATES.maxIntelligence) {
      this.intelligence += 1;
      raised = true;
    }
    this.checkDeath();
    return raised;
  }

  startSleep(): void {
    this.action = 'sleep';
  }

  isRested(): boolean {
    return this.energy >= RATES.sleepUntil;
  }

  private checkDeath(): void {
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
}
