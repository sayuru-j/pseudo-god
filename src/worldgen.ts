import { createNoise2D } from 'simplex-noise';
import type { GridPos } from './iso';
import type { TileType } from './world';

function isWaterTile(t: TileType): boolean {
  return t === 'sea' || t === 'freshwater';
}

/** Full map including ocean. */
export const MAP_SIZE = 120;
/** Target land diameter in tiles. */
export const ISLAND_DIAMETER = 100;
/** Guaranteed ocean ring width (tiles) inside the map. */
export const OCEAN_MARGIN = 8;
/** Baseline map size used when scaling lengths / counts. */
const BASE_MAP_SIZE = 40;
/**
 * Keep spawn a short walk from water/stone (not adjacent).
 * Freshwater on seed 69 should land ~5–10 tiles away (Day-1 findable, not in starting vision).
 */
export const SPAWN_CLEARANCE = 4;
/** Prefer spawn with nearest freshwater in this Manhattan band. */
const FRESH_SPAWN_MIN = 5;
const FRESH_SPAWN_MAX = 10;

export interface GeneratedIsland {
  seed: number;
  size: number;
  tiles: TileType[][];
  height: number[][];
  spawn: GridPos;
}

/** Mulberry32 PRNG with serializable internal state. */
export type Rng = (() => number) & {
  getState(): number;
  setState(state: number): void;
};

/** Mulberry32 — deterministic PRNG from a 32-bit seed. */
export function createRng(seed: number): Rng {
  let s = seed >>> 0;
  const rng = (() => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;
  rng.getState = () => s;
  rng.setState = (state: number) => {
    s = state >>> 0;
  };
  return rng;
}

/** Canonical default world seed. */
export const DEFAULT_SEED = 69;

/**
 * Procedural single-island generation from a world seed.
 * Same seed always yields the same island.
 * All randomness comes from mulberry32 via `createRng` — never Math.random.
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
      const falloff = Math.pow(Math.max(0, radial), 2.0);
      height[y]![x] = base - falloff * 0.45;
    }
  }

  const SEA_LEVEL = 0.05;
  // Push map-edge heights underwater so the island never touches the rim.
  enforceOceanMarginHeight(height, size, SEA_LEVEL);

  // Provisional water (classified into sea vs freshwater next).
  const tiles: TileType[][] = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) =>
      height[y]![x]! > SEA_LEVEL ? ('grass' as TileType) : ('sea' as TileType),
    ),
  );
  // Flood-fill from map edge: connected water = sea; unconnected basin = freshwater.
  classifySeaAndFreshwater(tiles, size);
  // Tiny inland basins read as staircase lagoons — drop <6 tiles or keep as ponds.
  const culledLakes = cullSmallInlandLakes(tiles, size, 6);
  if (culledLakes > 0) {
    console.log(`[worldgen] seed=${seed} culled small lakes=${culledLakes}`);
  }

  const scale = size / BASE_MAP_SIZE;
  const riverInfo = placeRivers(tiles, height, size, SEA_LEVEL, rng, scale);
  console.log(
    `[worldgen] seed=${seed} rivers=${riverInfo.count} river tiles=${riverInfo.length}`,
  );

  const pondNoise = createNoise2D(rng);
  const ponds = placeInlandPonds(tiles, height, size, SEA_LEVEL, rng, pondNoise);
  console.log(`[worldgen] seed=${seed} inland ponds=${ponds}`);

  const beachNoise = createNoise2D(rng);
  const beachTiles = placeBeaches(tiles, size, beachNoise);
  console.log(`[worldgen] seed=${seed} beach tiles=${beachTiles}`);

  placeResources(tiles, height, size, SEA_LEVEL, scale, {
    treeNoise,
    stoneNoise,
    berryNoise,
    poisonNoise,
  });

  let spawn = findSpawn(tiles, size);
  clearAroundSpawn(tiles, spawn, size);
  spawn = findSpawn(tiles, size);
  ensureFreshwaterReachable(tiles, size, spawn, rng);
  // Keep stones on high ground, but guarantee one cluster walkable Day 1.
  ensureStoneNearSpawn(tiles, height, size, spawn);

  const { landCount, islandWidth } = measureLand(tiles, size);
  const fresh = countType(tiles, size, 'freshwater');
  const seaN = countType(tiles, size, 'sea');
  console.log(
    `[worldgen] seed=${seed} land tiles=${landCount} island width=${islandWidth} sea=${seaN} freshwater=${fresh}`,
  );

  return { seed, size, tiles, height, spawn };
}

const BASE_MIN_RIVER_LENGTH = 8;

/**
 * Place 1–2 rivers. Retries use a tile clone so existing freshwater is kept.
 */
function placeRivers(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  rng: () => number,
  scale: number,
): { count: number; length: number } {
  const riverTarget = 1 + Math.floor(rng() * 2); // 1..2
  const minLen = Math.max(
    BASE_MIN_RIVER_LENGTH,
    Math.floor(BASE_MIN_RIVER_LENGTH * scale),
  );
  let totalLen = 0;
  let placed = 0;
  const coastDistance = tileDistances(height, size, (value) => value <= seaLevel);

  for (let r = 0; r < riverTarget; r++) {
    let bestLen = 0;
    let bestTrial: TileType[][] | null = null;
    for (let attempt = 0; attempt < 32; attempt++) {
      const trial = tiles.map((row) => row.slice());
      // Clear only trial's inland freshwater that isn't already on the live map
      // by carving on a copy that starts from current tiles (existing rivers stay).
      const len = carveRiver(trial, height, size, seaLevel, rng, coastDistance, scale);
      if (len > bestLen) {
        bestLen = len;
        bestTrial = trial;
      }
      if (len >= minLen) break;
    }
    if (bestTrial && bestLen > 0) {
      applyFreshwaterDiff(tiles, bestTrial, size);
      totalLen += bestLen;
      placed += 1;
    } else {
      console.warn(
        `[worldgen] river ${r + 1} short after retries (best=${bestLen}, need=${minLen})`,
      );
    }
  }
  return { count: placed, length: totalLen };
}

/** Copy freshwater from trial onto live tiles (never overwrite sea). */
function applyFreshwaterDiff(
  live: TileType[][],
  trial: TileType[][],
  size: number,
): void {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (trial[y]![x] === 'freshwater' && live[y]![x] !== 'sea') {
        live[y]![x] = 'freshwater';
      }
    }
  }
}

