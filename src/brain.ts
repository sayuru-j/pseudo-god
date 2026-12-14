import { createRng } from './worldgen';
import { Man, RATES } from './man';
import {
  findRecipe,
  findWorldRecipe,
  missingRecipeInputs,
  pairKey,
  type ItemId,
} from './recipes';
import { isBerryTile, type TileType, type World } from './world';

export type Urgency =
  | 'thirst'
  | 'hunger'
  | 'energy'
  | 'craft'
  | 'gather'
  | 'explore'
  | 'none';

const THIRST_SEEK = 50;
const HUNGER_SEEK = 45;
const ENERGY_URGENT = 25;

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
 * Rule-based brain: each tick pick the most urgent need and act.
 * Crafting RNG is seeded from the world seed (never Math.random).
 */
export class Brain {
  private sleeping = false;
  private readonly avoidedFood = new Set<TileType>();
  private firstAteBerry = false;
  private loggedSickRed = false;
  private loggedSalty = false;
  private craftAccHours = 0;
  private readonly rng: () => number;
  pendingLogs: string[] = [];
  pendingFloats: FloatingText[] = [];
  lastDecision: BrainDecision = { urgency: 'none', detail: 'idle' };

  constructor(seed: number) {
    this.rng = createRng(seed ^ 0xc0ffee11);
  }

