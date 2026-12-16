const FINDING_IDS = new Set([
  'grass', 'tree', 'sand', 'sea', 'stone', 'stick', 'berry', 'bad_berry',
  'water', 'lightning', 'food', 'poison', 'drink', 'sharp_stone', 'fire', 'torch',
  'cooked_berry', 'warmth', 'darkness', 'thirst', 'danger', 'time', 'world_gives_takes',
]);

const ALIASES = new Map([
  ['berry_bush', 'berry'],
  ['poisonberry', 'bad_berry'],
  ['poison_berry', 'bad_berry'],
  ['red_berry', 'bad_berry'],
  ['red_berry_bush', 'bad_berry'],
  ['freshwater', 'water'],
  ['fresh_water', 'water'],
  ['burningtree', 'fire'],
  ['burning_tree', 'fire'],
  ['campfire', 'fire'],
  ['lightning_struck_a_tree', 'lightning'],
  ['world_gives_and_takes', 'world_gives_takes'],
]);

export const FINDING_PLACEHOLDER = '/ui/findings/placeholder.png';

export function getFindingIcon(id: string): string {
  const key = id.trim().toLowerCase()
    .replace(/^discovered\s+/, '')
    .replace(/[.!?].*$/, '')
    .replace(/^the\s+/, '')
    .replace(/&/g, ' and ')
    .replace(/[\s-]+/g, '_');
  const icon = ALIASES.get(key) ?? key;
  return FINDING_IDS.has(icon) ? `/ui/findings/${icon}.png` : FINDING_PLACEHOLDER;
}

export function createFindingIcon(id: string, size: number): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'finding-icon';
  img.src = getFindingIcon(id);
  img.alt = '';
  img.width = size;
  img.height = size;
  img.draggable = false;
  return img;
}