function measureLand(
  tiles: TileType[][],
  size: number,
): { landCount: number; islandWidth: number } {
  let landCount = 0;
  let minX = size;
  let maxX = -1;
  let minY = size;
  let maxY = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isWaterTile(tiles[y]![x]!)) continue;
      landCount += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX) return { landCount: 0, islandWidth: 0 };
  const islandWidth = Math.max(maxX - minX + 1, maxY - minY + 1);
  return { landCount, islandWidth };
}

function countType(tiles: TileType[][], size: number, type: TileType): number {
  let n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] === type) n += 1;
    }
  }
  return n;
}

/**
 * Remove freshwater basins smaller than `minTiles` (fill with grass).
 * Larger basins stay as rounded ponds.
 */
function cullSmallInlandLakes(
  tiles: TileType[][],
  size: number,
  minTiles: number,
): number {
  const key = (x: number, y: number) => y * size + x;
  const seen = new Set<number>();
  let culled = 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'freshwater') continue;
      const start = key(x, y);
      if (seen.has(start)) continue;

      const stack: GridPos[] = [{ x, y }];
      const basin: GridPos[] = [];
      seen.add(start);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        basin.push(cur);
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          if (!inBounds(nx, ny, size)) continue;
          if (tiles[ny]![nx] !== 'freshwater') continue;
          const k = key(nx, ny);
          if (seen.has(k)) continue;
          seen.add(k);
          stack.push({ x: nx, y: ny });
        }
      }

      if (basin.length < minTiles) {
        for (const p of basin) tiles[p.y]![p.x] = 'grass';
        culled += 1;
      }
    }
  }
  return culled;
}

/**
 * Flood-fill from map-edge water: connected = sea.
 * Any remaining water tiles become freshwater (landlocked basins).
 */
