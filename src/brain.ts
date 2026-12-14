import { createRng } from './worldgen';
import { Man, MAX_STACK, RATES } from './man';
import {
  findRecipe,
  findWorldRecipe,
  missingRecipeInputs,
  pairKey,
  RECIPES,
  type ItemId,
} from './recipes';
import { isBerryTile, type TileType, type World } from './world';

/** Only these can be sought via inventory swap. */
const GATHERABLE_RAW = new Set<ItemId>(['stick', 'stone', 'berry']);
/** Never seek these via swap. */
const CRAFTED_ITEMS = new Set<ItemId>([
  'sharp stone',
  'axe',
  'bundle',
  'crushed berry',
  'log',
]);
/** Energy below this (absolute %) → tired → sleep in place. */
const TIRED_ENERGY = 25;
/** Don't sleep while thirst satisfaction is below this. */
const SLEEP_MIN_THIRST_SAT = 20;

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
  private craftAccHours = 0;
  private craftDay = 1;
  private combineAttemptsToday = 0;
  /** Hours until another inventory swap is allowed (max 1 / game hour). */
  private swapCooldownHours = 0;
  /** After a swap, prefer gathering this item. */
  private seekItem: ItemId | null = null;
  private readonly rng: () => number;
  pendingLogs: string[] = [];
  pendingFloats: FloatingText[] = [];
  lastDecision: BrainDecision = { urgency: 'none', detail: 'idle' };

  constructor(seed: number) {
    this.rng = createRng(seed ^ 0xc0ffee11);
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

  decide(man: Man, world: World): BrainDecision {
    if (!man.alive) {
      this.lastDecision = { urgency: 'none', detail: 'dead' };
      return this.lastDecision;
    }

    const thirstCrit = man.satCritical(man.thirstSat);
    const hungerCrit = man.satCritical(man.hungerSat);
    const energyCrit = man.satCritical(man.energySat);

    // Critical thirst/hunger interrupt sleep.
    if (this.sleeping && !thirstCrit && !hungerCrit) {
      if (man.isRested()) {
        this.sleeping = false;
      } else {
        man.startSleep();
        this.lastDecision = { urgency: 'energy', detail: 'sleeping' };
        return this.lastDecision;
      }
    } else if (this.sleeping) {
      this.sleeping = false;
    }

    // ——— a/b) Any need < 30%: SURVIVE or SEARCH ———
    if (thirstCrit) {
      return this.surviveDrink(man, world);
    }
    if (hungerCrit) {
      return this.surviveFood(man, world);
    }

    // Tired: energy < 25% → sleep in place (unless desperately thirsty).
    if (man.energy < TIRED_ENERGY && man.thirstSat >= SLEEP_MIN_THIRST_SAT) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'tired — sleeping' };
      return this.lastDecision;
    }

    if (energyCrit && man.thirstSat >= SLEEP_MIN_THIRST_SAT) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'collapsing to rest' };
      return this.lastDecision;
    }

    // ——— c) Needs 30–60%: proactively visit known sources ———
    if (man.satProactive(man.thirstSat) && this.hasKnownWater(man, world)) {
      return this.seekDrink(man, world, 'proactive drink');
    }
    if (man.satProactive(man.hungerSat) && this.hasKnownFood(man, world)) {
      return this.seekFood(man, world, 'proactive eat');
    }
    if (man.satProactive(man.energySat) && man.thirstSat >= SLEEP_MIN_THIRST_SAT) {
      this.sleeping = true;
      man.startSleep();
      this.lastDecision = { urgency: 'energy', detail: 'resting while able' };
      return this.lastDecision;
    }

    // ——— d) All needs > 60%: IDLE gather / combine / explore ———
    if (man.isIdleBand) {
      // Prefer untried slot pairs first (includes stone+stone via two slots).
      const craft = this.tryCuriosity(man, /* untriedOnly */ true);
      if (craft) return craft;

      // Stay put so craftAccHours can build — don't wander mid-curiosity.
      if (this.hasUntriedPair(man)) {
        return this.ponderCombinations(man);
      }

      // No untried pairs left with current inventory → swap toward a recipe input.
      const swap = this.trySwapForRecipe(man, world);
      if (swap) return swap;

      // INT < 3 may retry failed pairs after swap isn't possible.
      if (!man.remembersFailures()) {
        const retry = this.tryCuriosity(man, /* untriedOnly */ false);
        if (retry) return retry;
        if (this.hasComboPair(man, false)) {
          return this.ponderCombinations(man);
        }
      }

      const chop = this.tryChopTree(man, world);
      if (chop) return chop;

      const gather = this.tryGather(man, world);
      if (gather) return gather;

      return this.exploreFrontier(man, world, false, 'exploring frontier');
    }

    this.craftAccHours = 0;
    return this.exploreFrontier(man, world, false, 'exploring');
  }

  takePendingLogs(): string[] {
    const logs = this.pendingLogs;
    this.pendingLogs = [];
    return logs;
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
    if (man.hasItem('berry') || man.hasItem('crushed berry')) return true;
    return world.knowsEdibleFood(this.avoidedFood);
  }

  private surviveDrink(man: Man, world: World): BrainDecision {
    if (this.hasKnownWater(man, world)) {
      return this.seekDrink(man, world, 'survive drink');
    }
    if (!this.loggedSearchThirst) {
      this.loggedSearchThirst = true;
      this.pendingLogs.push('thirsty. No water known. Searching...');
    }
    return this.exploreFrontier(man, world, true, 'searching for water');
  }

  private surviveFood(man: Man, world: World): BrainDecision {
    if (this.hasKnownFood(man, world)) {
      return this.seekFood(man, world, 'survive eat');
    }
    if (!this.loggedSearchHunger) {
      this.loggedSearchHunger = true;
      this.pendingLogs.push('hungry. No food known. Searching...');
    }
    return this.exploreFrontier(man, world, true, 'searching for food');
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
      return this.exploreFrontier(man, world, true, 'seeking water');
    }

    if (stand.x === man.x && stand.y === man.y) {
      const again = world.adjacentKnownWater(man.pos, allow);
      if (again) return this.drinkTile(man, again);
      return this.exploreFrontier(man, world, true, 'blocked from water');
    }

    const step = world.stepToward(man.pos, stand);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: 'thirst',
        detail: `${mode} → (${stand.x},${stand.y})`,
      };
      return this.lastDecision;
    }

    return this.exploreFrontier(man, world, true, 'blocked from water');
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
    if (man.hasItem('berry') || man.hasItem('crushed berry')) {
      return this.eatCarried(man);
    }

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
      return this.exploreFrontier(man, world, true, 'seeking food');
    }

    if (bush.x === man.x && bush.y === man.y) {
      return this.eatAt(man, world, bush.x, bush.y);
    }

    const step = world.stepToward(man.pos, bush);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: 'hunger',
        detail: `${mode} → bush (${bush.x},${bush.y})`,
      };
      return this.lastDecision;
    }

    return this.exploreFrontier(man, world, true, 'blocked from food');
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
      man.beginMove(step);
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

    const goal = world.nearestKnownAny(man.pos, targets);
    if (!goal) return null;

    const stand = world.approachTile(man.pos, goal);
    if (!stand) return null;

    if (stand.x === man.x && stand.y === man.y) {
      const again = this.harvestAdjacent(man, world);
      if (again) return again;
      if (
        isBerryTile(world.get(goal.x, goal.y)) &&
        goal.x === man.x &&
        goal.y === man.y
      ) {
        return this.pickBerryToInventory(man, world, goal.x, goal.y);
      }
      return null;
    }

    const step = world.stepToward(man.pos, stand);
    if (step) {
      man.beginMove(step);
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
    if (prefer === 'stone' && man.wantsToGather('stone', needed)) {
      types.push('stone');
    } else if (prefer === 'stick' && man.wantsToGather('stick', needed)) {
      types.push('tree');
    } else if (prefer === 'berry' && man.wantsToGather('berry', needed)) {
      types.push('berry');
    }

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

    if (man.wantsToGather('stick', needed)) {
      const tree = world.adjacentKnownOf(man.pos, 'tree');
      if (tree) return this.pickup(man, 'stick', 'picked up stick');
    }

    if (man.wantsToGather('berry', needed)) {
      const here = world.get(man.x, man.y);
      if (
        here === 'berry' &&
        world.known[man.y]![man.x] !== null &&
        world.hasBerries[man.y]![man.x]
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
        const step = world.stepToward(man.pos, { x, y });
        if (step) {
          man.beginMove(step);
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
      this.lastDecision = { urgency: 'gather', detail: 'bush empty' };
      return this.lastDecision;
    }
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
    man.action = 'gather';
    this.lastDecision = { urgency: 'gather', detail };
    return this.lastDecision;
  }

  /**
   * Walk toward unexplored frontier; prefer downhill when searching for water.
   */
  private exploreFrontier(
    man: Man,
    world: World,
    preferDownhill: boolean,
    reason: string,
  ): BrainDecision {
    const step = world.stepTowardFrontier(man.pos, preferDownhill);
    if (step) {
      man.beginMove(step);
      this.lastDecision = {
        urgency: preferDownhill ? 'search' : 'explore',
        detail: reason,
      };
      return this.lastDecision;
    }

    const fog = world.stepIntoFog(man.pos);
    if (fog) {
      man.beginMove(fog);
      this.lastDecision = {
        urgency: preferDownhill ? 'search' : 'explore',
        detail: reason,
      };
      return this.lastDecision;
    }

    const wander = world.randomStep(man.pos);
    if (wander) {
      man.beginMove(wander);
      this.lastDecision = {
        urgency: preferDownhill ? 'search' : 'explore',
        detail: reason,
      };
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
