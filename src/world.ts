import type { GridPos } from './iso';

export type TileType = 'grass' | 'water' | 'stone' | 'tree' | 'berry' | 'poisonBerry';

export const TILE_COLORS: Record<TileType, number> = {
  grass: 0x5a9e4b,
  water: 0x3a7ca5,
  stone: 0x8a8a8a,
  tree: 0x2d6a3e,
  berry: 0x4a8f45,
  poisonBerry: 0x4a8f45,
};

export const TILE_LABELS: Record<TileType, string> = {
  grass: 'grass',
  water: 'water',
  stone: 'stone',
  tree: 'tree',
  berry: 'berry bush',
  poisonBerry: 'red berry bush',
};

/** Full map including ocean. */
export const MAP_SIZE = 30;
/** Approximate land diameter in tiles. */
export const ISLAND_SIZE = 20;
export const VISION_RANGE = 1;
/** Spawn must be at least this far (Manhattan) from water and stone. */
export const SPAWN_CLEARANCE = 6;

export const TARGET_TREES = 15;
export const TARGET_STONES = 8;
export const TARGET_BUSHES = 10;
/** Berries respawn after one in-game day. */
export const BERRY_REGROW_HOURS = 24;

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

export function isBerryTile(type: TileType): boolean {
  return type === 'berry' || type === 'poisonBerry';
}

export class World {
  readonly size = MAP_SIZE;
  readonly tiles: TileType[][];
  /** Known tile types; null = unseen. */
  readonly known: (TileType | null)[][];
  /** Whether a bush currently has fruit (only meaningful for berry tiles). */
  readonly hasBerries: boolean[][];
  /** In-game hour when an empty bush will regrow; -1 if full / not a bush. */
  private readonly regrowAt: number[][];
  readonly seed: number;
  private readonly rng: () => number;
  private gameHours = 0;