function classifySeaAndFreshwater(tiles: TileType[][], size: number): void {
  const key = (x: number, y: number) => y * size + x;
  const seen = new Set<number>();
  const queue: GridPos[] = [];

  const tryEnqueue = (x: number, y: number): void => {
    if (!inBounds(x, y, size)) return;
    if (!isWaterTile(tiles[y]![x]!)) return;
    const k = key(x, y);
    if (seen.has(k)) return;
    seen.add(k);
    queue.push({ x, y });
  };

  for (let i = 0; i < size; i++) {
    tryEnqueue(i, 0);
    tryEnqueue(i, size - 1);
    tryEnqueue(0, i);
    tryEnqueue(size - 1, i);
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    tiles[cur.y]![cur.x] = 'sea';
    tryEnqueue(cur.x + 1, cur.y);
    tryEnqueue(cur.x - 1, cur.y);
    tryEnqueue(cur.x, cur.y + 1);
    tryEnqueue(cur.x, cur.y - 1);
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isWaterTile(tiles[y]![x]!) && !seen.has(key(x, y))) {
        tiles[y]![x] = 'freshwater';
      }
    }
  }
}

/** 3–6 small inland ponds (2–4 tiles) in low grassy spots. */
function placeInlandPonds(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  rng: () => number,
  pondNoise: (x: number, y: number) => number,
): number {
  const pondCount = 3 + Math.floor(rng() * 4); // 3..6
  let placed = 0;
  const minWaterDist = Math.max(3, Math.floor(3 * (size / BASE_MAP_SIZE)));

  const candidates: { x: number; y: number; score: number }[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      if (height[y]![x]! <= seaLevel + 0.02) continue;
      // Same per-tile noise frequency as the small map → same density.
      const n = pondNoise(x * 0.15 + 200, y * 0.15 + 200);
      const low = 1 - height[y]![x]!;
      const score = n * 0.6 + low * 0.4;
      if (score > 0.35) candidates.push({ x, y, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  for (const c of candidates) {
    if (placed >= pondCount) break;
    if (tiles[c.y]![c.x] !== 'grass') continue;
    if (minDistToWater(tiles, c.x, c.y, size) < minWaterDist) continue;

    const body = new Set<string>();
    body.add(`${c.x},${c.y}`);
    tiles[c.y]![c.x] = 'freshwater';
    const targetSize = 2 + Math.floor(rng() * 3); // 2..4
    const frontier: GridPos[] = [{ x: c.x, y: c.y }];
    while (body.size < targetSize && frontier.length > 0) {
      const cur = frontier[Math.floor(rng() * frontier.length)]!;
      const neigh = [
        { x: cur.x + 1, y: cur.y },
        { x: cur.x - 1, y: cur.y },
        { x: cur.x, y: cur.y + 1 },
        { x: cur.x, y: cur.y - 1 },
      ];
      let expanded = false;
      for (const n of neigh) {
        if (body.size >= targetSize) break;
        if (!inBounds(n.x, n.y, size)) continue;
        if (tiles[n.y]![n.x] !== 'grass') continue;
        if (height[n.y]![n.x]! <= seaLevel) continue;
        const id = `${n.x},${n.y}`;
        if (body.has(id)) continue;
        body.add(id);
        tiles[n.y]![n.x] = 'freshwater';
        frontier.push(n);
        expanded = true;
      }
      if (!expanded) {
        const idx = frontier.indexOf(cur);
        if (idx >= 0) frontier.splice(idx, 1);
      }
    }
    placed += 1;
  }
  return placed;
}

/** Ensure spawn can walk to a bank next to freshwater; carve a tiny pond if not. */
function ensureFreshwaterReachable(
  tiles: TileType[][],
  size: number,
  spawn: GridPos,
  rng: () => number,
): void {
  if (freshwaterReachable(tiles, size, spawn)) return;

  // Place a 2-tile pond on nearby grass.
  const dirs = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
    { x: 2, y: 0 },
    { x: 0, y: 2 },
    { x: -2, y: 0 },
    { x: 0, y: -2 },
  ];
  for (let i = dirs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = dirs[i]!;
    dirs[i] = dirs[j]!;
    dirs[j] = tmp;
  }
  for (const d of dirs) {
    const x = spawn.x + d.x;
    const y = spawn.y + d.y;
    if (!inBounds(x, y, size) || tiles[y]![x] !== 'grass') continue;
    tiles[y]![x] = 'freshwater';
    const x2 = x + (d.x !== 0 ? Math.sign(d.x) : 0);
    const y2 = y + (d.y !== 0 ? Math.sign(d.y) : 1);
    if (inBounds(x2, y2, size) && tiles[y2]![x2] === 'grass') {
      tiles[y2]![x2] = 'freshwater';
    }
    console.log(`[worldgen] placed emergency freshwater near spawn (${x},${y})`);
    return;
  }
}

function freshwaterReachable(
  tiles: TileType[][],
  size: number,
  spawn: GridPos,
): boolean {
  const key = (x: number, y: number) => y * size + x;
  const seen = new Set<number>([key(spawn.x, spawn.y)]);
  const queue: GridPos[] = [{ x: spawn.x, y: spawn.y }];
  const walkable = (x: number, y: number) => {
    if (!inBounds(x, y, size)) return false;
    const t = tiles[y]![x]!;
    // Match World.isWalkable: water + tree trunks + rocks block; bushes do not.
    return (
      t !== 'sea' &&
      t !== 'freshwater' &&
      t !== 'tree' &&
      t !== 'stone'
    );
  };

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const nx = cur.x + d.x;
      const ny = cur.y + d.y;
      if (!inBounds(nx, ny, size)) continue;
      if (tiles[ny]![nx] === 'freshwater') return true;
      if (!walkable(nx, ny)) continue;
      const k = key(nx, ny);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push({ x: nx, y: ny });
    }
  }
  return false;
}

