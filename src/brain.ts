import type { GridPos } from './iso';
import { springKey } from './godPing';
import { readDebugGodFlag, readDebugPingFlag } from './urlFlags';
import { createRng, type Rng } from './worldgen';
import { Man, MAX_STACK, NEED, RATES } from './man';
import {
  findPlaceRecipe,
  findRecipe,
  findWorldRecipe,
  missingRecipeInputs,
  pairKey,
  RECIPES,
  type ItemId,
} from './recipes';
import {
  isBerryTile,
  isFireTile,
  type TileType,
  type World,
} from './world';

/** Stand and stare at a new god spring (in-game minutes). */
const GOD_SPRING_OBSERVE_MINUTES = 5;
/** Search the ground after the god empties his pack (in-game minutes). */
const GOD_CONFUSE_MINUTES = 10;
const GOD_CONFUSE_THOUGHT = '...where did it all go?';

/** Idle explore: short legs, short targets. */
const EXPLORE_LEG_MIN = 3;
const EXPLORE_LEG_MAX = 8;
const EXPLORE_RANGE_MIN = 4;
const EXPLORE_RANGE_MAX = 10;
/** Search (thirsty/hungry, no source): longer legs, farther targets. */
const SEARCH_LEG_MIN = 8;
const SEARCH_LEG_MAX = 15;
const SEARCH_RANGE_MIN = 4;
const SEARCH_RANGE_MAX = 15;
const LOOK_PAUSE_MIN = 1;
const LOOK_PAUSE_MAX = 3;

/** Only these can be sought via inventory swap. */
const GATHERABLE_RAW = new Set<ItemId>(['stick', 'stone', 'berry']);
/** Never seek these via swap. */
const CRAFTED_ITEMS = new Set<ItemId>([
  'sharp stone',
  'axe',
  'bundle',
  'crushed berry',
  'log',
  'torch',
  'cooked berry',
  'ash',
]);
/** Energy below this (absolute %) → tired → sleep in place. */
const TIRED_ENERGY = 25;
/** Search (thirst/hunger) may sleep when energy falls below this. */
const SEARCH_SLEEP_ENERGY = 15;
/** Don't sleep while thirst satisfaction is below this (except search collapse). */
const SLEEP_MIN_THIRST_SAT = 20;
/** Smoke landmark pull range (Manhattan). */
const SMOKE_RANGE = 15;
/** Day-1 expanding explore rings around spawn. */
const DAY1_RINGS = [8, 15, 25] as const;

export type Urgency =
  | 'thirst'
  | 'hunger'
  | 'energy'
  | 'craft'
  | 'gather'
  | 'explore'
  | 'search'
  | 'none';

const FRESH = new Set<TileType>(['freshwater']);
const ANY_WATER = new Set<TileType>(['freshwater', 'sea']);

export interface BrainDecision {
  urgency: Urgency;
  detail: string;
}

export interface FloatingText {
  text: string;
  life: number;
}

export interface BrainSave {
  sleeping: boolean;
  avoidedFood: TileType[];
  firstAteBerry: boolean;
  loggedSickRed: boolean;
  loggedSalty: boolean;
  loggedSearchThirst: boolean;
  loggedSearchHunger: boolean;
  loggedSmokeDiscover: boolean;
  fireSeenUpClose: boolean;
  craftAccHours: number;
  emptyBushes: string[];
  lastWasBushEmpty: boolean;
  day1Ring: number;
  craftDay: number;
  combineAttemptsToday: number;
  swapCooldownHours: number;
  seekItem: ItemId | null;
  exploreHeading: number;
  exploreLegLeft: number;
  explorePauseLeft: number;
  exploreGoal: GridPos | null;
  exploreLastStep: GridPos | null;
  /** God-spring wonder: approach then observe once per spring. */
  wonderSpring: GridPos | null;
  wonderPhase: 'approach' | 'observe' | null;
  wonderObserveLeft: number;
  wonderedSprings: string[];
  /** Minutes left confused after god emptied the pack (0 = none). */
  confuseLeft: number;
  pendingLogs: string[];
  pendingFloats: FloatingText[];
  lastDecision: BrainDecision;
  rngState: number;
}

/**
 * Rule-based brain with strict need bands.
 * Crafting RNG is seeded from the world seed (never Math.random).
 */
export class Brain {
  private sleeping = false;
  private readonly avoidedFood = new Set<TileType>();
  private firstAteBerry = false;
  private loggedSickRed = false;
  private loggedSalty = false;
  private loggedSearchThirst = false;
  private loggedSearchHunger = false;
  private loggedSmokeDiscover = false;
  /** After first look / burn — no more smoke chase until fear ends + stick craft. */
  private fireSeenUpClose = false;
  private craftAccHours = 0;
  /** Bushes known empty until world regrows fruit. */
  private readonly emptyBushes = new Set<string>();
  private lastWasBushEmpty = false;
  /** Day-1 ring index into DAY1_RINGS. */
  private day1Ring = 0;
  /** When true, decide may not beginMove / sleep / eat (mid-tile). */
  private moveLocked = false;
  /**
   * Tiles currently in LOS sight (from World.getVisibleTiles).
   * Exposed for later reaction phases — no behaviour uses this yet.
   */
  currentSight: readonly GridPos[] = [];
  private craftDay = 1;
  private combineAttemptsToday = 0;
  /** Hours until another inventory swap is allowed (max 1 / game hour). */
  private swapCooldownHours = 0;
  /** After a swap, prefer gathering this item. */
  private seekItem: ItemId | null = null;
  /** Correlated-walk heading in radians (0 = +x, π/2 = +y). */
  private exploreHeading = 0;
  /** Tiles left in the current walk leg before a look-around pause. */
  private exploreLegLeft = 0;
  /** In-game minutes left standing still ("looking around"). */
  private explorePauseLeft = 0;
  /** Short-horizon explore/search goal tile. */
  private exploreGoal: GridPos | null = null;
  /** Last step direction (for anti-backtrack weights). */
  private exploreLastStep: GridPos | null = null;
  /** Active god-spring reaction (null when idle). */
  private wonderSpring: GridPos | null = null;
  private wonderPhase: 'approach' | 'observe' | null = null;
  private wonderObserveLeft = 0;
  /** Springs that already got their one-shot observe reaction. */
  private readonly wonderedSprings = new Set<string>();
  /** God emptied the pack — stand idle while the thought bubble shows. */
  private confuseLeft = 0;
  private readonly rng: Rng;
  pendingLogs: string[] = [];
  /** Chronicle lines for god-spring wonder (flushed as gold events). */
  private pendingGodSpringLogs: string[] = [];
  /** Chronicle lines for god empty-inventory (flushed as gold events). */
  private pendingGodEmptyLogs: string[] = [];
  /** Ping-reaction cues: notice / observe VO, or cancel stare anim. */
  private pendingPingReactions: Array<'notice' | 'observe' | 'cancel'> = [];
  pendingFloats: FloatingText[] = [];
  lastDecision: BrainDecision = { urgency: 'none', detail: 'idle' };

  /** True while searching the ground after a god empty. */
  get isConfused(): boolean {
    return this.confuseLeft > 0;
  }

  constructor(seed: number) {
    this.rng = createRng(seed ^ 0xc0ffee11);
    // Seeded initial facing so the first leg isn't always +x.
    this.exploreHeading = this.rng() * Math.PI * 2;
  }

  captureSave(): BrainSave {
    return {
      sleeping: this.sleeping,
      avoidedFood: [...this.avoidedFood].sort(),
      firstAteBerry: this.firstAteBerry,
      loggedSickRed: this.loggedSickRed,
      loggedSalty: this.loggedSalty,
      loggedSearchThirst: this.loggedSearchThirst,
      loggedSearchHunger: this.loggedSearchHunger,
      loggedSmokeDiscover: this.loggedSmokeDiscover,
      fireSeenUpClose: this.fireSeenUpClose,
      craftAccHours: this.craftAccHours,
      emptyBushes: [...this.emptyBushes].sort(),
      lastWasBushEmpty: this.lastWasBushEmpty,
      day1Ring: this.day1Ring,
      craftDay: this.craftDay,
      combineAttemptsToday: this.combineAttemptsToday,
      swapCooldownHours: this.swapCooldownHours,
      seekItem: this.seekItem,
      exploreHeading: this.exploreHeading,
      exploreLegLeft: this.exploreLegLeft,
      explorePauseLeft: this.explorePauseLeft,
      exploreGoal: this.exploreGoal
        ? { x: this.exploreGoal.x, y: this.exploreGoal.y }
        : null,
      exploreLastStep: this.exploreLastStep
        ? { x: this.exploreLastStep.x, y: this.exploreLastStep.y }
        : null,
      wonderSpring: this.wonderSpring
        ? { x: this.wonderSpring.x, y: this.wonderSpring.y }
        : null,
      wonderPhase: this.wonderPhase,
      wonderObserveLeft: this.wonderObserveLeft,
      wonderedSprings: [...this.wonderedSprings].sort(),
      confuseLeft: this.confuseLeft,
      pendingLogs: this.pendingLogs.slice(),
      pendingFloats: this.pendingFloats.map((f) => ({
        text: f.text,
        life: f.life,
      })),
      lastDecision: {
        urgency: this.lastDecision.urgency,
        detail: this.lastDecision.detail,
      },
      rngState: this.rng.getState(),
    };
  }