  /**
   * Accrue craft attempts while comfortable and standing still.
   * Call every sim tick (even while walking — walking does not accrue).
   */
  noteIdleTime(man: Man, hoursDelta: number): void {
    if (!man.alive || hoursDelta <= 0) return;
    if (!man.isComfortable || man.moving || man.action === 'sleep') {
      if (!man.isComfortable) this.craftAccHours = 0;
      return;
    }
    this.craftAccHours += hoursDelta;
  }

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
      if (man.hasItem('berry') || man.hasItem('crushed berry')) {
        return this.eatCarried(man);
      }
      const bush = world.nearestEdibleBush(man.pos, this.avoidedFood);
      if (bush) return this.seekFood(man, world);
    }

    // Curiosity / crafting when comfortable.
    if (man.isComfortable) {
      const craft = this.tryCuriosity(man);
      if (craft) return craft;

      const chop = this.tryChopTree(man, world);
      if (chop) return chop;

      if (man.hasInventorySpace()) {
        const gather = this.tryGather(man, world);
        if (gather) return gather;
      }
    } else {
      this.craftAccHours = 0;
    }

    return this.explore(man, world);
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

  private seekDrink(man: Man, world: World): BrainDecision {
    const allow = this.drinkAllow(man);

    const beside = world.adjacentKnownWater(man.pos, allow);
    if (beside) {
      return this.drinkTile(man, beside);
    }

    const stand = world.nearestWaterApproach(man.pos, allow);
    if (!stand) {
      if (man.knowsSeaIsSalty) {
        return this.explore(man, world, 'seeking freshwater');
      }
      return this.explore(man, world, 'seeking water (unknown)');
    }

    if (stand.x === man.x && stand.y === man.y) {
      const again = world.adjacentKnownWater(man.pos, allow);
      if (again) return this.drinkTile(man, again);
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

  private seekFood(man: Man, world: World): BrainDecision {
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

  /**
   * Idle curiosity: attempt inventory combos paced by INT.
   */
  private tryCuriosity(man: Man): BrainDecision | null {
    if (man.inventory.length < 2) return null;

    const interval = 1 / man.comboAttemptsPerHour();
    let acted: BrainDecision | null = null;

    while (this.craftAccHours >= interval) {
      this.craftAccHours -= interval;
      acted = this.attemptCombine(man);
      if (acted) break;
      // No valid pair left this hour — stop draining budget.
      if (!this.hasTryablePair(man)) {
        this.craftAccHours = 0;
        break;
      }
    }

    return acted;
  }

  private hasTryablePair(man: Man): boolean {
    const items = man.inventory;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const key = pairKey(a, b);
        if (man.remembersFailures() && man.failedCombos.has(key)) continue;
        return true;
      }
    }
    return false;
  }

  private attemptCombine(man: Man): BrainDecision | null {
    const pair = this.pickComboPair(man);
    if (!pair) return null;

    const [a, b, ia, ib] = pair;
    const recipe = findRecipe(a, b);
    const labelA = man.itemLabel(a);
    const labelB = man.itemLabel(b);

    if (!recipe) {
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

    // Consume by index (handles duplicates safely).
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

  /** Seeded pick of two inventory indices to try. */
  private pickComboPair(
    man: Man,
  ): [ItemId, ItemId, number, number] | null {
    const items = man.inventory;
    const options: [ItemId, ItemId, number, number][] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        const key = pairKey(a, b);
        if (man.remembersFailures() && man.failedCombos.has(key)) continue;
        options.push([a, b, i, j]);
      }
    }
    if (options.length === 0) return null;
    return options[Math.floor(this.rng() * options.length)]!;
  }

  private tryChopTree(man: Man, world: World): BrainDecision | null {
    if (!man.hasItem('axe') || !man.hasInventorySpace()) return null;
    const tree = world.adjacentKnownOf(man.pos, 'tree');
    if (!tree) {
      // Seek a tree if we know the chop recipe path (have axe).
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
    this.lastDecision = { urgency: 'gather', detail: `chopped log` };
    return this.lastDecision;
  }

  private tryGather(man: Man, world: World): BrainDecision | null {
    // Immediate adjacent harvest.
    const local = this.harvestAdjacent(man, world);
    if (local) return local;

    const targets = this.gatherTargetTypes(man);
    if (targets.length === 0) return null;

    const goal = world.nearestKnownAny(man.pos, targets);
    if (!goal) return this.explore(man, world, 'seeking materials');

    const stand = world.approachTile(man.pos, goal);
    if (!stand) return null;

    if (stand.x === man.x && stand.y === man.y) {
      const again = this.harvestAdjacent(man, world);
      if (again) return again;
      // Standing on a berry bush — pick into inventory.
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

  private gatherTargetTypes(man: Man): TileType[] {
    const wanted = man.plansGathering()
      ? missingRecipeInputs(man.foundRecipes)
      : null;

    const types: TileType[] = [];
    const wantStick = !wanted || wanted.has('stick');
    const wantStone = !wanted || wanted.has('stone');
    const wantBerry = !wanted || wanted.has('berry');

    // Prefer scarce planned inputs first.
    if (wantStone && man.countItem('stone') < 2) types.push('stone');
    if (wantStick && man.countItem('stick') < 2) types.push('tree');
    if (wantBerry && man.countItem('berry') < 1) {
      types.push('berry');
      // Don't gather poison for crafting berry recipes.
    }

    if (types.length === 0) {
      // Fallback: grab anything useful if inventory has room.
      if (man.countItem('stone') < 2) types.push('stone');
      if (man.countItem('stick') < 2) types.push('tree');
      if (man.countItem('berry') < 1) types.push('berry');
    }
    return types;
  }

  private harvestAdjacent(man: Man, world: World): BrainDecision | null {
    if (!man.hasInventorySpace()) return null;

    const stone = world.adjacentKnownOf(man.pos, 'stone');
    if (stone) {
      return this.pickup(man, 'stone', 'chipped stone');
    }

    const tree = world.adjacentKnownOf(man.pos, 'tree');
    if (tree) {
      return this.pickup(man, 'stick', 'picked up stick');
    }

    // Berry bush underfoot or adjacent.
    const here = world.get(man.x, man.y);
    if (
      isBerryTile(here) &&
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
      // Walk onto bush to pick (bushes are walkable).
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
    const added = man.addItem(item);
    if (!added.ok) {
      this.lastDecision = { urgency: 'gather', detail: 'pack full' };
      return this.lastDecision;
    }
    if (added.newDiscovery) {
      this.pendingLogs.push(`Discovered ${man.itemLabel(item).toUpperCase()}`);
    }
    man.action = 'gather';
    this.lastDecision = { urgency: 'gather', detail };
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