function minDistToWater(
  tiles: TileType[][],
  x: number,
  y: number,
  size: number,
): number {
  let best = Infinity;
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      if (!isWaterTile(tiles[ty]![tx]!)) continue;
      const d = Math.abs(x - tx) + Math.abs(y - ty);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Force outer OCEAN_MARGIN rings below sea level. */
function enforceOceanMarginHeight(
  height: number[][],
  size: number,
  seaLevel: number,
): void {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      if (edgeDist < OCEAN_MARGIN) {
        height[y]![x] = Math.min(height[y]![x]!, seaLevel - 0.05);
      }
    }
  }
}

/**
 * Carve one freshwater river downhill from an inland high point to the coast.
 * Stops adjacent to sea without converting sea tiles.
 * Returns the number of distinct river tiles painted.
 */
function carveRiver(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  rng: () => number,
  coastDistance: Float64Array,
  scale = size / BASE_MAP_SIZE,
): number {
  const key = (px: number, py: number) => py * size + px;
  const isOceanHeight = (px: number, py: number) => height[py]![px]! <= seaLevel;

  // Highest inland grass point (away from coast). Distances scale with map.
  let start: GridPos | null = null;
  let bestH = -Infinity;
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const minCentre = Math.max(3, Math.floor(3 * scale));
  const maxCentre = Math.max(16, Math.floor(ISLAND_DIAMETER * 0.55));
  const minCoast = Math.max(4, Math.floor(4 * scale));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      if (isOceanHeight(x, y)) continue;
      const distCentre = Math.abs(x - cx) + Math.abs(y - cy);
      if (distCentre < minCentre || distCentre > maxCentre) continue;
      // Prefer higher ground a bit inland.
      const coastDist = coastDistance[key(x, y)]!;
      if (coastDist < minCoast) continue;
      const score = height[y]![x]! + coastDist * 0.01 + rng() * 0.02;
      if (score > bestH) {
        bestH = score;
        start = { x, y };
      }
    }
  }
  if (!start) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (tiles[y]![x] !== 'grass' || isOceanHeight(x, y)) continue;
        if (height[y]![x]! > bestH) {
          bestH = height[y]![x]!;
          start = { x, y };
        }
      }
    }
  }
  if (!start) {
    console.warn('[worldgen] river carve: no inland start found');
    return 0;
  }

  const river = new Set<number>();
  let x = start.x;
  let y = start.y;
  const maxSteps = size * 4;

  for (let step = 0; step < maxSteps; step++) {
    river.add(key(x, y));
    if (tiles[y]![x] !== 'sea') tiles[y]![x] = 'freshwater';

    // Occasional width-2 for visibility (stay on land heights only).
    if (rng() < 0.4) {
      const sides = [
        { x: x + 1, y },
        { x: x - 1, y },
        { x, y: y + 1 },
        { x, y: y - 1 },
      ];
      const s = sides[Math.floor(rng() * sides.length)]!;
      if (
        inBounds(s.x, s.y, size) &&
        !isOceanHeight(s.x, s.y) &&
        tiles[s.y]![s.x] === 'grass'
      ) {
        tiles[s.y]![s.x] = 'freshwater';
        river.add(key(s.x, s.y));
      }
    }

    // Reached coast — stop beside sea, keep river as freshwater.
    let atCoast = false;
    for (const n of [
      { x: x + 1, y },
      { x: x - 1, y },
      { x, y: y + 1 },
      { x, y: y - 1 },
    ]) {
      if (!inBounds(n.x, n.y, size)) continue;
      if (tiles[n.y]![n.x] === 'sea' || isOceanHeight(n.x, n.y)) {
        atCoast = true;
        break;
      }
    }
    if (atCoast) break;

    // Steepest descent among unvisited neighbours.
    const neighbours = [
      { x: x + 1, y },
      { x: x - 1, y },
      { x, y: y + 1 },
      { x, y: y - 1 },
    ];
    for (let i = neighbours.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = neighbours[i]!;
      neighbours[i] = neighbours[j]!;
      neighbours[j] = tmp;
    }

    let next: GridPos | null = null;
    let nextH = Infinity;
    for (const n of neighbours) {
      if (!inBounds(n.x, n.y, size)) continue;
      if (river.has(key(n.x, n.y))) continue;
      const h = height[n.y]![n.x]!;
      if (h < nextH) {
        nextH = h;
        next = n;
      }
    }
    if (!next) break;

    x = next.x;
    y = next.y;
    if (isOceanHeight(x, y) || tiles[y]![x] === 'sea') {
      break;
    }
  }

  return river.size;
}