  restoreSave(data: BrainSave): void {
    this.sleeping = data.sleeping;
    this.avoidedFood.clear();
    for (const t of data.avoidedFood) this.avoidedFood.add(t);
    this.firstAteBerry = data.firstAteBerry;
    this.loggedSickRed = data.loggedSickRed;
    this.loggedSalty = data.loggedSalty;
    this.loggedSearchThirst = data.loggedSearchThirst;
    this.loggedSearchHunger = data.loggedSearchHunger;
    this.loggedSmokeDiscover = data.loggedSmokeDiscover;
    this.fireSeenUpClose = data.fireSeenUpClose;
    this.craftAccHours = data.craftAccHours;
    this.emptyBushes.clear();
    for (const k of data.emptyBushes) this.emptyBushes.add(k);
    this.lastWasBushEmpty = data.lastWasBushEmpty;
    this.day1Ring = data.day1Ring;
    this.moveLocked = false;
    this.craftDay = data.craftDay;
    this.combineAttemptsToday = data.combineAttemptsToday;
    this.swapCooldownHours = data.swapCooldownHours;
    this.seekItem = data.seekItem;
    this.exploreHeading = data.exploreHeading;
    this.exploreLegLeft = data.exploreLegLeft;
    this.explorePauseLeft = data.explorePauseLeft;
    this.exploreGoal = data.exploreGoal
      ? { x: data.exploreGoal.x, y: data.exploreGoal.y }
      : null;
    this.exploreLastStep = data.exploreLastStep
      ? { x: data.exploreLastStep.x, y: data.exploreLastStep.y }
      : null;
    this.wonderSpring = data.wonderSpring
      ? { x: data.wonderSpring.x, y: data.wonderSpring.y }
      : null;
    this.wonderPhase = data.wonderPhase ?? null;
    this.wonderObserveLeft = data.wonderObserveLeft ?? 0;
    this.wonderedSprings.clear();
    for (const k of data.wonderedSprings ?? []) this.wonderedSprings.add(k);
    this.confuseLeft = data.confuseLeft ?? 0;
    this.pendingLogs = data.pendingLogs.slice();
    this.pendingFloats = data.pendingFloats.map((f) => ({
      text: f.text,
      life: f.life,
    }));
    this.lastDecision = {
      urgency: data.lastDecision.urgency,
      detail: data.lastDecision.detail,
    };
    this.rng.setState(data.rngState);
  }

  /** Log yesterday's combine attempts when the calendar day rolls. */
  tickCraftDay(day: number): void {
    if (day === this.craftDay) return;
    console.log(
      `[craft] Day ${this.craftDay}: ${this.combineAttemptsToday} combine attempts`,
    );
    this.craftDay = day;
    this.combineAttemptsToday = 0;
  }

  /**
   * Accrue craft attempts while in the idle band and standing still.
   */
  noteIdleTime(man: Man, hoursDelta: number): void {
    if (!man.alive || hoursDelta <= 0) return;
    this.swapCooldownHours = Math.max(0, this.swapCooldownHours - hoursDelta);
    if (!man.isIdleBand || man.moving || man.action === 'sleep') {
      if (!man.isIdleBand) this.craftAccHours = 0;
      return;
    }
    this.craftAccHours += hoursDelta;
  }

  decide(
    man: Man,
    world: World,
    opts: { moveLocked?: boolean; visible?: readonly GridPos[] } = {},
  ): BrainDecision {
    this.moveLocked = opts.moveLocked ?? false;
    // Sight set for later phases (no new behaviour yet).
    this.currentSight = opts.visible ?? world.getVisibleTiles();
    this.syncEmptyBushes(world);

    if (!man.alive) {
      this.lastDecision = { urgency: 'none', detail: 'dead' };
      return this.lastDecision;
    }

    const thirstCrit = man.satCritical(man.thirstSat);
    const hungerCrit = man.satCritical(man.hungerSat);
    const energyCrit = man.satCritical(man.energySat);

    // Finish pick/gather pose before pathing again (critical needs may interrupt).
    if (man.isGathering) {
      if (!thirstCrit && !hungerCrit) {
        this.lastDecision = { urgency: 'gather', detail: 'picking' };
        return this.lastDecision;
      }
      man.gatherHoldHours = 0;
    }

    // Critical thirst/hunger interrupt sleep.
    if (this.sleeping && !thirstCrit && !hungerCrit) {
      if (man.isRested()) {
        this.sleeping = false;
      } else {
        if (!this.moveLocked) man.startSleep();
        this.lastDecision = { urgency: 'energy', detail: 'sleeping' };
        return this.lastDecision;
      }
    } else if (this.sleeping) {
      this.sleeping = false;
      if (thirstCrit) {
        this.pendingLogs.push('woke up thirsty');
      } else if (hungerCrit) {
        this.pendingLogs.push('woke up hungry');
      }
    }

    // ——— a/b) Any need < 30%: SURVIVE or SEARCH ———
    // Search may collapse to sleep when energy is critical-low.
    if (
      (thirstCrit || hungerCrit) &&
      man.energy < SEARCH_SLEEP_ENERGY &&
      !this.moveLocked
    ) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = {
        urgency: 'energy',
        detail: 'collapsed while searching',
      };
      return this.lastDecision;
    }

    if (thirstCrit) {
      this.abortWonder();
      this.abortConfusion(man);
      return this.surviveDrink(man, world);
    }
    if (hungerCrit) {
      this.abortWonder();
      this.abortConfusion(man);
      return this.surviveFood(man, world);
    }

