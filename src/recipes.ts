/** Inventory / craft item ids. */
export type ItemId =
  | 'stick'
  | 'stone'
  | 'berry'
  | 'sharp stone'
  | 'axe'
  | 'bundle'
  | 'crushed berry'
  | 'log';

export interface Recipe {
  /** Stable id for tracking found recipes. */
  id: string;
  /** Two inventory inputs (order irrelevant). */
  inputs: [ItemId, ItemId];
  output: ItemId;
  name: string;
  /** Short line for the discovery log. */
  description: string;
}

/** World-target craft: inventory item + adjacent tile → output. */
export interface WorldRecipe {
  id: string;
  tool: ItemId;
  tile: 'tree';
  output: ItemId;
  /** If false, tool stays in inventory after use. */
  consumeTool: boolean;
  name: string;
  description: string;
}

export const ITEM_LABELS: Record<ItemId, string> = {
  stick: 'stick',
  stone: 'stone',
  berry: 'berry',
  'sharp stone': 'sharp stone',
  axe: 'axe',
  bundle: 'bundle',
  'crushed berry': 'crushed berry',
  log: 'log',
};

/** Data-driven inventory recipes. Input order does not matter. */
export const RECIPES: readonly Recipe[] = [
  {
    id: 'sharp-stone',
    inputs: ['stone', 'stone'],
    output: 'sharp stone',
    name: 'sharp stone',
    description: 'chipped two stones into a sharp edge',
  },
  {
    id: 'axe',
    inputs: ['sharp stone', 'stick'],
    output: 'axe',
    name: 'axe',
    description: 'bound a sharp stone to a stick',
  },
  {
    id: 'bundle',
    inputs: ['stick', 'stick'],
    output: 'bundle',
    name: 'bundle',
    description: 'tied sticks into a bundle',
  },
  {
    id: 'crushed-berry',
    inputs: ['berry', 'stone'],
    output: 'crushed berry',
    name: 'crushed berry',
    description: 'mashed a berry with a stone',
  },
];

/** Chop tree with axe → log (axe kept as a tool). */
export const WORLD_RECIPES: readonly WorldRecipe[] = [
  {
    id: 'chop-log',
    tool: 'axe',
    tile: 'tree',
    output: 'log',
    consumeTool: false,
    name: 'log',
    description: 'chopped a tree into a log',
  },
];

export const TOTAL_RECIPES = RECIPES.length + WORLD_RECIPES.length;

/** Canonical unordered pair key for memory / lookup. */
export function pairKey(a: ItemId, b: ItemId): string {
  return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

/** Find an inventory recipe for two items, or null if unknown. */
export function findRecipe(a: ItemId, b: ItemId): Recipe | null {
  const key = pairKey(a, b);
  for (const r of RECIPES) {
    if (pairKey(r.inputs[0], r.inputs[1]) === key) return r;
  }
  return null;
}

export function findWorldRecipe(tool: ItemId, tile: string): WorldRecipe | null {
  for (const r of WORLD_RECIPES) {
    if (r.tool === tool && r.tile === tile) return r;
  }
  return null;
}

/** Items that appear as inputs in recipes not yet found. */
export function missingRecipeInputs(
  foundRecipeIds: ReadonlySet<string>,
): Set<ItemId> {
  const wanted = new Set<ItemId>();
  for (const r of RECIPES) {
    if (foundRecipeIds.has(r.id)) continue;
    wanted.add(r.inputs[0]);
    wanted.add(r.inputs[1]);
  }
  for (const r of WORLD_RECIPES) {
    if (foundRecipeIds.has(r.id)) continue;
    wanted.add(r.tool);
  }
  return wanted;
}