/**
 * Sand band 1–2 tiles inland from sea. Freshwater banks stay grass.
 */
function placeBeaches(
  tiles: TileType[][],
  size: number,
  beachNoise: (x: number, y: number) => number,
): number {
  const dist = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => Infinity),
  );
  const queue: GridPos[] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'sea') continue;
      dist[y]![x] = 0;
      queue.push({ x, y });
    }
  }

  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++]!;
    const d = dist[cur.y]![cur.x]!;
    if (d >= 2) continue;
    for (const dir of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const nx = cur.x + dir.x;
      const ny = cur.y + dir.y;
      if (!inBounds(nx, ny, size)) continue;
      if (tiles[ny]![nx] !== 'grass') continue;
      if (d + 1 >= dist[ny]![nx]!) continue;
      dist[ny]![nx] = d + 1;
      queue.push({ x: nx, y: ny });
    }
  }

  let placed = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const d = dist[y]![x]!;
      if (!Number.isFinite(d) || d < 1 || d > 2) continue;
      // River / pond banks stay grass.
      if (hasNeighbourType(tiles, x, y, size, 'freshwater')) continue;
      if (d === 1) {
        tiles[y]![x] = 'sand';
        placed += 1;
      } else if (beachNoise(x * 0.35, y * 0.35) > 0.05) {
        // Second ring: partial — keeps beach 1–2 tiles wide.
        tiles[y]![x] = 'sand';
        placed += 1;
      }
    }
  }
  return placed;
}

