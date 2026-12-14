import { createNoise2D } from 'simplex-noise';
import type { GridPos } from './iso';
import type { TileType } from './world';

/** Full map including ocean. */
export const MAP_SIZE = 40;
/** Target land diameter in tiles (~25–30). */
export const ISLAND_DIAMETER = 30;
export const SPAWN_CLEARANCE = 6;

export interface GeneratedIsland {
  seed: number;
  size: number;
  tiles: TileType[][];
  height: number[][];
  spawn: GridPos;
}

/** Mulberry32 — deterministic PRNG from a 32-bit seed. */
export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reroll helper for "New World". */
export function randomSeed(rng: () => number = Math.random): number {
  return (rng() * 0xffffffff) >>> 0;
}

/**
 * Procedural single-island generation from a world seed.
 * Same seed always yields the same island.
 */
export function generateIsland(seed: number): GeneratedIsland {
  const size = MAP_SIZE;
  const rng = createRng(seed);
  const heightNoise = createNoise2D(rng);
  const treeNoise = createNoise2D(rng);
  const stoneNoise = createNoise2D(rng);
  const berryNoise = createNoise2D(rng);
  const poisonNoise = createNoise2D(rng);

  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  // Radial scale so land is roughly ISLAND_DIAMETER across.
  const radius = ISLAND_DIAMETER / 2;

  const height: number[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => 0),
  );

  // height = noise − radial falloff → edges are water, irregular coastline.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x - cx) / radius;
      const ny = (y - cy) / radius;
      const radial = Math.sqrt(nx * nx + ny * ny);
      const n =
        heightNoise(x * 0.08, y * 0.08) * 0.5 +
        heightNoise(x * 0.025 + 20, y * 0.025 + 20) * 0.4 +
        heightNoise(x * 0.18 + 40, y * 0.18 + 40) * 0.1;
      // Map noise from [-1,1] to roughly [0,1], then subtract falloff.
      const base = (n + 1) * 0.5;
      const falloff = Math.pow(Math.max(0, radial), 1.25);
      height[y]![x] = base - falloff * 0.72;
    }
  }

  const SEA_LEVEL = 0.05;
  const tiles: TileType[][] = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) =>
      height[y]![x]! > SEA_LEVEL ? ('grass' as TileType) : ('water' as TileType),
    ),
  );

  carveRiver(tiles, height, size, SEA_LEVEL, rng);
  placeResources(tiles, height, size, SEA_LEVEL, {
    treeNoise,
    stoneNoise,
    berryNoise,
    poisonNoise,
  });

  const spawn = findSpawn(tiles, size);
  // Clear blockers near spawn so clearance holds.
  clearAroundSpawn(tiles, spawn, size);

  return { seed, size, tiles, height, spawn: findSpawn(tiles, size) };
}

function carveRiver(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  rng: () => number,
): void {
  // Pick a high inland point (prefer near centre-high).
  let start: GridPos | null = null;
  let bestH = -Infinity;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const distCentre = Math.abs(x - cx) + Math.abs(y - cy);
      if (distCentre < 4 || distCentre > 14) continue;
      const score = height[y]![x]! + rng() * 0.05;
      if (score > bestH) {
        bestH = score;
        start = { x, y };
      }
    }
  }
  if (!start) {
    // Fallback: highest grass cell.
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (tiles[y]![x] !== 'grass') continue;
        if (height[y]![x]! > bestH) {
          bestH = height[y]![x]!;
          start = { x, y };
        }
      }
    }
  }
  if (!start) return;

  let x = start.x;
  let y = start.y;
  const visited = new Set<number>();
  const key = (px: number, py: number) => py * size + px;
  const maxSteps = size * 3;

  for (let step = 0; step < maxSteps; step++) {
    tiles[y]![x] = 'water';
    // Slight width for a visible stream.
    if (rng() < 0.35) {
      const side = rng() < 0.5 ? 1 : -1;
      const sx = x + (rng() < 0.5 ? side : 0);
      const sy = y + (rng() < 0.5 ? 0 : side);
      if (inBounds(sx, sy, size) && tiles[sy]![sx] === 'grass') {
        tiles[sy]![sx] = 'water';
      }
    }

    visited.add(key(x, y));

    // Reached coast / ocean neighbour → done.
    let touchesOcean = false;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(nx, ny, size)) {
        touchesOcean = true;
        break;
      }
      if (height[ny]![nx]! <= seaLevel && !visited.has(key(nx, ny))) {
        // Prefer flowing into existing sea.
        if (tiles[ny]![nx] === 'water') touchesOcean = true;
      }
    }
    if (touchesOcean && height[y]![x]! < seaLevel + 0.12) break;

    // Downhill neighbour (lowest height among unvisited 4-neighbours).
    let next: GridPos | null = null;
    let nextH = Infinity;
    const neighbours = [
      { x: x + 1, y },
      { x: x - 1, y },
      { x, y: y + 1 },
      { x, y: y - 1 },
    ];
    // Slight shuffle for natural meander when heights tie.
    for (let i = neighbours.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = neighbours[i]!;
      neighbours[i] = neighbours[j]!;
      neighbours[j] = tmp;
    }
    for (const n of neighbours) {
      if (!inBounds(n.x, n.y, size)) continue;
      if (visited.has(key(n.x, n.y))) continue;
      const h = height[n.y]![n.x]!;
      if (h < nextH) {
        nextH = h;
        next = n;
      }
    }
    if (!next) break;
    // If we can't go downhill, still step to lowest neighbour to reach sea.
    x = next.x;
    y = next.y;
    if (height[y]![x]! <= seaLevel) {
      tiles[y]![x] = 'water';
      break;
    }
  }
}