  constructor(seed = 42) {
    this.seed = seed;
    this.rng = createRng(seed);
    this.tiles = this.generate();
    this.known = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => null as TileType | null),
    );
    this.hasBerries = Array.from({ length: this.size }, (_, y) =>
      Array.from({ length: this.size }, (_, x) => isBerryTile(this.tiles[y]![x]!)),
    );
    this.regrowAt = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => -1),
    );
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  get(x: number, y: number): TileType {
    return this.tiles[y]![x]!;
  }

  isWalkable(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const t = this.get(x, y);
    return t !== 'water' && t !== 'tree';
  }

  /**
   * Reveal tiles within VISION_RANGE of `pos`.
   * Returns newly discovered (pos, type) pairs.
   */
  revealAround(pos: GridPos): { x: number; y: number; type: TileType }[] {
    const found: { x: number; y: number; type: TileType }[] = [];
    for (let dy = -VISION_RANGE; dy <= VISION_RANGE; dy++) {
      for (let dx = -VISION_RANGE; dx <= VISION_RANGE; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > VISION_RANGE) continue;
        const x = pos.x + dx;
        const y = pos.y + dy;
        if (!this.inBounds(x, y)) continue;
        if (this.known[y]![x] === null) {
          const type = this.get(x, y);
          this.known[y]![x] = type;
          found.push({ x, y, type });
        }
      }
    }
    return found;
  }

  /** Nearest known tile of a given type (Manhattan), or null. */
  nearestKnown(from: GridPos, type: TileType): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.known[y]![x] !== type) continue;
        const d = Math.abs(from.x - x) + Math.abs(from.y - y);
        if (d < bestDist) {
          bestDist = d;
          best = { x, y };
        }
      }
    }
    return best;
  }

  /**
   * Nearest known berry bush that still has fruit, skipping avoided types.
   */
  nearestEdibleBush(from: GridPos, avoid: ReadonlySet<TileType>): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const known = this.known[y]![x];
        if (!known || !isBerryTile(known)) continue;
        if (avoid.has(known)) continue;
        if (!this.hasBerries[y]![x]) continue;
        const d = Math.abs(from.x - x) + Math.abs(from.y - y);
        if (d < bestDist) {
          bestDist = d;
          best = { x, y };
        }
      }
    }
    return best;
  }

  isAdjacentToKnownWater(pos: GridPos): boolean {
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const x = pos.x + d.x;
      const y = pos.y + d.y;
      if (this.inBounds(x, y) && this.known[y]![x] === 'water') return true;
    }
    return false;
  }

  /** Nearest walkable bank tile beside any known water. */
  nearestWaterApproach(from: GridPos): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.known[y]![x] !== 'water') continue;
        for (const d of [
          { x: 1, y: 0 },
          { x: -1, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: -1 },
        ]) {
          const ax = x + d.x;
          const ay = y + d.y;
          if (!this.isWalkable(ax, ay)) continue;
          const dist = Math.abs(from.x - ax) + Math.abs(from.y - ay);
          if (dist < bestDist) {
            bestDist = dist;
            best = { x: ax, y: ay };
          }
        }
      }
    }
    return best;
  }

  /** Next walkable step toward `goal` via BFS. */
  stepToward(from: GridPos, goal: GridPos): GridPos | null {
    if (from.x === goal.x && from.y === goal.y) return null;
    if (!this.isWalkable(goal.x, goal.y)) return null;

    const key = (x: number, y: number) => y * this.size + x;
    const cameFrom = new Map<number, GridPos | null>();
    const queue: GridPos[] = [{ x: from.x, y: from.y }];
    cameFrom.set(key(from.x, from.y), null);

    let found = false;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.x === goal.x && cur.y === goal.y) {
        found = true;
        break;
      }
      for (const n of this.walkableNeighbours(cur)) {
        const k = key(n.x, n.y);
        if (cameFrom.has(k)) continue;
        cameFrom.set(k, cur);
        queue.push(n);
      }
    }

    if (!found) return null;

    let cur: GridPos = { x: goal.x, y: goal.y };
    while (true) {
      const prev = cameFrom.get(key(cur.x, cur.y));
      if (!prev) return null;
      if (prev.x === from.x && prev.y === from.y) return cur;
      cur = prev;
    }
  }

  randomStep(from: GridPos): GridPos | null {
    const options = this.walkableNeighbours(from);
    if (options.length === 0) return null;
    return options[Math.floor(this.rng() * options.length)]!;
  }

  stepIntoFog(from: GridPos): GridPos | null {
    const options = this.walkableNeighbours(from).filter(
      (p) => this.known[p.y]![p.x] === null,
    );
    if (options.length === 0) return null;
    return options[Math.floor(this.rng() * options.length)]!;
  }

  walkableNeighbours(from: GridPos): GridPos[] {
    const options: GridPos[] = [];
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const nx = from.x + d.x;
      const ny = from.y + d.y;
      if (this.isWalkable(nx, ny)) options.push({ x: nx, y: ny });
    }
    return options;
  }

  /** Pick berries at a bush; returns false if empty / not a bush. */
  pickBerries(x: number, y: number): boolean {
    if (!this.inBounds(x, y) || !isBerryTile(this.get(x, y))) return false;
    if (!this.hasBerries[y]![x]) return false;
    this.hasBerries[y]![x] = false;
    this.regrowAt[y]![x] = this.gameHours + BERRY_REGROW_HOURS;
    return true;
  }

  /** Advance bush regrowth; returns true if any visible bush changed. */
  advanceTime(gameHours: number): boolean {
    this.gameHours = gameHours;
    let changed = false;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (!isBerryTile(this.get(x, y))) continue;
        if (this.hasBerries[y]![x]) continue;
        const at = this.regrowAt[y]![x]!;
        if (at >= 0 && gameHours >= at) {
          this.hasBerries[y]![x] = true;
          this.regrowAt[y]![x] = -1;
          if (this.known[y]![x] !== null) changed = true;
        }
      }
    }
    return changed;
  }

  private minDistToType(x: number, y: number, type: TileType, map = this.tiles): number {
    let best = Infinity;
    for (let ty = 0; ty < this.size; ty++) {
      for (let tx = 0; tx < this.size; tx++) {
        if (map[ty]![tx] !== type) continue;
        const d = Math.abs(x - tx) + Math.abs(y - ty);
        if (d < best) best = d;
      }
    }
    return best;
  }

  private generate(): TileType[][] {
    const map: TileType[][] = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => 'water' as TileType),
    );

    const cx = (this.size - 1) / 2;
    const cy = (this.size - 1) / 2;
    const half = ISLAND_SIZE / 2;

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const dx = Math.abs(x - cx);
        const dy = Math.abs(y - cy);
        const box = Math.max(dx, dy);
        const edgeNoise = (this.rng() - 0.5) * 1.4;
        if (box < half - 0.5 + edgeNoise) {
          map[y]![x] = 'grass';
        }
      }
    }

    const riverSide = this.rng() < 0.5 ? 1 : -1;
    const riverBase = Math.floor(cy + riverSide * (half * 0.45));
    for (let x = 0; x < this.size; x++) {
      const wobble = Math.floor((this.rng() - 0.5) * 2);
      const ry = Math.min(this.size - 1, Math.max(0, riverBase + wobble));
      if (map[ry]![x] === 'grass') {
        map[ry]![x] = 'water';
        if (this.rng() < 0.35) {
          const ry2 = ry + riverSide;
          if (this.inBounds(x, ry2) && map[ry2]![x] === 'grass') map[ry2]![x] = 'water';
        }
      }
    }

    this.ensureSpawnClearing(map, riverSide);
    this.placeFeatureCounts(map);
    return map;
  }

  /** ~15 clustered trees, ~8 stones, ~10 berry bushes (some far from water). */
  private placeFeatureCounts(map: TileType[][]): void {
    const grass = (): GridPos[] => {
      const cells: GridPos[] = [];
      for (let y = 0; y < this.size; y++) {
        for (let x = 0; x < this.size; x++) {
          if (map[y]![x] === 'grass') cells.push({ x, y });
        }
      }
      return cells;
    };

    const take = (cells: GridPos[]): GridPos | null => {
      if (cells.length === 0) return null;
      const i = Math.floor(this.rng() * cells.length);
      return cells.splice(i, 1)[0]!;
    };

    // Tree clusters (~15 total).
    let treesLeft = TARGET_TREES;
    const clusterCount = 3 + Math.floor(this.rng() * 2);
    for (let c = 0; c < clusterCount && treesLeft > 0; c++) {
      const cells = grass();
      const center = take(cells);
      if (!center) break;
      map[center.y]![center.x] = 'tree';
      treesLeft -= 1;
      const clusterSize = 3 + Math.floor(this.rng() * 3);
      for (let n = 0; n < clusterSize && treesLeft > 0; n++) {
        const ox = center.x + Math.floor(this.rng() * 5) - 2;
        const oy = center.y + Math.floor(this.rng() * 5) - 2;
        if (!this.inBounds(ox, oy) || map[oy]![ox] !== 'grass') continue;
        map[oy]![ox] = 'tree';
        treesLeft -= 1;
      }
    }
    while (treesLeft > 0) {
      const cells = grass();
      const p = take(cells);
      if (!p) break;
      map[p.y]![p.x] = 'tree';
      treesLeft -= 1;
    }

    // Stones (~8), spaced a bit.
    let stonesLeft = TARGET_STONES;
    while (stonesLeft > 0) {
      const cells = grass().filter((p) => this.minDistToType(p.x, p.y, 'stone', map) >= 2);
      const pool = cells.length ? cells : grass();
      const p = take(pool);
      if (!p) break;
      map[p.y]![p.x] = 'stone';
      stonesLeft -= 1;
    }

    // Berry bushes (~10): ~7 safe, ~3 poison; prefer some far from water.
    const bushSlots: TileType[] = [
      ...Array.from({ length: 7 }, () => 'berry' as TileType),
      ...Array.from({ length: 3 }, () => 'poisonBerry' as TileType),
    ];
    // Shuffle.
    for (let i = bushSlots.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const tmp = bushSlots[i]!;
      bushSlots[i] = bushSlots[j]!;
      bushSlots[j] = tmp;
    }

    let farNeeded = 4;
    for (const kind of bushSlots) {
      let cells = grass();
      if (farNeeded > 0) {
        const far = cells.filter((p) => this.minDistToType(p.x, p.y, 'water', map) >= 6);
        if (far.length) {
          cells = far;
          farNeeded -= 1;
        }
      }
      // Prefer spacing between bushes.
      const spaced = cells.filter(
        (p) =>
          this.minDistToType(p.x, p.y, 'berry', map) >= 3 &&
          this.minDistToType(p.x, p.y, 'poisonBerry', map) >= 3,
      );
      const pool = spaced.length ? spaced : cells;
      const p = take(pool);
      if (!p) break;
      map[p.y]![p.x] = kind;
    }
  }

  private ensureSpawnClearing(map: TileType[][], riverSide: number): void {
    const cx = Math.floor(this.size / 2);
    const cy = Math.floor(this.size / 2);
    const spawnY = cy - riverSide * 5;
    const pads = [
      { x: cx, y: spawnY },
      { x: cx - 3, y: spawnY },
      { x: cx + 3, y: spawnY },
      { x: cx, y: spawnY - riverSide },
      { x: cx - 2, y: spawnY - riverSide * 2 },
      { x: cx + 2, y: spawnY - riverSide * 2 },
    ];

    const distTo = (x: number, y: number, type: TileType): number => {
      let best = Infinity;
      for (let ty = 0; ty < this.size; ty++) {
        for (let tx = 0; tx < this.size; tx++) {
          if (map[ty]![tx] !== type) continue;
          const d = Math.abs(x - tx) + Math.abs(y - ty);
          if (d < best) best = d;
        }
      }
      return best;
    };

    const clearBlocking = (ox: number, oy: number, radius: number): void => {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.abs(dx) + Math.abs(dy) > radius) continue;
          const x = ox + dx;
          const y = oy + dy;
          if (!this.inBounds(x, y)) continue;
          const t = map[y]![x];
          if (t === 'stone' || t === 'tree' || t === 'berry' || t === 'poisonBerry') {
            map[y]![x] = 'grass';
          }
        }
      }
    };

    for (const p of pads) {
      if (!this.inBounds(p.x, p.y)) continue;
      if (map[p.y]![p.x] === 'water') continue;
      map[p.y]![p.x] = 'grass';
      clearBlocking(p.x, p.y, SPAWN_CLEARANCE);
      if (
        distTo(p.x, p.y, 'water') >= SPAWN_CLEARANCE &&
        distTo(p.x, p.y, 'stone') >= SPAWN_CLEARANCE
      ) {
        return;
      }
    }

    let best: GridPos | null = null;
    let bestWater = -1;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (map[y]![x] === 'water') continue;
        const dw = distTo(x, y, 'water');
        if (dw > bestWater) {
          bestWater = dw;
          best = { x, y };
        }
      }
    }
    if (best) {
      map[best.y]![best.x] = 'grass';
      clearBlocking(best.x, best.y, SPAWN_CLEARANCE);
    }
  }

  /** Walkable grass spawn ≥ SPAWN_CLEARANCE from water and stone. */
  findSpawn(): GridPos {
    const cx = Math.floor(this.size / 2);
    const cy = Math.floor(this.size / 2);
    let best: GridPos | null = null;
    let bestScore = Infinity;

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.get(x, y) !== 'grass') continue;
        if (!this.isWalkable(x, y)) continue;
        if (this.minDistToType(x, y, 'water') < SPAWN_CLEARANCE) continue;
        if (this.minDistToType(x, y, 'stone') < SPAWN_CLEARANCE) continue;
        const score = Math.abs(x - cx) + Math.abs(y - cy);
        if (score < bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }

    if (best) return best;

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.get(x, y) === 'grass' && this.isWalkable(x, y)) return { x, y };
      }
    }
    return { x: cx, y: cy };
  }
}