function placeResources(
  tiles: TileType[][],
  height: number[][],
  size: number,
  seaLevel: number,
  _scale: number,
  noise: {
    treeNoise: (x: number, y: number) => number;
    stoneNoise: (x: number, y: number) => number;
    berryNoise: (x: number, y: number) => number;
    poisonNoise: (x: number, y: number) => number;
  },
): void {
  // Large grove forests: ~2.5× lower frequency, higher threshold → few big blobs.
  const TREE_FREQ = 0.12 / 2.5;
  const TREE_THRESH = 0.55;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const t = noise.treeNoise(x * TREE_FREQ, y * TREE_FREQ);
      const h = height[y]![x]!;
      if (t > TREE_THRESH && h > seaLevel + 0.05) {
        tiles[y]![x] = 'tree';
      }
    }
  }
  // Keep 4–6 largest groves; cull speckles.
  keepLargestComponents(tiles, size, 'tree', 5, 40);

  // Stones only on the highest 15% of land, 5–8 large clusters.
  const landHeights: number[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = tiles[y]![x]!;
      if (t === 'sea' || t === 'freshwater') continue;
      landHeights.push(height[y]![x]!);
    }
  }
  landHeights.sort((a, b) => a - b);
  const p85 =
    landHeights.length === 0
      ? seaLevel + 0.2
      : landHeights[Math.floor(landHeights.length * 0.85)]!;

  // 5–8 stone clusters on high ground via noise peaks + small grow.
  placeStoneClusters(tiles, height, size, p85, noise.stoneNoise);

  // Berries only along grove edges (not scattered inland).
  const forestEdge: GridPos[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      if (hasNeighbourType(tiles, x, y, size, 'tree')) {
        forestEdge.push({ x, y });
      }
    }
  }

  for (const p of forestEdge) {
    if (tiles[p.y]![p.x] !== 'grass') continue;
    const b = noise.berryNoise(p.x * 0.14 + 50, p.y * 0.14 + 50);
    const poi = noise.poisonNoise(p.x * 0.16 + 70, p.y * 0.16 + 70);
    if (b > 0.38) {
      tiles[p.y]![p.x] = poi > 0.55 ? 'poisonBerry' : 'berry';
    }
  }
}

/**
 * Guarantee ≥2 stones in band 2–6 of spawn (enter vision after a short walk).
 * Prefers locally higher grass; keeps high-ground stone style.
 */
function ensureStoneNearSpawn(
  tiles: TileType[][],
  height: number[][],
  size: number,
  spawn: GridPos,
): void {
  if (tiles[spawn.y]![spawn.x] === 'stone') {
    tiles[spawn.y]![spawn.x] = 'grass';
  }

  // Band 1–2: dist-1 is in starting vision so Day-1 gather works.
  const minD = 1;
  const maxD = 2;
  let nearby = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'stone') continue;
      const d = Math.abs(x - spawn.x) + Math.abs(y - spawn.y);
      if (d >= minD && d <= maxD) nearby += 1;
    }
  }
  if (nearby >= 2) return;

  type Cand = { x: number; y: number; h: number };
  const cands: Cand[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const d = Math.abs(x - spawn.x) + Math.abs(y - spawn.y);
      if (d < minD || d > maxD) continue;
      cands.push({ x, y, h: height[y]![x]! });
    }
  }
  cands.sort((a, b) => b.h - a.h);

  let placed = nearby;
  for (const c of cands) {
    if (placed >= 2) break;
    if (tiles[c.y]![c.x] !== 'grass') continue;
    tiles[c.y]![c.x] = 'stone';
    placed += 1;
  }
}

/** Place 5–8 stone clusters on the highest land, spaced by noise score. */
function placeStoneClusters(
  tiles: TileType[][],
  height: number[][],
  size: number,
  hMin: number,
  stoneNoise: (x: number, y: number) => number,
): void {
  const FREQ = 0.04;
  type Cand = { x: number; y: number; score: number };
  const cands: Cand[] = [];

  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      if (height[y]![x]! < hMin) continue;
      const s = stoneNoise(x * FREQ + 100, y * FREQ + 100);
      cands.push({ x, y, score: s + height[y]![x]! * 0.2 });
    }
  }

  cands.sort((a, b) => b.score - a.score);
  const chosen: Cand[] = [];
  const minSep = 14;
  for (const c of cands) {
    if (chosen.length >= 7) break;
    if (
      chosen.some(
        (o) => Math.abs(o.x - c.x) + Math.abs(o.y - c.y) < minSep,
      )
    ) {
      continue;
    }
    chosen.push(c);
  }

  for (const peak of chosen) {
    const radius = 2;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > radius) continue;
        const x = peak.x + dx;
        const y = peak.y + dy;
        if (!inBounds(x, y, size)) continue;
        if (tiles[y]![x] !== 'grass') continue;
        if (height[y]![x]! < hMin - 0.02) continue;
        const s = stoneNoise(x * FREQ + 100, y * FREQ + 100);
        if ((dx === 0 && dy === 0) || s > 0.05) {
          tiles[y]![x] = 'stone';
        }
      }
    }
  }
}

