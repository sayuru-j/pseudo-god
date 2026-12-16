import type { GridPos } from './iso';
import type { ItemId } from './recipes';
import { ITEM_LABELS } from './recipes';

export type ManAction =
  | 'idle'
  | 'walk'
  | 'drink'
  | 'eat'
  | 'sleep'
  | 'craft'
  | 'gather'
  | 'dead';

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
  /** Drinking sea water makes thirst worse. */
  seaThirstHit: 15,
  berryHungerRelief: 30,
  crushedBerryHungerRelief: 18,
  /** Cooked berry restores 2× raw berry hunger. */
  cookedBerryHungerRelief: 60,
  poisonEnergyDrain: 35,
  poisonThirstHit: 25,
  fireBurnEnergy: 20,
  sleepUntil: 95,
  sickDurationHours: 6,
  sickWalkFactor: 0.45,
  /** Lit torch lasts this many in-game hours. */
  torchBurnHours: 4,
  /**
   * Stand still for the pick clip (~6s at 1×: 1 game minute ≈ 1 real second).
   */
  gatherHoldHours: 6 / 60,
} as const;

export const INVENTORY_SIZE = 6;
/** Cap of any single item type while gathering. */
export const MAX_STACK = 2;

/**
 * Need satisfaction bands (0–100, higher = healthier).
 * Thirst/hunger satisfaction = 100 − meter; energy = energy meter.
 * < CRITICAL → survive / search; CRITICAL–IDLE → proactive; > IDLE → idle.
 */
export const NEED = {
  critical: 30,
  idle: 60,
} as const;

export type DeathCause = 'thirst' | 'hunger' | 'energy';

