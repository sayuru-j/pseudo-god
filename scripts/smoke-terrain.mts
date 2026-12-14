import { generateIsland } from '../src/worldgen.ts';

function components(
  tiles: string[][],
  size: number,
  type: string,
): number {
  const seen = new Set<number>();
  const key = (x: number, y: number) => y * size + x;
  let n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== type || seen.has(key(x, y))) continue;
      n += 1;
      const q = [{ x, y }];
      seen.add(key(x, y));
      while (q.length) {
        const c = q.pop()!;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nx = c.x + dx;
          const ny = c.y + dy;
          if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
          if (tiles[ny]![nx] !== type) continue;
          const k = key(nx, ny);
          if (seen.has(k)) continue;
          seen.add(k);
          q.push({ x: nx, y: ny });
        }
      }
    }
  }
  return n;
}

const a = generateIsland(69);
const b = generateIsland(69);
const same =
  a.spawn.x === b.spawn.x &&
  a.spawn.y === b.spawn.y &&
  a.tiles.every((row, y) => row.every((t, x) => t === b.tiles[y]![x]));

const size = a.size;
let trees = 0;
let stones = 0;
let sand = 0;
let berries = 0;
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const t = a.tiles[y]![x]!;
    if (t === 'tree') trees += 1;
    if (t === 'stone') stones += 1;
    if (t === 'sand') sand += 1;
    if (t === 'berry' || t === 'poisonBerry') berries += 1;
  }
}

const treeC = components(a.tiles as string[][], size, 'tree');
const stoneC = components(a.tiles as string[][], size, 'stone');

// Freshwater distance from spawn
let fresh = Infinity;
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    if (a.tiles[y]![x] !== 'freshwater') continue;
    const d = Math.abs(x - a.spawn.x) + Math.abs(y - a.spawn.y);
    if (d < fresh) fresh = d;
  }
}

let stoneDist = Infinity;
let treeDist = Infinity;
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const t = a.tiles[y]![x]!;
    const d = Math.abs(x - a.spawn.x) + Math.abs(y - a.spawn.y);
    if (t === 'stone' && d < stoneDist) stoneDist = d;
    if (t === 'tree' && d < treeDist) treeDist = d;
  }
}

console.log({
  same,
  spawn: a.spawn,
  freshDist: fresh,
  stoneDist,
  treeDist,
  sand,
  trees,
  treeClusters: treeC,
  stones,
  stoneClusters: stoneC,
  berries,
});

if (!same) {
  console.error('FAIL: non-deterministic');
  process.exit(1);
}
if (!Number.isFinite(fresh) || fresh > 15) {
  console.error('FAIL: freshwater too far', fresh);
  process.exit(1);
}
console.log('PASS');