/**
 * Keep the largest components of `type` (by tile count), cull the rest to grass.
 * Among components with size ≥ minSize, keep up to maxKeep (preferring biggest).
 */
function keepLargestComponents(
  tiles: TileType[][],
  size: number,
  type: TileType,
  maxKeep: number,
  minSize: number,
): void {
  const key = (x: number, y: number) => y * size + x;
  const seen = new Set<number>();
  const comps: GridPos[][] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== type || seen.has(key(x, y))) continue;
      const cells: GridPos[] = [];
      const q: GridPos[] = [{ x, y }];
      seen.add(key(x, y));
      while (q.length > 0) {
        const c = q.pop()!;
        cells.push(c);
        for (const d of [
          { x: 1, y: 0 },
          { x: -1, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: -1 },
        ]) {
          const nx = c.x + d.x;
          const ny = c.y + d.y;
          if (!inBounds(nx, ny, size)) continue;
          if (tiles[ny]![nx] !== type) continue;
          const k = key(nx, ny);
          if (seen.has(k)) continue;
          seen.add(k);
          q.push({ x: nx, y: ny });
        }
      }
      comps.push(cells);
    }
  }

  comps.sort((a, b) => b.length - a.length);
  const keep = new Set<number>();
  let kept = 0;
  for (const cells of comps) {
    if (kept >= maxKeep) break;
    if (cells.length < minSize) continue;
    kept += 1;
    for (const c of cells) keep.add(key(c.x, c.y));
  }

  for (const cells of comps) {
    for (const c of cells) {
      if (keep.has(key(c.x, c.y))) continue;
      tiles[c.y]![c.x] = 'grass';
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

/** Manhattan distance to the nearest matching tile, with no movement blockers. */
function tileDistances<T>(
  tiles: T[][],
  size: number,
  matches: (tile: T) => boolean,
): Float64Array {
  const distances = new Float64Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      distances[index] = matches(tiles[y]![x]!) ? 0 : Math.min(
        x > 0 ? distances[index - 1]! + 1 : Infinity,
        y > 0 ? distances[index - size]! + 1 : Infinity,
      );
    }
  }
  for (let y = size - 1; y >= 0; y--) {
    for (let x = size - 1; x >= 0; x--) {
      const index = y * size + x;
      distances[index] = Math.min(
        distances[index]!,
        x + 1 < size ? distances[index + 1]! + 1 : Infinity,
        y + 1 < size ? distances[index + size]! + 1 : Infinity,
      );
    }
  }
  return distances;
}

function findSpawn(tiles: TileType[][], size: number): GridPos {
  const cx = Math.floor(size / 2);
  const cy = Math.floor(size / 2);
  const waterDistance = tileDistances(tiles, size, isWaterTile);
  const stoneDistance = tileDistances(tiles, size, (tile) => tile === 'stone');
  const freshDistance = tileDistances(tiles, size, (tile) => tile === 'freshwater');

  type Cand = { x: number; y: number; fresh: number; center: number };
  const cands: Cand[] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const index = y * size + x;
      if (waterDistance[index]! < SPAWN_CLEARANCE) continue;
      if (stoneDistance[index]! < SPAWN_CLEARANCE) continue;
      const fresh = freshDistance[index]!;
      if (!Number.isFinite(fresh)) continue;
      cands.push({
        x,
        y,
        fresh,
        center: Math.abs(x - cx) + Math.abs(y - cy),
      });
    }
  }

  const inBand = cands.filter(
    (c) => c.fresh >= FRESH_SPAWN_MIN && c.fresh <= FRESH_SPAWN_MAX,
  );
  const pool = inBand.length > 0 ? inBand : cands;
  if (pool.length > 0) {
    pool.sort((a, b) => {
      // Prefer band center (~7.5), then closer to map center.
      const aBand = Math.abs(a.fresh - 7.5);
      const bBand = Math.abs(b.fresh - 7.5);
      if (aBand !== bBand) return aBand - bBand;
      return a.center - b.center;
    });
    return { x: pool[0]!.x, y: pool[0]!.y };
  }

  // Fallback: farthest from water among grass.
  let far: GridPos = { x: cx, y: cy };
  let farD = -1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'grass') continue;
      const d = waterDistance[y * size + x]!;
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