export interface ManSave {
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  moveT: number;
  thirst: number;
  hunger: number;
  energy: number;
  intelligence: number;
  intelGainedToday: number;
  action: ManAction;
  alive: boolean;
  deathCause: DeathCause | null;
  sickRemainingHours: number;
  knowsSeaIsSalty: boolean;
  knowsFireIsHot: boolean;
  fireFearUntil: number;
  torchExpiresAt: number;
  inventory: ItemId[];
  seenItems: ItemId[];
  foundRecipes: string[];
  failedCombos: string[];
  failedComboCount: number;
  calendarDay: number;
}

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
  sickRemainingHours = 0;
  /** Learned that sea water is undrinkable. */
  knowsSeaIsSalty = false;
  /** Learned fire burns — will not touch again (still crafts with it). */
  knowsFireIsHot = false;
  /** Absolute game-hour until fire fear ends (−1 if not fearing). */
  fireFearUntil = -1;
  /** Absolute game-hour when carried torch expires (−1 if none). */
  torchExpiresAt = -1;
  moveT = 1;
  fromX: number;
  fromY: number;
  /** Remaining in-game hours to hold the gather/pick pose (blocks walking). */
  gatherHoldHours = 0;

  /** Carried items (max INVENTORY_SIZE). */
  inventory: ItemId[] = [];
  /** Item kinds seen at least once (discovery). */
  readonly seenItems = new Set<ItemId>();
  /** Recipe ids successfully crafted. */
  readonly foundRecipes = new Set<string>();
  /**
   * Pair keys that were actually attempted and produced nothing.
   * Never used for "couldn't try — missing ingredient".
   */
  readonly failedCombos = new Set<string>();
  private failedComboCount = 0;
  /** In-game day index (Day 1 = 0..24h). */
  calendarDay = 1;
  private intelGainedToday = 0;
  static readonly INTEL_PER_DAY_CAP = 3;
  static readonly FAILS_PER_INTEL = 10;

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

  /** True while the pick/gather pose must finish before walking again. */
  get isGathering(): boolean {
    return this.gatherHoldHours > 0;
  }

  get isSick(): boolean {
    return this.sickRemainingHours > 0;
  }

  get walkSpeedFactor(): number {
    return this.isSick ? RATES.sickWalkFactor : 1;
  }

  /** Remaining thirst capacity (100 = fully quenched). */
  get thirstSat(): number {
    return 100 - this.thirst;
  }

  get hungerSat(): number {
    return 100 - this.hunger;
  }

  get energySat(): number {
    return this.energy;
  }

  /** All needs above the idle band. */
  get isIdleBand(): boolean {
    return (
      this.thirstSat > NEED.idle &&
      this.hungerSat > NEED.idle &&
      this.energySat > NEED.idle
    );
  }

  /** @deprecated use isIdleBand */
  get isComfortable(): boolean {
    return this.isIdleBand;
  }

  satCritical(sat: number): boolean {
    return sat < NEED.critical;
  }

  /** In the proactive band (inclusive of critical boundary up to idle). */
  satProactive(sat: number): boolean {
    return sat >= NEED.critical && sat <= NEED.idle;
  }

  get inventorySpace(): number {
    return INVENTORY_SIZE - this.inventory.length;
  }

  hasInventorySpace(): boolean {
    return this.inventory.length < INVENTORY_SIZE;
  }

  countItem(id: ItemId): number {
    let n = 0;
    for (const it of this.inventory) if (it === id) n += 1;
    return n;
  }

  hasItem(id: ItemId): boolean {
    return this.inventory.includes(id);
  }

  /**
   * Combo attempts per idle hour: 1 at INT 1, +1 per 3 INT, max 4.
   */
  comboAttemptsPerHour(): number {
    return Math.min(4, 1 + Math.floor(this.intelligence / 3));
  }

  /** At INT >= 3, skip remembered failed pairs. */
  remembersFailures(): boolean {
    return this.intelligence >= 3;
  }

  /** At INT >= 5, gather toward unknown recipe inputs. */
  plansGathering(): boolean {
    return this.intelligence >= 5;
  }

  /** Roll calendar day from absolute game hours; resets daily INT budget. */
  tickCalendar(gameHours: number): void {
    const day = Math.floor(gameHours / 24) + 1;
    if (day === this.calendarDay) return;
    this.calendarDay = day;
    this.intelGainedToday = 0;
  }

  /**
   * +1 INT for discoveries / recipes / sickness / failed-combo batches.
   * Capped at INTEL_PER_DAY_CAP per in-game day.
   */
  gainIntelligence(): boolean {
    if (this.intelGainedToday >= Man.INTEL_PER_DAY_CAP) return false;
    this.intelligence += 1;
    this.intelGainedToday += 1;
    return true;
  }

  /**
   * Add item; returns whether it was a first-time item discovery.
   */
  /** True if gathering rules allow picking up another of this item. */
  wantsToGather(id: ItemId, recipeInputsNeeded: ReadonlySet<ItemId>): boolean {
    if (this.countItem(id) >= MAX_STACK) return false;
    if (!this.hasInventorySpace()) return false;
    if (!this.seenItems.has(id)) return true;
    return recipeInputsNeeded.has(id);
  }

  addItem(id: ItemId): { ok: boolean; newDiscovery: boolean } {
    if (!this.hasInventorySpace()) return { ok: false, newDiscovery: false };
    this.inventory.push(id);
    let newDiscovery = false;
    if (!this.seenItems.has(id)) {
      this.seenItems.add(id);
      newDiscovery = true;
      this.gainIntelligence();
    }
    return { ok: true, newDiscovery };
  }

  removeOne(id: ItemId): boolean {
    const i = this.inventory.indexOf(id);
    if (i < 0) return false;
    this.inventory.splice(i, 1);
    return true;
  }

  /** Remove two items by id (same id twice for duplicates). */
  removePair(a: ItemId, b: ItemId): boolean {
    if (a === b) {
      if (this.countItem(a) < 2) return false;
      this.removeOne(a);
      this.removeOne(a);
      return true;
    }
    if (!this.hasItem(a) || !this.hasItem(b)) return false;
    this.removeOne(a);
    this.removeOne(b);
    return true;
  }

  markRecipeFound(recipeId: string): boolean {
    if (this.foundRecipes.has(recipeId)) return false;
    this.foundRecipes.add(recipeId);
    this.gainIntelligence();
    return true;
  }

  /** Record a pair that was actually combined and yielded nothing. */
  recordFailedCombo(key: string): void {
    this.failedCombos.add(key);
    this.failedComboCount += 1;
    if (this.failedComboCount % Man.FAILS_PER_INTEL === 0) {
      this.gainIntelligence();
    }
  }

  /** Drop one inventory slot by index. */
  dropAt(index: number): ItemId | null {
    if (index < 0 || index >= this.inventory.length) return null;
    return this.inventory.splice(index, 1)[0] ?? null;
  }

  /**
   * Destroy every carried item (god empty). Returns how many were cleared.
   * Also extinguishes a carried torch timer.
   */
  clearInventory(): number {
    const n = this.inventory.length;
    this.inventory.length = 0;
    this.torchExpiresAt = -1;
    return n;
  }

  /**
   * Advance needs. Pass absolute `gameHoursAbs` so torch expiry works.
   * Returns 'ash' if a torch burned down this step.
   */
  advanceNeeds(
    gameHours: number,
    sleeping: boolean,
    gameHoursAbs = -1,
  ): ItemId | null {
    if (!this.alive || gameHours <= 0) return null;

    if (this.sickRemainingHours > 0) {
      this.sickRemainingHours = Math.max(0, this.sickRemainingHours - gameHours);
    }

    const torchAsh = gameHoursAbs >= 0 ? this.tickTorch(gameHoursAbs) : null;

    this.thirst = Math.min(100, this.thirst + RATES.thirstPerHour * gameHours);
    this.hunger = Math.min(100, this.hunger + RATES.hungerPerHour * gameHours);

    if (this.gatherHoldHours > 0) {
      this.gatherHoldHours = Math.max(0, this.gatherHoldHours - gameHours);
    }

    if (sleeping) {
      this.energy = Math.min(100, this.energy + RATES.energySleepPerHour * gameHours);
      this.action = 'sleep';
    } else {
      this.energy = Math.max(0, this.energy - RATES.energyDrainPerHour * gameHours);
      if (this.isGathering) {
        this.action = 'gather';
      } else if (this.moving) {
        this.action = 'walk';
      } else if (
        this.action === 'drink' ||
        this.action === 'eat' ||
        this.action === 'craft' ||
        this.action === 'gather'
      ) {
        /* keep brief pose */
      } else if (this.action !== 'sleep') {
        this.action = 'idle';
      }
    }

    this.checkDeath();
    return torchAsh;
  }

  beginMove(to: GridPos): void {
    this.gatherHoldHours = 0;
    this.fromX = this.x;
    this.fromY = this.y;
    this.x = to.x;
    this.y = to.y;
    this.moveT = 0;
    this.action = 'walk';
  }

  /** Snap to the current destination tile and clear in-progress walk. */
  cancelMove(): void {
    this.moveT = 1;
    this.fromX = this.x;
    this.fromY = this.y;
  }

  /**
   * Stop walking and hold the gather/pick pose long enough for the clip.
   */
  beginGather(holdHours: number = RATES.gatherHoldHours): void {
    this.cancelMove();
    this.gatherHoldHours = Math.max(this.gatherHoldHours, holdHours);
    this.action = 'gather';
  }

  advanceMove(amount: number): void {
    if (this.action !== 'walk' || this.moveT >= 1) return;
    this.moveT = Math.min(1, this.moveT + amount);
  }

  renderPos(): GridPos {
    if (this.moveT >= 1) return { x: this.x, y: this.y };
    const t = this.moveT;
    const s = t * t * (3 - 2 * t);
    return {
      x: this.fromX + (this.x - this.fromX) * s,
      y: this.fromY + (this.y - this.fromY) * s,
    };
  }

  /** Drink freshwater — fills thirst. */
  drink(): void {
    this.thirst = Math.max(0, this.thirst - RATES.drinkRelief);
    this.action = 'drink';
  }

  /**
   * Drink sea water — thirst gets worse, sick, learn salty, intel +1.
   */
  drinkSea(): void {
    this.thirst = Math.min(100, this.thirst + RATES.seaThirstHit);
    this.sickRemainingHours = RATES.sickDurationHours;
    this.knowsSeaIsSalty = true;
    this.gainIntelligence();
    this.action = 'drink';
    this.checkDeath();
  }

  eatBerry(): void {
    this.hunger = Math.max(0, this.hunger - RATES.berryHungerRelief);
    this.action = 'eat';
  }

  eatCrushedBerry(): void {
    this.hunger = Math.max(0, this.hunger - RATES.crushedBerryHungerRelief);
    this.action = 'eat';
  }

  eatCookedBerry(): void {
    this.hunger = Math.max(0, this.hunger - RATES.cookedBerryHungerRelief);
    this.action = 'eat';
  }

  /** Eat a carried berry / crushed / cooked berry. */
  eatFromInventory(): ItemId | null {
    if (this.removeOne('cooked berry')) {
      this.eatCookedBerry();
      return 'cooked berry';
    }
    if (this.removeOne('crushed berry')) {
      this.eatCrushedBerry();
      return 'crushed berry';
    }
    if (this.removeOne('berry')) {
      this.eatBerry();
      return 'berry';
    }
    return null;
  }

  /** Touch fire: burn, learn hot, fear for 6h, INT +1. */
  burnOnFire(gameHoursAbs: number): void {
    this.energy = Math.max(0, this.energy - RATES.fireBurnEnergy);
    this.sickRemainingHours = RATES.sickDurationHours;
    this.knowsFireIsHot = true;
    this.fireFearUntil = gameHoursAbs + 6;
    this.gainIntelligence();
    this.action = 'gather';
    this.checkDeath();
  }

  fearsFire(gameHoursAbs: number): boolean {
    return this.knowsFireIsHot && gameHoursAbs < this.fireFearUntil;
  }

  /** Start torch burn timer when a torch is crafted. */
  lightTorch(gameHoursAbs: number): void {
    this.torchExpiresAt = gameHoursAbs + RATES.torchBurnHours;
  }

  /** Returns 'ash' when a torch burns out into ash. */
  private tickTorch(gameHoursAbs: number): ItemId | null {
    if (this.torchExpiresAt < 0) return null;
    if (!this.hasItem('torch')) {
      this.torchExpiresAt = -1;
      return null;
    }
    if (gameHoursAbs < this.torchExpiresAt) return null;
    this.removeOne('torch');
    let made: ItemId | null = null;
    if (this.hasInventorySpace()) {
      const added = this.addItem('ash');
      if (added.ok) made = 'ash';
    }
    this.torchExpiresAt = this.hasItem('torch')
      ? gameHoursAbs + RATES.torchBurnHours
      : -1;
    return made;
  }

  eatPoisonBerry(): boolean {
    this.energy = Math.max(0, this.energy - RATES.poisonEnergyDrain);
    this.thirst = Math.min(100, this.thirst + RATES.poisonThirstHit);
    this.sickRemainingHours = RATES.sickDurationHours;
    this.action = 'eat';
    this.gainIntelligence();
    this.checkDeath();
    return true;
  }

  startSleep(): void {
    this.gatherHoldHours = 0;
    this.cancelMove();
    this.action = 'sleep';
  }

  isRested(): boolean {
    return this.energy >= RATES.sleepUntil;
  }

  itemLabel(id: ItemId): string {
    return ITEM_LABELS[id];
  }

  captureSave(): ManSave {
    return {
      x: this.x,
      y: this.y,
      fromX: this.fromX,
      fromY: this.fromY,
      moveT: this.moveT,
      thirst: this.thirst,
      hunger: this.hunger,
      energy: this.energy,
      intelligence: this.intelligence,
      intelGainedToday: this.intelGainedToday,
      action: this.action,
      alive: this.alive,
      deathCause: this.deathCause,
      sickRemainingHours: this.sickRemainingHours,
      knowsSeaIsSalty: this.knowsSeaIsSalty,
      knowsFireIsHot: this.knowsFireIsHot,
      fireFearUntil: this.fireFearUntil,
      torchExpiresAt: this.torchExpiresAt,
      inventory: this.inventory.slice(),
      seenItems: [...this.seenItems].sort(),
      foundRecipes: [...this.foundRecipes].sort(),
      failedCombos: [...this.failedCombos].sort(),
      failedComboCount: this.failedComboCount,
      calendarDay: this.calendarDay,
    };
  }

  restoreSave(data: ManSave): void {
    this.x = data.x;
    this.y = data.y;
    this.fromX = data.fromX;
    this.fromY = data.fromY;
    this.moveT = data.moveT;
    this.thirst = data.thirst;
    this.hunger = data.hunger;
    this.energy = data.energy;
    this.intelligence = data.intelligence;
    this.intelGainedToday = data.intelGainedToday;
    this.action = data.action;
    this.alive = data.alive;
    this.deathCause = data.deathCause;
    this.sickRemainingHours = data.sickRemainingHours;
    this.knowsSeaIsSalty = data.knowsSeaIsSalty;
    this.knowsFireIsHot = data.knowsFireIsHot;
    this.fireFearUntil = data.fireFearUntil;
    this.torchExpiresAt = data.torchExpiresAt;
    this.inventory = data.inventory.slice();
    this.seenItems.clear();
    for (const id of data.seenItems) this.seenItems.add(id);
    this.foundRecipes.clear();
    for (const id of data.foundRecipes) this.foundRecipes.add(id);
    this.failedCombos.clear();
    for (const key of data.failedCombos) this.failedCombos.add(key);
    this.failedComboCount = data.failedComboCount;
    this.calendarDay = data.calendarDay;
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
    } else if (this.energy <= 0) {
      this.alive = false;
      this.action = 'dead';
      this.deathCause = 'energy';
    }
  }
}