function placeResources(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  noise: {
    treeNoise: (x: number, y: number) => number;
    stoneNoise: (x: number, y: number) => number;
    berryNoise: (x: number, y: number) => number;
    poisonNoise: (x: number, y: number) => number;
  },
): void {
  // Forests from tree noise clusters.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const t = noise.treeNoise(x * 0.12, y * 0.12);
      const h = height[y]![x]!;
      if (t > 0.35 && h > seaLevel + 0.05) {
        tiles[y]![x] = 'tree';
      }
    }
  }

  // Stone patches — prefer higher ground.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const s = noise.stoneNoise(x * 0.18 + 100, y * 0.18 + 100);
      const h = height[y]![x]!;
      if (s > 0.45 && h > seaLevel + 0.18) {
        tiles[y]![x] = 'stone';
      }
    }
  }

  // Berry bushes near forest edges; some far from water.
  const forestEdge: GridPos[] = [];
  const farGrass: GridPos[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const nearTree = hasNeighbourType(tiles, x, y, size, 'tree');
      const dw = minDistToType(tiles, x, y, size, 'water');
      if (nearTree) forestEdge.push({ x, y });
      if (dw >= 6) farGrass.push({ x, y });
    }
  }

  const placeBush = (p: GridPos, poison: boolean): void => {
    if (tiles[p.y]![p.x] !== 'grass') return;
    tiles[p.y]![p.x] = poison ? 'poisonBerry' : 'berry';
  };

  // Forest-edge bushes via berry noise.
  for (const p of forestEdge) {
    const b = noise.berryNoise(p.x * 0.22 + 50, p.y * 0.22 + 50);
    const poi = noise.poisonNoise(p.x * 0.25 + 70, p.y * 0.25 + 70);
    if (b > 0.42) placeBush(p, poi > 0.55);
  }

  // Ensure some bushes far from water.
  let farPlaced = 0;
  for (const p of farGrass) {
    if (farPlaced >= 5) break;
    if (tiles[p.y]![p.x] !== 'grass') continue;
    const b = noise.berryNoise(p.x * 0.3 + 90, p.y * 0.3 + 90);
    if (b > 0.2) {
      const poi = noise.poisonNoise(p.x * 0.31 + 11, p.y * 0.31 + 11) > 0.6;
      placeBush(p, poi);
      farPlaced += 1;
    }
  }
}

function hasNeighbourType(
  tiles: TileType[][],
  x: number,
  y: number,
  size: number,
  type: TileType,
): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(nx, ny, size)) continue;
      if (tiles[ny]![nx] === type) return true;
    }
  }
  return false;
}

function minDistToType(
  tiles: TileType[][],
  x: number,
  y: number,
  size: number,
  type: TileType,
): number {
  let best = Infinity;
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      if (tiles[ty]![tx] !== type) continue;
      const d = Math.abs(x - tx) + Math.abs(y - ty);
      if (d < best) best = d;
    }
  }
  return best;
}

function clearAroundSpawn(tiles: TileType[][], spawn: GridPos, size: number): void {
  for (let dy = -SPAWN_CLEARANCE; dy <= SPAWN_CLEARANCE; dy++) {
    for (let dx = -SPAWN_CLEARANCE; dx <= SPAWN_CLEARANCE; dx++) {
      if (Math.abs(dx) + Math.abs(dy) > SPAWN_CLEARANCE) continue;
      const x = spawn.x + dx;
      const y = spawn.y + dy;
      if (!inBounds(x, y, size)) continue;
      const t = tiles[y]![x];
      if (t === 'stone' || t === 'tree' || t === 'berry' || t === 'poisonBerry') {
        tiles[y]![x] = 'grass';
      }
    }
  }
  tiles[spawn.y]![spawn.x] = 'grass';
}

function findSpawn(tiles: TileType[][], size: number): GridPos {
  const cx = Math.floor(size / 2);
  const cy = Math.floor(size / 2);
  let best: GridPos | null = null;
  let bestScore = Infinity;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      if (minDistToType(tiles, x, y, size, 'water') < SPAWN_CLEARANCE) continue;
      if (minDistToType(tiles, x, y, size, 'stone') < SPAWN_CLEARANCE) continue;
      const score = Math.abs(x - cx) + Math.abs(y - cy);
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }

  if (best) return best;

  // Fallback: farthest from water among grass.
  let far: GridPos = { x: cx, y: cy };
  let farD = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const d = minDistToType(tiles, x, y, size, 'water');
      if (d > farD) {
        farD = d;
        far = { x, y };
      }
    }
  }
  return far;
}

function inBounds(x: number, y: number, size: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}