    // Tired: energy < 25% → sleep in place (unless desperately thirsty).
    if (
      man.energy < TIRED_ENERGY &&
      man.thirstSat >= SLEEP_MIN_THIRST_SAT &&
      !this.moveLocked
    ) {
      this.abortWonder();
      this.abortConfusion(man);
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'tired — sleeping' };
      return this.lastDecision;
    }

    if (
      energyCrit &&
      man.thirstSat >= SLEEP_MIN_THIRST_SAT &&
      !this.moveLocked
    ) {
      this.abortWonder();
      this.abortConfusion(man);
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'collapsing to rest' };
      return this.lastDecision;
    }

    // ——— God empty: confused search after inventory wipe ———
    const confused = this.reactConfusion(man);
    if (confused) return confused;

    // ——— God ping: unnatural spring — drop low-priority work once per spring ———
    const wonder = this.reactToGodSpring(man, world);
    if (wonder) return wonder;

    // ——— Fire: first look / fear / post-fear torch chain ———
    if (
      man.thirstSat > NEED.critical &&
      man.hungerSat > NEED.critical &&
      man.energySat > NEED.critical
    ) {
      const fire = this.reactToFire(man, world);
      if (fire) return fire;
      const chain = this.seekFireCraftChain(man, world);
      if (chain) return chain;
    }

    // ——— c) Needs 30–60%: proactively visit known sources ———
    if (man.satProactive(man.thirstSat) && this.hasKnownWater(man, world)) {
      return this.seekDrink(man, world, 'proactive drink');
    }
    if (man.satProactive(man.hungerSat) && this.hasKnownFood(man, world)) {
      return this.seekFood(man, world, 'proactive eat');
    }
    if (
      man.satProactive(man.energySat) &&
      man.thirstSat >= SLEEP_MIN_THIRST_SAT &&
      !this.moveLocked
    ) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'resting while able' };
      return this.lastDecision;
    }

    // ——— d) All needs > 60%: IDLE gather / combine / explore ———
    if (man.isIdleBand) {
      const frontierNear = this.hasNearbyFog(man, world, 10);

      // Prefer untried slot pairs first (includes stone+stone via two slots).
      const craft = this.tryCuriosity(man, /* untriedOnly */ true);
      if (craft) return craft;

      // Stay put to build craftAccHours — but not when fog is close; go discover.
      if (this.hasUntriedPair(man) && !frontierNear) {
        return this.ponderCombinations(man);
      }

      // No untried pairs left with current inventory → swap toward a recipe input.
      const swap = this.trySwapForRecipe(man, world);
      if (swap) return swap;

      // INT < 3 may retry failed pairs after swap isn't possible.
      if (!man.remembersFailures()) {
        const retry = this.tryCuriosity(man, /* untriedOnly */ false);
        if (retry) return retry;
        if (this.hasComboPair(man, false) && !frontierNear) {
          return this.ponderCombinations(man);
        }
      }

      const place = this.tryPlaceCampfire(man, world);
      if (place) return place;

      const fireCraft = this.tryFireCraft(man, world);
      if (fireCraft) return fireCraft;

      const chop = this.tryChopTree(man, world);
      if (chop) return chop;

      // Don't farm the same tree forever while unexplored land is nearby.
      if (!frontierNear) {
        const gather = this.tryGather(man, world);
        if (gather) return gather;
      } else {
        // Still allow a quick adjacent pickup, but don't path across the map.
        const local = this.harvestAdjacent(man, world);
        if (local) return local;
      }

      return this.exploreNatural(man, world, false, 'exploring');
    }

    this.craftAccHours = 0;
    return this.exploreNatural(man, world, false, 'exploring');
  }

  takePendingLogs(): string[] {
    const logs = this.pendingLogs;
    this.pendingLogs = [];
    return logs;
  }

  takePendingGodSpringLogs(): string[] {
    const logs = this.pendingGodSpringLogs;
    this.pendingGodSpringLogs = [];
    return logs;
  }

  takePendingGodEmptyLogs(): string[] {
    const logs = this.pendingGodEmptyLogs;
    this.pendingGodEmptyLogs = [];
    return logs;
  }

  takePendingPingReactions(): Array<'notice' | 'observe' | 'cancel'> {
    const cues = this.pendingPingReactions;
    this.pendingPingReactions = [];
    return cues;
  }

  /**
   * God wiped the pack: cancel the current task and search the ground ~10 min.
   */
  onInventoryEmptied(man: Man): void {
    this.beginConfusion(man);
  }

  takePendingFloats(): FloatingText[] {
    const floats = this.pendingFloats;
    this.pendingFloats = [];
    return floats;
  }

  private drinkAllow(man: Man): ReadonlySet<TileType> {
    return man.knowsSeaIsSalty ? FRESH : ANY_WATER;
  }

  private hasKnownWater(man: Man, world: World): boolean {
    return world.nearestWaterApproach(man.pos, this.drinkAllow(man)) !== null;
  }

  private hasKnownFood(man: Man, world: World): boolean {
    if (
      man.hasItem('berry') ||
      man.hasItem('crushed berry') ||
      man.hasItem('cooked berry')
    ) {
      return true;
    }
    return world.knowsEdibleFood(this.avoidedFood);
  }

  /**
   * First smoke pull → optional burn → 6h fear → then torch curiosity returns.
   */
  private reactToFire(man: Man, world: World): BrainDecision | null {
    const fire = world.nearestFire(man.pos);
    if (!fire) return null;
    const dist = Math.abs(man.x - fire.x) + Math.abs(man.y - fire.y);
    const now = world.gameTime;

    if (dist <= SMOKE_RANGE && !this.loggedSmokeDiscover) {
      this.loggedSmokeDiscover = true;
      this.pendingLogs.push('Discovered SMOKE');
      this.pendingFloats.push({ text: 'SMOKE', life: 1.5 });
    }

    // Standing on fire: burn once or step off.
    if (dist === 0 && isFireTile(world.get(man.x, man.y))) {
      if (!man.knowsFireIsHot) {
        man.burnOnFire(now);
        this.fireSeenUpClose = true;
        this.pendingLogs.push('touched FIRE. Hot! Burned.');
        this.pendingLogs.push('Learned: fire is hot');
        this.lastDecision = { urgency: 'gather', detail: 'burned by fire' };
        return this.lastDecision;
      }
      return this.stepAwayFromFire(man, world);
    }

    // During fear: keep distance, don't chase.
    if (man.fearsFire(now)) {
      if (dist <= 1) return this.stepAwayFromFire(man, world);
      return null;
    }

    // Already knows fire — craft chain handles re-approach with a stick.
    if (man.knowsFireIsHot || this.fireSeenUpClose) return null;

    if (dist > SMOKE_RANGE) return null;

    if (dist === 1) {
      this.fireSeenUpClose = true;
      if (!man.knowsFireIsHot && man.intelligence < 6 && this.rng() < 0.55) {
        man.burnOnFire(now);
        this.pendingLogs.push('touched FIRE. Hot! Burned.');
        this.pendingLogs.push('Learned: fire is hot');
        this.lastDecision = { urgency: 'gather', detail: 'burned by fire' };
        return this.lastDecision;
      }
      man.action = 'idle';
      this.lastDecision = {
        urgency: 'explore',
        detail: 'watched fire — moving on',
      };
      return this.lastDecision;
    }

    return this.approachFireRing(man, world, fire, 'drawn to smoke');
  }

  /**
   * After fear ends: stick → torch → campfire → cooked berry.
   */
  private seekFireCraftChain(man: Man, world: World): BrainDecision | null {
    if (!man.knowsFireIsHot) return null;
    if (man.fearsFire(world.gameTime)) return null;

    const fire = world.nearestFire(man.pos);
    if (!fire) return null;

    const place = this.tryPlaceCampfire(man, world);
    if (place) return place;

    // stick+stick → bundle so torch+bundle can place a campfire.
    const bundle = this.tryCraftBundleForCampfire(man);
    if (bundle) return bundle;

    const adjCraft = this.tryFireCraft(man, world);
    if (adjCraft) return adjCraft;

    const dist = Math.abs(man.x - fire.x) + Math.abs(man.y - fire.y);

    // Holding stick (or need torch): approach to 1 tile and light it.
    if (
      man.hasItem('stick') &&
      man.hasInventorySpace() &&
      (!man.foundRecipes.has('torch') || man.countItem('torch') < 1)
    ) {
      if (dist === 1) {
        const craft = this.tryFireCraft(man, world);
        if (craft) return craft;
      }
      if (dist > 1) {
        return this.approachFireRing(man, world, fire, 'bringing stick to fire');
      }
    }

    // Need materials for the chain — gather stick / berry when missing.
    if (!man.foundRecipes.has('torch') || man.countItem('torch') < 1) {
      if (!man.hasItem('stick')) {
        const g = this.tryGatherStick(man, world);
        if (g) return g;
      }
    } else if (
      !man.hasItem('bundle') &&
      man.hasItem('torch')
    ) {
      if (man.countItem('stick') < 2) {
        const g = this.tryGatherStick(man, world);
        if (g) return g;
      }
    } else if (
      man.foundRecipes.has('campfire') ||
      world.listFires().some((f) => world.get(f.x, f.y) === 'campfire')
    ) {
      if (
        !man.foundRecipes.has('cooked-berry') &&
        !man.hasItem('berry') &&
        !man.hasItem('cooked berry')
      ) {
        const g = this.tryGather(man, world);
        if (g) return g;
      }
      // Walk to campfire with berry.
      if (man.hasItem('berry') && !man.foundRecipes.has('cooked-berry')) {
        const camp = world
          .listFires()
          .find((f) => world.get(f.x, f.y) === 'campfire');
        if (camp) {
          const d =
            Math.abs(man.x - camp.x) + Math.abs(man.y - camp.y);
          if (d === 1) {
            const c = this.tryFireCraft(man, world);
            if (c) return c;
          }
          if (d > 1) {
            return this.approachFireRing(
              man,
              world,
              camp,
              'bringing berry to campfire',
            );
          }
        }
      }
    }

    return null;
  }

  private tryGatherStick(man: Man, world: World): BrainDecision | null {
    const needed = missingRecipeInputs(man.foundRecipes);
    needed.add('stick');
    if (man.countItem('stick') >= MAX_STACK && this.seekItem !== 'stick') {
      return null;
    }
    if (!man.hasInventorySpace() && man.countItem('stick') < 1) return null;
    this.seekItem = 'stick';
    return this.tryGather(man, world);
  }

  private tryCraftBundleForCampfire(man: Man): BrainDecision | null {
    if (this.moveLocked) return null;
    if (!man.hasItem('torch') || man.hasItem('bundle')) return null;
    if (man.countItem('stick') < 2) return null;
    const recipe = findRecipe('stick', 'stick');
    if (!recipe) return null;
    if (!man.removePair('stick', 'stick')) return null;
    const added = man.addItem(recipe.output);
    const first = man.markRecipeFound(recipe.id);
    this.pendingLogs.push('combined stick + stick = bundle!');
    if (added.newDiscovery) {
      this.pendingLogs.push('Discovered BUNDLE');
    }
    if (first) this.pendingLogs.push(recipe.description);
    this.pendingFloats.push({ text: 'bundle', life: 1.8 });
    man.action = 'craft';
    this.lastDecision = { urgency: 'craft', detail: 'crafted bundle' };
    return this.lastDecision;
  }

  private approachFireRing(
    man: Man,
    world: World,
    fire: GridPos,
    detail: string,
  ): BrainDecision | null {
    const ring = world.walkableNeighbours(fire);
    if (ring.length === 0) return null;
    const goal = ring.reduce((b, p) => {
      const db = Math.abs(b.x - man.x) + Math.abs(b.y - man.y);
      const dp = Math.abs(p.x - man.x) + Math.abs(p.y - man.y);
      return dp < db ? p : b;
    });
    if (goal.x === man.x && goal.y === man.y) return null;
    const step = world.stepTowardWobbly(man.pos, goal);
    if (!step || !this.tryBeginMove(man, step)) return null;
    this.lastDecision = { urgency: 'craft', detail };
    return this.lastDecision;
  }

  private stepAwayFromFire(man: Man, world: World): BrainDecision | null {
    const away = world.randomStep(man.pos);
    if (!away || !this.tryBeginMove(man, away)) return null;
    this.lastDecision = { urgency: 'explore', detail: 'backing from fire' };
    return this.lastDecision;
  }

  private tryBeginMove(man: Man, step: GridPos): boolean {
    if (this.moveLocked || man.isGathering) return false;
    man.beginMove(step);
    return true;
  }

  private tryFireCraft(man: Man, world: World): BrainDecision | null {
    if (this.moveLocked) return null;
    // stick + fire → torch; berry + campfire → cooked berry
    const adjFire = this.adjacentFire(man, world);
    if (!adjFire) return null;
    const tile = world.get(adjFire.x, adjFire.y);

    if (man.hasItem('stick') && man.hasInventorySpace()) {
      const wr = findWorldRecipe('stick', tile);
      if (wr && (!man.foundRecipes.has(wr.id) || man.countItem('torch') < 1)) {
        if (!man.removeOne('stick')) return null;
        const added = man.addItem(wr.output);
        man.lightTorch(world.gameTime);
        const first = man.markRecipeFound(wr.id);
        const outLabel = man.itemLabel(wr.output);
        this.pendingLogs.push(`stick + fire = ${outLabel}!`);
        if (added.newDiscovery) {
          this.pendingLogs.push(`Discovered ${outLabel.toUpperCase()}`);
        }
        if (first) this.pendingLogs.push(wr.description);
        this.pendingFloats.push({ text: outLabel, life: 1.8 });
        man.action = 'craft';
        this.lastDecision = { urgency: 'craft', detail: `crafted ${outLabel}` };
        return this.lastDecision;
      }
    }

    if (man.hasItem('berry') && man.hasInventorySpace() && tile === 'campfire') {
      const wr = findWorldRecipe('berry', 'campfire');
      if (wr && (!man.foundRecipes.has(wr.id) || man.countItem('cooked berry') < 1)) {
        if (!man.removeOne('berry')) return null;
        const added = man.addItem(wr.output);
        const first = man.markRecipeFound(wr.id);
        const outLabel = man.itemLabel(wr.output);
        this.pendingLogs.push(`berry + campfire = ${outLabel}!`);
        if (added.newDiscovery) {
          this.pendingLogs.push(`Discovered ${outLabel.toUpperCase()}`);
        }
        if (first) this.pendingLogs.push(wr.description);
        this.pendingFloats.push({ text: outLabel, life: 1.8 });
        man.action = 'craft';
        this.lastDecision = { urgency: 'craft', detail: `crafted ${outLabel}` };
        return this.lastDecision;
      }
    }

    return null;
  }

  private tryPlaceCampfire(man: Man, world: World): BrainDecision | null {
    if (this.moveLocked) return null;
    if (!man.hasItem('torch') || !man.hasItem('bundle')) return null;
    const recipe = findPlaceRecipe('torch', 'bundle');
    if (!recipe) return null;

    const hasCampfire = world
      .listFires()
      .some((f) => world.get(f.x, f.y) === 'campfire');
    if (hasCampfire && man.foundRecipes.has(recipe.id)) return null;

    const here = world.get(man.x, man.y);
    if (
      here !== 'grass' &&
      here !== 'sand' &&
      here !== 'stump' &&
      here !== 'burntStump'
    ) {
      return null;
    }
    if (!man.removeOne('torch') || !man.removeOne('bundle')) return null;
    if (!world.placeCampfire(man.x, man.y)) {
      man.addItem('torch');
      man.addItem('bundle');
      return null;
    }
    man.torchExpiresAt = -1;
    const first = man.markRecipeFound(recipe.id);
    this.pendingLogs.push('torch + bundle = campfire!');
    this.pendingLogs.push('Discovered CAMPFIRE');
    if (first) this.pendingLogs.push(recipe.description);
    this.pendingFloats.push({ text: 'CAMPFIRE', life: 1.8 });
    man.action = 'craft';
    this.lastDecision = { urgency: 'craft', detail: 'built campfire' };
    return this.lastDecision;
  }

  private adjacentFire(man: Man, world: World): GridPos | null {
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const x = man.x + d.x;
      const y = man.y + d.y;
      if (!world.inBounds(x, y)) continue;
      if (isFireTile(world.get(x, y))) return { x, y };
    }
    return null;
  }

  /**
   * One-shot reaction to a god-created spring in sight: walk to a bank,
   * observe ~5 game minutes, then drink if thirst is in the drink band.
   */
  private reactToGodSpring(man: Man, world: World): BrainDecision | null {
    this.syncVisibleGodSprings(world);

    if (!this.wonderPhase || !this.wonderSpring) {
      const next = this.findUnwonderedVisibleSpring(world);
      if (!next) return null;
      this.beginWonder(next);
    }

    const spring = this.wonderSpring!;
    if (this.wonderPhase === 'approach') {
      return this.wonderApproach(man, world, spring);
    }
    if (this.wonderPhase === 'observe') {
      return this.wonderObserve(man, world, spring);
    }
    return null;
  }

  /** Update known when a fogged spring enters LOS. */
  private syncVisibleGodSprings(world: World): void {
    for (const p of world.listGodSprings()) {
      world.revealGodSpringIfSeen(p.x, p.y);
    }
  }

  private findUnwonderedVisibleSpring(world: World): GridPos | null {
    for (const p of world.listGodSprings()) {
      const key = springKey(p.x, p.y);
      if (this.wonderedSprings.has(key)) continue;
      if (!world.isVisible(p.x, p.y)) continue;
      if (world.get(p.x, p.y) !== 'freshwater') continue;
      if (world.known[p.y]![p.x] !== 'freshwater') continue;
      return p;
    }
    return null;
  }

  private beginWonder(spring: GridPos): void {
    this.wonderSpring = { x: spring.x, y: spring.y };
    this.wonderPhase = 'approach';
    this.wonderObserveLeft = GOD_SPRING_OBSERVE_MINUTES;
    // Drop explore / craft linger.
    this.exploreGoal = null;
    this.exploreLegLeft = 0;
    this.explorePauseLeft = 0;
    this.craftAccHours = 0;
    this.sleeping = false;
    this.pendingPingReactions.push('notice');
    if (readDebugPingFlag()) {
      console.info(
        `[godPing] observe-start spring=(${spring.x},${spring.y})`,
      );
    }
  }

  private abortWonder(): void {
    if (this.wonderPhase === 'observe') {
      this.pendingPingReactions.push('cancel');
    }
    this.wonderSpring = null;
    this.wonderPhase = null;
    this.wonderObserveLeft = 0;
  }

  private beginConfusion(man: Man): void {
    this.abortWonder();
    this.sleeping = false;
    this.exploreGoal = null;
    this.exploreLegLeft = 0;
    this.explorePauseLeft = 0;
    this.exploreLastStep = null;
    this.craftAccHours = 0;
    this.seekItem = null;
    man.gatherHoldHours = 0;
    man.cancelMove();
    man.action = 'idle';
    this.confuseLeft = GOD_CONFUSE_MINUTES;

    this.pendingFloats.push({ text: GOD_CONFUSE_THOUGHT, life: 14 });
    this.pendingGodEmptyLogs.push(
      'everything he carried vanished. He searched the ground for a long time.',
    );
    if (readDebugGodFlag()) {
      console.info('[godEmpty] confusion-start');
    }
  }

  private abortConfusion(_man: Man): void {
    if (this.confuseLeft > 0 && readDebugGodFlag()) {
      console.info('[godEmpty] confusion-end (interrupted)');
    }
    this.confuseLeft = 0;
  }

  private reactConfusion(man: Man): BrainDecision | null {
    if (this.confuseLeft <= 0) return null;

    if (this.moveLocked) {
      man.action = 'idle';
      this.lastDecision = { urgency: 'none', detail: 'confused' };
      return this.lastDecision;
    }

    this.confuseLeft -= 1;
    if (this.confuseLeft <= 0 && readDebugGodFlag()) {
      console.info('[godEmpty] confusion-end');
    }
    // Keep the thought bubble alive while he stands idle.
    if (this.confuseLeft === Math.floor(GOD_CONFUSE_MINUTES / 2)) {
      this.pendingFloats.push({ text: GOD_CONFUSE_THOUGHT, life: 8 });
    }

    man.action = 'idle';
    this.lastDecision = { urgency: 'none', detail: 'confused' };
    return this.lastDecision;
  }

  private wonderApproach(
    man: Man,
    world: World,
    spring: GridPos,
  ): BrainDecision {
    if (this.isBesideSpring(man, spring)) {
      return this.enterWonderObserve(man, spring);
    }

    const stand = this.springApproachTile(man, world, spring);
    if (!stand) {
      // No bank — treat as observed so we don't soft-lock.
      this.finishWonder(man, world, spring, false);
      return this.lastDecision;
    }

    if (stand.x === man.x && stand.y === man.y) {
      return this.enterWonderObserve(man, spring);
    }

    const step = world.stepToward(man.pos, stand);
    if (step && this.tryBeginMove(man, step)) {
      this.lastDecision = {
        urgency: 'explore',
        detail: `approaching spring (${spring.x},${spring.y})`,
      };
      return this.lastDecision;
    }

    man.action = 'idle';
    this.lastDecision = {
      urgency: 'explore',
      detail: 'blocked from spring',
    };
    return this.lastDecision;
  }

  private wonderObserve(
    man: Man,
    world: World,
    spring: GridPos,
  ): BrainDecision {
    this.faceToward(man, spring);
    if (this.moveLocked) {
      man.action = 'idle';
      this.lastDecision = { urgency: 'explore', detail: 'observing spring' };
      return this.lastDecision;
    }

    if (this.wonderObserveLeft > 0) {
      this.wonderObserveLeft -= 1;
      man.action = 'idle';
      this.lastDecision = { urgency: 'explore', detail: 'observing spring' };
      return this.lastDecision;
    }

    // Drink when thirst is at/above the proactive drink threshold (sat ≤ idle).
    const thirsty = man.thirstSat <= NEED.idle;
    let drank = false;
    if (thirsty && this.isBesideSpring(man, spring)) {
      man.drink();
      drank = true;
      this.lastDecision = { urgency: 'thirst', detail: 'drank god spring' };
      if (readDebugPingFlag()) {
        console.info(`[godPing] drink spring=(${spring.x},${spring.y})`);
      }
    } else {
      man.action = 'idle';
      this.lastDecision = {
        urgency: 'explore',
        detail: 'finished observing spring',
      };
    }
    this.finishWonder(man, world, spring, drank);
    return this.lastDecision;
  }

  private enterWonderObserve(man: Man, spring: GridPos): BrainDecision {
    this.faceToward(man, spring);
    this.wonderPhase = 'observe';
    this.wonderObserveLeft = GOD_SPRING_OBSERVE_MINUTES;
    man.action = 'idle';
    this.pendingPingReactions.push('observe');
    if (readDebugPingFlag()) {
      console.info(`[godPing] observe spring=(${spring.x},${spring.y})`);
    }
    this.lastDecision = { urgency: 'explore', detail: 'observing spring' };
    return this.lastDecision;
  }

  private finishWonder(
    _man: Man,
    _world: World,
    spring: GridPos,
    drank: boolean,
  ): void {
    const key = springKey(spring.x, spring.y);
    this.wonderedSprings.add(key);
    this.wonderSpring = null;
    this.wonderPhase = null;
    this.wonderObserveLeft = 0;
    const line = drank
      ? 'water rose from dry earth. He stared at it, then drank.'
      : 'water rose from dry earth. He stared at it.';
    this.pendingGodSpringLogs.push(line);
  }

  private faceToward(man: Man, target: GridPos): void {
    const dx = target.x - man.x;
    const dy = target.y - man.y;
    if (dx === 0 && dy === 0) return;
    this.exploreHeading = Math.atan2(dy, dx);
  }

  private isBesideSpring(man: Man, spring: GridPos): boolean {
    return Math.abs(man.x - spring.x) + Math.abs(man.y - spring.y) === 1;
  }

  private springApproachTile(
    man: Man,
    world: World,
    spring: GridPos,
  ): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const x = spring.x + d.x;
      const y = spring.y + d.y;
      if (!world.isWalkable(x, y)) continue;
      const dist = Math.abs(man.x - x) + Math.abs(man.y - y);
      if (dist < bestDist) {
        bestDist = dist;
        best = { x, y };
      }
    }
    return best;
  }

  private surviveDrink(man: Man, world: World): BrainDecision {
    if (this.hasKnownWater(man, world)) {
      return this.seekDrink(man, world, 'survive drink');
    }
    if (!this.loggedSearchThirst) {
      this.loggedSearchThirst = true;
      this.pendingLogs.push('thirsty. No water known. Searching...');
    }
    return this.exploreNatural(man, world, true, 'searching for water');
  }

  private surviveFood(man: Man, world: World): BrainDecision {
    if (this.hasKnownFood(man, world)) {
      return this.seekFood(man, world, 'survive eat');
    }
    if (!this.loggedSearchHunger) {
      this.loggedSearchHunger = true;
      this.pendingLogs.push('hungry. No food known. Searching...');
    }
    return this.exploreNatural(man, world, true, 'searching for food');
  }

  private seekDrink(
    man: Man,
    world: World,
    mode: string,
  ): BrainDecision {
    const allow = this.drinkAllow(man);

    const beside = world.adjacentKnownWater(man.pos, allow);
    if (beside) {
      return this.drinkTile(man, beside);
    }

    const stand = world.nearestWaterApproach(man.pos, allow);
    if (!stand) {
      return this.exploreNatural(man, world, true, 'seeking water');
    }

    if (stand.x === man.x && stand.y === man.y) {
      const again = world.adjacentKnownWater(man.pos, allow);
      if (again) return this.drinkTile(man, again);
      return this.exploreNatural(man, world, true, 'blocked from water');
    }

    const step = world.stepToward(man.pos, stand);
    if (step && this.tryBeginMove(man, step)) {
      this.lastDecision = {
        urgency: 'thirst',
        detail: `${mode} → (${stand.x},${stand.y})`,
      };
      return this.lastDecision;
    }

    return this.exploreNatural(man, world, true, 'blocked from water');
  }

  private drinkTile(man: Man, kind: TileType): BrainDecision {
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

  private seekFood(
    man: Man,
    world: World,
    mode: string,
  ): BrainDecision {
    if (
      man.hasItem('berry') ||
      man.hasItem('crushed berry') ||
      man.hasItem('cooked berry')
    ) {
      return this.eatCarried(man);
    }

    const here = world.get(man.x, man.y);
    if (
      isBerryTile(here) &&
      world.known[man.y]![man.x] !== null &&
      world.hasBerries[man.y]![man.x] &&
      !this.avoidedFood.has(here) &&
      !this.isBushMarkedEmpty(man.x, man.y)
    ) {
      return this.eatAt(man, world, man.x, man.y);
    }

    const bush = this.nearestStockedBush(man, world);
    if (!bush) {
      this.lastWasBushEmpty = false;
      return this.exploreNatural(man, world, true, 'seeking food');
    }

    if (bush.x === man.x && bush.y === man.y) {
      return this.eatAt(man, world, bush.x, bush.y);
    }

    const step = world.stepToward(man.pos, bush);
    if (step && this.tryBeginMove(man, step)) {
      this.lastWasBushEmpty = false;
      this.lastDecision = {
        urgency: 'hunger',
        detail: `${mode} → bush (${bush.x},${bush.y})`,
      };
      return this.lastDecision;
    }

    return this.exploreNatural(man, world, true, 'blocked from food');
  }

  private nearestStockedBush(man: Man, world: World): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        const known = world.known[y]![x];
        if (!known || !isBerryTile(known)) continue;
        if (this.avoidedFood.has(known)) continue;
        if (!world.hasBerries[y]![x]) continue;
        if (this.isBushMarkedEmpty(x, y)) continue;
        const d = Math.abs(man.x - x) + Math.abs(man.y - y);
        if (d < bestDist) {
          bestDist = d;
          best = { x, y };
        }
      }
    }
    return best;
  }

  private bushKey(x: number, y: number): string {
    return `${x},${y}`;
  }

  private isBushMarkedEmpty(x: number, y: number): boolean {
    return this.emptyBushes.has(this.bushKey(x, y));
  }

  private markBushEmpty(x: number, y: number): void {
    this.emptyBushes.add(this.bushKey(x, y));
  }

  /** Drop marks once the world has regrown fruit. */
  private syncEmptyBushes(world: World): void {
    for (const key of [...this.emptyBushes]) {
      const comma = key.indexOf(',');
      const x = Number(key.slice(0, comma));
      const y = Number(key.slice(comma + 1));
      if (!world.inBounds(x, y) || world.hasBerries[y]![x]) {
        this.emptyBushes.delete(key);
      }
    }
  }

  private eatCarried(man: Man): BrainDecision {
    const eaten = man.eatFromInventory();
    if (!eaten) {
      this.lastDecision = { urgency: 'hunger', detail: 'no food in pack' };
      return this.lastDecision;
    }
    this.lastDecision = {
      urgency: 'hunger',
      detail: `eating ${man.itemLabel(eaten)}`,
    };
    return this.lastDecision;
  }

  private eatAt(man: Man, world: World, x: number, y: number): BrainDecision {
    if (this.moveLocked) {
      this.lastDecision = { urgency: 'hunger', detail: 'heading to food' };
      return this.lastDecision;
    }
    const type = world.get(x, y);
    if (!world.pickBerries(x, y)) {
      this.markBushEmpty(x, y);
      if (this.lastWasBushEmpty) {
        this.lastWasBushEmpty = false;
        return this.exploreNatural(man, world, true, 'seeking food');
      }
      this.lastWasBushEmpty = true;
      const next = this.nearestStockedBush(man, world);
      if (next) return this.seekFood(man, world, 'next bush');
      return this.exploreNatural(man, world, true, 'seeking food');
    }

    this.lastWasBushEmpty = false;
    this.markBushEmpty(x, y); // just picked — empty until regrow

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

  private tryCuriosity(man: Man, untriedOnly: boolean): BrainDecision | null {
    if (man.inventory.length < 2) return null;

    const interval = 1 / man.comboAttemptsPerHour();
    let acted: BrainDecision | null = null;

    while (this.craftAccHours >= interval) {
      this.craftAccHours -= interval;
      acted = this.attemptCombine(man, untriedOnly);
      if (acted) break;
      if (!this.hasComboPair(man, untriedOnly)) {
        this.craftAccHours = 0;
        break;
      }
    }

    return acted;
  }

  /** Stand still while the craft timer fills (idle-band curiosity). */
  private ponderCombinations(man: Man): BrainDecision {
    man.action = 'idle';
    this.lastDecision = {
      urgency: 'craft',
      detail: 'pondering combinations',
    };
    return this.lastDecision;
  }

  /** Any two inventory slots whose pair key has never been attempted. */
  private hasUntriedPair(man: Man): boolean {
    return this.hasComboPair(man, true);
  }

  /**
   * Build candidate pairs from inventory SLOTS (i < j), not unique types.
   * stone@0 + stone@1 is a valid same-type pair.
   */
  private hasComboPair(man: Man, untriedOnly: boolean): boolean {
    return this.listComboPairs(man, untriedOnly).length > 0;
  }

  private listComboPairs(
    man: Man,
    untriedOnly: boolean,
  ): [ItemId, ItemId, number, number][] {
    const items = man.inventory;
    const options: [ItemId, ItemId, number, number][] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        if (!this.pairIsUseful(man, a, b)) continue;
        const key = pairKey(a, b);
        if (untriedOnly && man.failedCombos.has(key)) continue;
        if (
          !untriedOnly &&
          man.remembersFailures() &&
          man.failedCombos.has(key)
        ) {
          continue;
        }
        options.push([a, b, i, j]);
      }
    }
    return options;
  }

  /**
   * Known recipes are not repeated unless the output is still needed
   * for an undiscovered recipe, and never past 1 of that crafted item.
   */
  private pairIsUseful(man: Man, a: ItemId, b: ItemId): boolean {
    // Place recipes are handled by tryPlaceCampfire, not inventory combine.
    if (findPlaceRecipe(a, b)) return false;
    const recipe = findRecipe(a, b);
    if (!recipe || !man.foundRecipes.has(recipe.id)) return true;
    if (man.countItem(recipe.output) >= 1) return false;
    return missingRecipeInputs(man.foundRecipes).has(recipe.output);
  }

  private attemptCombine(
    man: Man,
    untriedOnly: boolean,
  ): BrainDecision | null {
    const pair = this.pickComboPair(man, untriedOnly);
    if (!pair) return null;

    const [a, b, ia, ib] = pair;
    this.combineAttemptsToday += 1;

    const recipe = findRecipe(a, b);
    const labelA = man.itemLabel(a);
    const labelB = man.itemLabel(b);

    if (recipe && !this.pairIsUseful(man, a, b)) return null;

    if (!recipe) {
      // Only mark failed for pairs we actually tried with both items in hand.
      const key = pairKey(a, b);
      man.recordFailedCombo(key);
      this.pendingLogs.push(`${labelA} + ${labelB}... nothing.`);
      man.action = 'craft';
      this.lastDecision = {
        urgency: 'craft',
        detail: `tried ${labelA} + ${labelB}`,
      };
      return this.lastDecision;
    }

    const ordered = [ia, ib].sort((x, y) => y - x);
    man.inventory.splice(ordered[0]!, 1);
    man.inventory.splice(ordered[1]!, 1);

    const added = man.addItem(recipe.output);
    man.markRecipeFound(recipe.id);
    const outLabel = man.itemLabel(recipe.output);
    this.pendingLogs.push(`combined ${labelA} + ${labelB} = ${outLabel}!`);
    if (added.newDiscovery) {
      this.pendingLogs.push(`Discovered ${outLabel.toUpperCase()}`);
    }
    this.pendingLogs.push(recipe.description);
    this.pendingFloats.push({ text: outLabel, life: 1.8 });
    man.action = 'craft';
    this.lastDecision = {
      urgency: 'craft',
      detail: `crafted ${outLabel}`,
    };
    return this.lastDecision;
  }

  /**
   * Seeded pick of two inventory slot indices.
   * Same-type pairs (stone+stone) come from two different slots.
   */
  private pickComboPair(
    man: Man,
    untriedOnly: boolean,
  ): [ItemId, ItemId, number, number] | null {
    const options = this.listComboPairs(man, untriedOnly);
    if (options.length === 0) return null;
    return options[Math.floor(this.rng() * options.length)]!;
  }

  /**
   * Drop one non-recipe-input item and seek a GATHERABLE raw item.
   * Max one swap per in-game hour.
   */
  private trySwapForRecipe(man: Man, world: World): BrainDecision | null {
    if (this.swapCooldownHours > 0) return null;

    const target = this.pickNeededGatherItem(man);
    if (!target || !GATHERABLE_RAW.has(target) || CRAFTED_ITEMS.has(target)) {
      return null;
    }

    const dropIdx = this.pickDropIndex(man, target);
    if (dropIdx < 0) {
      if (!man.hasInventorySpace()) return null;
      this.seekItem = target;
      this.swapCooldownHours = 1;
      const gather = this.tryGather(man, world);
      if (gather) return gather;
      return null;
    }

    const dropped = man.dropAt(dropIdx);
    if (!dropped) return null;

    this.seekItem = target;
    this.swapCooldownHours = 1;
    this.pendingLogs.push(
      `dropped ${man.itemLabel(dropped)} to seek ${man.itemLabel(target)}`,
    );

    const gather = this.tryGather(man, world);
    if (gather) return gather;

    man.action = 'gather';
    this.lastDecision = {
      urgency: 'gather',
      detail: `seeking ${man.itemLabel(target)}`,
    };
    return this.lastDecision;
  }

  /** Gatherable raw items still needed for undiscovered recipes. */
  private pickNeededGatherItem(man: Man): ItemId | null {
    const needed = missingRecipeInputs(man.foundRecipes);
    const candidates: ItemId[] = [];

    for (const id of needed) {
      if (!GATHERABLE_RAW.has(id) || CRAFTED_ITEMS.has(id)) continue;
      const dual = RECIPES.some(
        (r) =>
          !man.foundRecipes.has(r.id) &&
          r.inputs[0] === id &&
          r.inputs[1] === id,
      );
      const have = man.countItem(id);
      if (dual) {
        if (have < 2) candidates.push(id);
      } else if (have < 1) {
        candidates.push(id);
      } else if (have < MAX_STACK && man.wantsToGather(id, needed)) {
        candidates.push(id);
      }
    }

    if (candidates.length === 0) return null;
    return candidates[Math.floor(this.rng() * candidates.length)]!;
  }

  /**
   * Drop junk only — never an input of an undiscovered recipe.
   */
  private pickDropIndex(man: Man, keep: ItemId): number {
    const needed = missingRecipeInputs(man.foundRecipes);
    const items = man.inventory;
    const scored: { i: number; score: number }[] = [];

    for (let i = 0; i < items.length; i++) {
      const id = items[i]!;
      if (id === keep && man.countItem(keep) <= 1) continue;
      // Protected: still needed as a recipe input.
      if (needed.has(id)) continue;
      let score = 1;
      if (CRAFTED_ITEMS.has(id)) score += 4;
      if (man.countItem(id) > 1) score += 2;
      if (id === 'axe') score -= 20;
      scored.push({ i, score });
    }
    if (scored.length === 0) return -1;
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0]!.score;
    const top = scored.filter((s) => s.score === best);
    return top[Math.floor(this.rng() * top.length)]!.i;
  }

  private tryChopTree(man: Man, world: World): BrainDecision | null {
    const needed = missingRecipeInputs(man.foundRecipes);
    const wantLog =
      !man.foundRecipes.has('chop-log') ||
      (needed.has('log') && man.countItem('log') < 1);
    if (!wantLog || man.countItem('log') >= 1) return null;
    if (!man.hasItem('axe') || !man.hasInventorySpace()) return null;

    const tree = world.adjacentKnownOf(man.pos, 'tree');
    if (!tree) {
      const known = world.nearestKnown(man.pos, 'tree');
      if (!known) return null;
      const stand = world.approachTile(man.pos, known);
      if (!stand) return null;
      if (stand.x === man.x && stand.y === man.y) return null;
      const step = world.stepToward(man.pos, stand);
      if (!step) return null;
      if (!this.tryBeginMove(man, step)) return null;
      this.lastDecision = {
        urgency: 'gather',
        detail: `walking to tree (${known.x},${known.y})`,
      };
      return this.lastDecision;
    }

    const wr = findWorldRecipe('axe', 'tree');
    if (!wr || !world.chopTree(tree.x, tree.y)) return null;

    const added = man.addItem(wr.output);
    const first = man.markRecipeFound(wr.id);
    const outLabel = man.itemLabel(wr.output);
    this.pendingLogs.push(`axe + tree = ${outLabel}!`);
    if (added.newDiscovery) {
      this.pendingLogs.push(`Discovered ${outLabel.toUpperCase()}`);
    }
    if (first) this.pendingLogs.push(wr.description);
    this.pendingFloats.push({ text: outLabel, life: 1.8 });
    man.action = 'gather';
    this.lastDecision = { urgency: 'gather', detail: 'chopped log' };
    return this.lastDecision;
  }

  private tryGather(man: Man, world: World): BrainDecision | null {
    const local = this.harvestAdjacent(man, world);
    if (local) return local;

    const targets = this.gatherTargetTypes(man);
    if (targets.length === 0) return null;

    // Berries: only stocked bushes (skip empty-until-regrow).
    let goal: GridPos | null = null;
    if (targets.includes('berry')) {
      goal = this.nearestStockedBush(man, world);
      const nonBerry = targets.filter((t) => t !== 'berry');
      if (!goal && nonBerry.length > 0) {
        goal = world.nearestKnownAny(man.pos, nonBerry);
      }
    } else {
      goal = world.nearestKnownAny(man.pos, targets);
    }
    if (!goal) return null;

    const stand = world.approachTile(man.pos, goal);
    if (!stand) return null;

    if (stand.x === man.x && stand.y === man.y) {
      const again = this.harvestAdjacent(man, world);
      if (again) return again;
      if (
        isBerryTile(world.get(goal.x, goal.y)) &&
        goal.x === man.x &&
        goal.y === man.y &&
        !this.isBushMarkedEmpty(goal.x, goal.y)
      ) {
        return this.pickBerryToInventory(man, world, goal.x, goal.y);
      }
      return null;
    }

    const step = world.stepToward(man.pos, stand);
    if (step && this.tryBeginMove(man, step)) {
      this.lastDecision = {
        urgency: 'gather',
        detail: `gathering toward (${goal.x},${goal.y})`,
      };
      return this.lastDecision;
    }
    return null;
  }

  /**
   * Only items for undiscovered recipes, or never-held types.
   * Max 2 of any single item. Prefer seekItem after a swap.
   */
  private gatherTargetTypes(man: Man): TileType[] {
    const needed = missingRecipeInputs(man.foundRecipes);
    const types: TileType[] = [];

    const prefer = this.seekItem;
    if (prefer === 'stone') types.push('stone');
    else if (prefer === 'stick') types.push('tree');
    else if (prefer === 'berry') types.push('berry');

    if (man.wantsToGather('stone', needed) && !types.includes('stone')) {
      types.push('stone');
    }
    if (man.wantsToGather('stick', needed) && !types.includes('tree')) {
      types.push('tree');
    }
    if (man.wantsToGather('berry', needed) && !types.includes('berry')) {
      types.push('berry');
    }

    return types;
  }

  private harvestAdjacent(man: Man, world: World): BrainDecision | null {
    const needed = missingRecipeInputs(man.foundRecipes);

    if (man.wantsToGather('stone', needed)) {
      const here = world.get(man.x, man.y);
      if (here === 'stone' && world.known[man.y]![man.x] === 'stone') {
        return this.pickup(man, 'stone', 'chipped stone');
      }
      const stone = world.adjacentKnownOf(man.pos, 'stone');
      if (stone) return this.pickup(man, 'stone', 'chipped stone');
    }

    if (
      man.wantsToGather('stick', needed) ||
      this.seekItem === 'stick'
    ) {
      const tree = world.adjacentKnownOf(man.pos, 'tree');
      if (tree) return this.pickup(man, 'stick', 'picked up stick');
    }

    if (man.wantsToGather('berry', needed)) {
      const here = world.get(man.x, man.y);
      if (
        here === 'berry' &&
        world.known[man.y]![man.x] !== null &&
        world.hasBerries[man.y]![man.x] &&
        !this.isBushMarkedEmpty(man.x, man.y)
      ) {
        return this.pickBerryToInventory(man, world, man.x, man.y);
      }

      for (const d of [
        { x: 1, y: 0 },
        { x: -1, y: 0 },
        { x: 0, y: 1 },
        { x: 0, y: -1 },
      ]) {
        const x = man.x + d.x;
        const y = man.y + d.y;
        if (!world.inBounds(x, y)) continue;
        if (world.known[y]![x] !== 'berry') continue;
        if (world.get(x, y) !== 'berry' || !world.hasBerries[y]![x]) continue;
        if (this.isBushMarkedEmpty(x, y)) continue;
        const step = world.stepToward(man.pos, { x, y });
        if (step && this.tryBeginMove(man, step)) {
          this.lastDecision = {
            urgency: 'gather',
            detail: `walking to berry bush (${x},${y})`,
          };
          return this.lastDecision;
        }
      }
    }

    return null;
  }

  private pickBerryToInventory(
    man: Man,
    world: World,
    x: number,
    y: number,
  ): BrainDecision {
    if (!world.pickBerries(x, y)) {
      this.markBushEmpty(x, y);
      if (this.lastWasBushEmpty) {
        this.lastWasBushEmpty = false;
        return this.exploreNatural(man, world, false, 'exploring');
      }
      this.lastWasBushEmpty = true;
      const gather = this.tryGather(man, world);
      if (gather) return gather;
      return this.exploreNatural(man, world, false, 'exploring');
    }
    this.lastWasBushEmpty = false;
    this.markBushEmpty(x, y);
    return this.pickup(man, 'berry', 'picked berry');
  }

  private pickup(man: Man, item: ItemId, detail: string): BrainDecision {
    const needed = missingRecipeInputs(man.foundRecipes);
    if (!man.wantsToGather(item, needed) && this.seekItem !== item) {
      this.lastDecision = { urgency: 'gather', detail: 'skipping item' };
      return this.lastDecision;
    }
    const added = man.addItem(item);
    if (!added.ok) {
      this.lastDecision = { urgency: 'gather', detail: 'pack full' };
      return this.lastDecision;
    }
    if (this.seekItem === item) this.seekItem = null;
    if (added.newDiscovery) {
      this.pendingLogs.push(`Discovered ${man.itemLabel(item).toUpperCase()}`);
    }
    man.beginGather();
    this.lastDecision = { urgency: 'gather', detail };
    return this.lastDecision;
  }

  /**
   * Natural exploration: correlated heading, short landmark-weighted targets,
   * wobbly A*, and look-around pauses. Search mode uses longer legs + downhill bias.
   */
  private exploreNatural(
    man: Man,
    world: World,
    search: boolean,
    reason: string,
  ): BrainDecision {
    const urgency: Urgency = search ? 'search' : 'explore';

    // Between legs: stand still 1–3 in-game minutes ("looking around").
    if (this.explorePauseLeft > 0) {
      this.explorePauseLeft -= 1;
      man.action = 'idle';
      this.lastDecision = { urgency, detail: 'looking around' };
      return this.lastDecision;
    }

    // Start a new leg when we have no goal / exhausted the previous leg.
    if (!this.exploreGoal || this.exploreLegLeft <= 0) {
      this.beginExploreLeg(man, world, search);
    }

    const goal = this.exploreGoal;
    let step: GridPos | null = null;

    if (goal) {
      if (man.x === goal.x && man.y === goal.y) {
        this.finishExploreLeg();
        man.action = 'idle';
        this.lastDecision = { urgency, detail: 'looking around' };
        return this.lastDecision;
      }
      step = world.stepTowardWobbly(man.pos, goal);
    }

    // No path / no target: take a heading-aligned step (correlated walk).
    if (!step) {
      step = this.stepAlongHeading(man, world, search);
    }

    if (!step) {
      const fog = world.stepIntoFog(man.pos);
      if (fog) step = fog;
    }
    if (!step) {
      step = world.randomStep(man.pos);
    }

    if (!step) {
      this.exploreGoal = null;
      this.exploreLegLeft = 0;
      if (man.energy < RATES.sleepUntil) {
        this.sleeping = true;
        man.startSleep();
        this.lastDecision = { urgency: 'energy', detail: 'stuck — sleeping' };
      } else {
        this.lastDecision = { urgency: 'none', detail: 'stuck' };
      }
      return this.lastDecision;
    }

    this.exploreLastStep = { x: step.x - man.x, y: step.y - man.y };
    // Soft heading update from the step taken (keeps walk correlated).
    this.exploreHeading = Math.atan2(this.exploreLastStep.y, this.exploreLastStep.x);
    this.nudgeHeading();

    if (!this.tryBeginMove(man, step)) {
      this.lastDecision = { urgency, detail: reason };
      return this.lastDecision;
    }
    this.exploreLegLeft -= 1;
    if (
      this.exploreLegLeft <= 0 ||
      (goal && step.x === goal.x && step.y === goal.y)
    ) {
      this.finishExploreLeg();
    }

    this.lastDecision = { urgency, detail: reason };
    return this.lastDecision;
  }

  private beginExploreLeg(man: Man, world: World, search: boolean): void {
    this.turnHeading(search);

    const legMin = search ? SEARCH_LEG_MIN : EXPLORE_LEG_MIN;
    const legMax = search ? SEARCH_LEG_MAX : EXPLORE_LEG_MAX;

    let goal: GridPos | null = null;

    // Day 1: expand rings 8 → 15 → 25 around spawn before long walks.
    if (man.calendarDay <= 1) {
      goal = this.pickDay1RingTarget(man, world, search);
    }

    if (!goal) {
      const minR = search ? SEARCH_RANGE_MIN : EXPLORE_RANGE_MIN;
      const maxR = search ? SEARCH_RANGE_MAX : EXPLORE_RANGE_MAX;
      goal = this.pickExploreTarget(man, world, minR, maxR, search);
      if (!goal) {
        goal = this.pickExploreTarget(man, world, maxR + 1, maxR + 14, search);
      }
      if (!goal) {
        this.steerHeadingTowardFog(man, world);
      }
    }

    this.exploreGoal = goal;
    this.exploreLegLeft =
      legMin + Math.floor(this.rng() * (legMax - legMin + 1));
    if (!goal && !search) {
      this.exploreLegLeft = Math.max(this.exploreLegLeft, 6);
    }
  }

  /** Unexplored tiles in the current Day-1 spawn ring; advance ring when clear. */
  private pickDay1RingTarget(
    man: Man,
    world: World,
    search: boolean,
  ): GridPos | null {
    const spawn = world.spawn;
    while (this.day1Ring < DAY1_RINGS.length) {
      const r = DAY1_RINGS[this.day1Ring]!;
      const prev = this.day1Ring > 0 ? DAY1_RINGS[this.day1Ring - 1]! : 0;
      const candidates: GridPos[] = [];
      for (let y = spawn.y - r; y <= spawn.y + r; y++) {
        for (let x = spawn.x - r; x <= spawn.x + r; x++) {
          if (!world.inBounds(x, y)) continue;
          if (world.known[y]![x] !== null) continue;
          if (!world.isWalkable(x, y)) continue;
          const dSpawn = Math.abs(x - spawn.x) + Math.abs(y - spawn.y);
          if (dSpawn < prev || dSpawn > r) continue;
          const dMan = Math.abs(x - man.x) + Math.abs(y - man.y);
          if (dMan < 1) continue;
          candidates.push({ x, y });
        }
      }
      if (candidates.length === 0) {
        this.day1Ring += 1;
        continue;
      }
      // Prefer closer to man within the ring; water-biased when searching.
      let best = candidates[0]!;
      let bestScore = Infinity;
      for (const c of candidates) {
        let score = Math.abs(c.x - man.x) + Math.abs(c.y - man.y);
        if (search) score += world.heightAt(c.x, c.y) * 4;
        score += world.pathNoise(c.x, c.y);
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    }
    return null;
  }

  /** True if any unexplored walkable tile lies within Manhattan `range`. */
  private hasNearbyFog(man: Man, world: World, range: number): boolean {
    return world.unexploredInRange(man.pos, 1, range).length > 0;
  }

  /** Point correlated walk at the nearest fog so he leaves tree orbits. */
  private steerHeadingTowardFog(man: Man, world: World): void {
    const fog = this.nearestUnexplored(man, world);
    if (!fog) return;
    this.exploreHeading = Math.atan2(fog.y - man.y, fog.x - man.x);
  }

  private nearestUnexplored(man: Man, world: World): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    // Scan a wide ring first (cheap), then fall back to full map if needed.
    for (const r of [20, 40, 80, world.size]) {
      const found = world.unexploredInRange(man.pos, 1, r);
      for (const c of found) {
        const d = Math.abs(c.x - man.x) + Math.abs(c.y - man.y);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      if (best) return best;
    }
    return best;
  }

  private finishExploreLeg(): void {
    this.exploreGoal = null;
    this.exploreLegLeft = 0;
    this.explorePauseLeft =
      LOOK_PAUSE_MIN +
      Math.floor(this.rng() * (LOOK_PAUSE_MAX - LOOK_PAUSE_MIN + 1));
  }

  /** Mostly small turns; occasionally up to ±90°. Stronger when searching. */
  private turnHeading(search: boolean): void {
    const big = this.rng() < (search ? 0.22 : 0.15);
    const mag = big
      ? this.rng() * (Math.PI / 2)
      : this.rng() * (Math.PI / 6);
    const sign = this.rng() < 0.5 ? -1 : 1;
    this.exploreHeading += sign * mag;
  }

  /** Tiny per-step wobble so heading drifts while walking. */
  private nudgeHeading(): void {
    const mag = this.rng() * (Math.PI / 18);
    const sign = this.rng() < 0.5 ? -1 : 1;
    this.exploreHeading += sign * mag;
  }

  private pickExploreTarget(
    man: Man,
    world: World,
    minR: number,
    maxR: number,
    search: boolean,
  ): GridPos | null {
    const candidates = world.unexploredInRange(man.pos, minR, maxR);
    if (candidates.length === 0) return null;

    const hx = Math.cos(this.exploreHeading);
    const hy = Math.sin(this.exploreHeading);
    const back = this.exploreLastStep;
    const bx = back ? -back.x : 0;
    const by = back ? -back.y : 0;

    const weights: number[] = [];
    let sum = 0;
    for (const c of candidates) {
      const dx = c.x - man.x;
      const dy = c.y - man.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;

      // Prefer targets aligned with current heading.
      const align = (nx * hx + ny * hy + 1) * 0.5; // 0..1
      let w = 0.35 + align * 1.2;

      w += world.landmarkInterest(c.x, c.y);

      // Avoid backtracking into the direction we came from.
      if (back && (bx !== 0 || by !== 0)) {
        const backDot = nx * bx + ny * by;
        if (backDot > 0.25) w -= 1.4 * backDot;
      }

      if (search) {
        // Stronger downhill bias — water collects low.
        const hNorm =
          (world.heightAt(c.x, c.y) - world.landHMin) /
          Math.max(1e-6, world.landHMax - world.landHMin);
        w += (1 - hNorm) * 2.5;
      }

      w = Math.max(0.05, w);
      weights.push(w);
      sum += w;
    }

    let pick = this.rng() * sum;
    for (let i = 0; i < candidates.length; i++) {
      pick -= weights[i]!;
      if (pick <= 0) return candidates[i]!;
    }
    return candidates[candidates.length - 1]!;
  }

  /** One step most aligned with heading; prefer fog; downhill when searching. */
  private stepAlongHeading(
    man: Man,
    world: World,
    search: boolean,
  ): GridPos | null {
    const options = world.walkableNeighbours(man.pos);
    if (options.length === 0) return null;

    const hx = Math.cos(this.exploreHeading);
    const hy = Math.sin(this.exploreHeading);
    let best: GridPos | null = null;
    let bestScore = -Infinity;

    for (const o of options) {
      const dx = o.x - man.x;
      const dy = o.y - man.y;
      let score = dx * hx + dy * hy;
      if (this.exploreLastStep) {
        const back =
          dx * -this.exploreLastStep.x + dy * -this.exploreLastStep.y;
        if (back > 0) score -= 0.85 * back;
      }
      // Strongly prefer stepping into fog so he keeps discovering.
      if (world.known[o.y]![o.x] === null) score += 2.5;
      if (search) {
        score -= world.heightAt(o.x, o.y) * 0.35;
      }
      // Tiny seeded jitter so ties aren't always the same neighbour.
      score += world.pathNoise(o.x, o.y) * 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = o;
      }
    }
    return best;
  }
}
