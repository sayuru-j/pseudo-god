import type { GridPos } from './iso';
import {
  createRng,
  generateIsland,
  MAP_SIZE,
  SPAWN_CLEARANCE,
} from './worldgen';

export type TileType =
  | 'grass'
  | 'sand'
  | 'sea'
  | 'freshwater'
  | 'stone'
  | 'tree'
  | 'stump'
  | 'berry'
  | 'poisonBerry';

export const TILE_COLORS: Record<TileType, number> = {
  grass: 0x5a9e4b,
  sand: 0xd9c58b,
  sea: 0x1f4e79,
  freshwater: 0x4fa3d1,
  stone: 0x8a8a8a,
  tree: 0x2d6a3e,
  stump: 0x5a9e4b,
  berry: 0x4a8f45,
  poisonBerry: 0x4a8f45,
};

export const TILE_LABELS: Record<TileType, string> = {
  grass: 'grass',
  sand: 'sand',
  sea: 'sea',
  freshwater: 'freshwater',
  stone: 'stone',
  tree: 'tree',
  stump: 'stump',
  berry: 'berry bush',
  poisonBerry: 'red berry bush',
};

export { MAP_SIZE, SPAWN_CLEARANCE };
export const VISION_RANGE = 1;
/** Berries respawn after one in-game day. */
export const BERRY_REGROW_HOURS = 24;

export { createRng, DEFAULT_SEED, generateIsland } from './worldgen';

export function isBerryTile(type: TileType): boolean {
  return type === 'berry' || type === 'poisonBerry';
}

export function isWaterTile(type: TileType): boolean {
  return type === 'sea' || type === 'freshwater';
}

export class World {
  readonly size: number;
  readonly tiles: TileType[][];
  /** Height field from worldgen (lower = wetter). */
  readonly height: number[][];
  /** Min/max height among land tiles (for elevation shading). */
  readonly landHMin: number;
  readonly landHMax: number;
  /** Known tile types; null = unseen. */
  readonly known: (TileType | null)[][];
  /** Whether a bush currently has fruit (only meaningful for berry tiles). */
  readonly hasBerries: boolean[][];
  /** In-game hour when an empty bush will regrow; -1 if full / not a bush. */
  private readonly regrowAt: number[][];
  readonly seed: number;
  readonly spawn: GridPos;
  private readonly rng: () => number;
  private gameHours = 0;

  constructor(seed = 42) {
    const generated = generateIsland(seed);
    this.seed = generated.seed;
    this.size = generated.size;
    this.tiles = generated.tiles;
    this.height = generated.height;
    this.spawn = generated.spawn;
    this.rng = createRng(seed ^ 0x9e3779b9);
    this.known = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => null as TileType | null),
    );
    this.hasBerries = Array.from({ length: this.size }, (_, y) =>
      Array.from({ length: this.size }, (_, x) => isBerryTile(this.tiles[y]![x]!)),
    );
    this.regrowAt = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => -1),
    );

    let hMin = Infinity;
    let hMax = -Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.tiles[y]![x] === 'sea') continue;
        const h = this.height[y]![x]!;
        if (h < hMin) hMin = h;
        if (h > hMax) hMax = h;
      }
    }
    this.landHMin = Number.isFinite(hMin) ? hMin : 0;
    this.landHMax = Number.isFinite(hMax) ? hMax : 1;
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
    return !isWaterTile(t) && t !== 'tree';
  }

  /** Orthogonal neighbours that are known and match `type`. */
  adjacentKnownOf(pos: GridPos, type: TileType): GridPos | null {
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const x = pos.x + d.x;
      const y = pos.y + d.y;
      if (!this.inBounds(x, y)) continue;
      if (this.known[y]![x] !== type) continue;
      if (this.get(x, y) !== type) continue;
      return { x, y };
    }
    return null;
  }

  /** Chop a tree into a stump. */
  chopTree(x: number, y: number): boolean {
    if (!this.inBounds(x, y) || this.get(x, y) !== 'tree') return false;
    this.tiles[y]![x] = 'stump';
    if (this.known[y]![x] !== null) this.known[y]![x] = 'stump';
    return true;
  }

  /**
   * Nearest known tile of any listed type (Manhattan).
   * Prefers types earlier in `types` when distances tie.
   */
  nearestKnownAny(from: GridPos, types: readonly TileType[]): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    let bestPri = Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const k = this.known[y]![x];
        if (!k) continue;
        const pri = types.indexOf(k);
        if (pri < 0) continue;
        // Approach tile: stand on walkable neighbour, or on bush itself.
        const d = Math.abs(from.x - x) + Math.abs(from.y - y);
        if (d < bestDist || (d === bestDist && pri < bestPri)) {
          bestDist = d;
          bestPri = pri;
          best = { x, y };
        }
      }
    }
    return best;
  }

  /** Walkable bank next to a blocking tile (e.g. tree), or the tile if walkable. */
  approachTile(from: GridPos, target: GridPos): GridPos | null {
    if (this.isWalkable(target.x, target.y)) return target;
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const ax = target.x + d.x;
      const ay = target.y + d.y;
      if (!this.isWalkable(ax, ay)) continue;
      const dist = Math.abs(from.x - ax) + Math.abs(from.y - ay);
      if (dist < bestDist) {
        bestDist = dist;
        best = { x: ax, y: ay };
      }
    }
    return best;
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

  /** Known water tile adjacent to `pos`, preferring kinds in `allow`. */
  adjacentKnownWater(
    pos: GridPos,
    allow: ReadonlySet<TileType>,
  ): TileType | null {
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const x = pos.x + d.x;
      const y = pos.y + d.y;
      if (!this.inBounds(x, y)) continue;
      const k = this.known[y]![x];
      if (k && allow.has(k)) return k;
    }
    return null;
  }

  /**
   * Nearest walkable bank beside known water of allowed kinds.
   */
  nearestWaterApproach(
    from: GridPos,
    allow: ReadonlySet<TileType>,
  ): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const k = this.known[y]![x];
        if (!k || !allow.has(k)) continue;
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

  /** True if any freshwater is known. */
  knowsFreshwater(): boolean {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.known[y]![x] === 'freshwater') return true;
      }
    }
    return false;
  }

  /** Next walkable step toward `goal` via BFS (resource seeks). */
  stepToward(from: GridPos, goal: GridPos): GridPos | null {
    return this.pathFirstStep(from, goal, false);
  }

  /**
   * Next step toward `goal` via A* with seeded per-tile cost noise (0–0.3).
   * Paths curve naturally instead of perfect Manhattan lines.
   */
  stepTowardWobbly(from: GridPos, goal: GridPos): GridPos | null {
    return this.pathFirstStep(from, goal, true);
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

  /**
   * Unexplored walkable tiles in Manhattan range [minDist, maxDist].
   * Used for short-horizon natural exploration.
   */
  unexploredInRange(
    from: GridPos,
    minDist: number,
    maxDist: number,
  ): GridPos[] {
    const out: GridPos[] = [];
    for (let y = from.y - maxDist; y <= from.y + maxDist; y++) {
      for (let x = from.x - maxDist; x <= from.x + maxDist; x++) {
        if (!this.inBounds(x, y)) continue;
        if (this.known[y]![x] !== null) continue;
        if (!this.isWalkable(x, y)) continue;
        const d = Math.abs(from.x - x) + Math.abs(from.y - y);
        if (d < minDist || d > maxDist) continue;
        out.push({ x, y });
      }
    }
    return out;
  }

  /**
   * Landmark interest for an explore target: known neighbours that are
   * trees, water, stone, or sand (edges attract curiosity).
   */
  landmarkInterest(x: number, y: number): number {
    let score = 0;
    for (const d of [
      { x: 1, y: 0 },
      { x: -1, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ]) {
      const nx = x + d.x;
      const ny = y + d.y;
      if (!this.inBounds(nx, ny)) continue;
      const k = this.known[ny]![nx];
      if (!k) continue;
      if (k === 'tree' || k === 'stone' || k === 'sand') score += 1.5;
      else if (isWaterTile(k)) score += 2;
    }
    return score;
  }

  /** Height at tile (lower = wetter; used for search downhill bias). */
  heightAt(x: number, y: number): number {
    return this.height[y]![x]!;
  }

  /**
   * Deterministic path-cost noise in [0, 0.3] from world seed + tile.
   * Fixed per tile so A* is seed-stable regardless of open-set order.
   */
  pathNoise(x: number, y: number): number {
    let h =
      (this.seed ^
        Math.imul(x + 1, 0x85ebca6b) ^
        Math.imul(y + 1, 0xc2b2ae35)) >>>
      0;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
    return (h >>> 0) / 4294967296 * 0.3;
  }

  private pathFirstStep(
    from: GridPos,
    goal: GridPos,
    wobbly: boolean,
  ): GridPos | null {
    if (from.x === goal.x && from.y === goal.y) return null;
    if (!this.isWalkable(goal.x, goal.y)) return null;

    const key = (x: number, y: number) => y * this.size + x;
    const startK = key(from.x, from.y);
    const goalK = key(goal.x, goal.y);

    const cameFrom = new Map<number, number>();
    const gScore = new Map<number, number>();
    gScore.set(startK, 0);

    // Binary-ish open set: small paths (≤15) so linear pick-min is fine.
    const open: number[] = [startK];
    const inOpen = new Set<number>([startK]);
    const closed = new Set<number>();

    const heuristic = (k: number) => {
      const x = k % this.size;
      const y = (k / this.size) | 0;
      return Math.abs(x - goal.x) + Math.abs(y - goal.y);
    };

    let found = false;
    while (open.length > 0) {
      let bestI = 0;
      let bestF = Infinity;
      for (let i = 0; i < open.length; i++) {
        const k = open[i]!;
        const f = (gScore.get(k) ?? Infinity) + heuristic(k);
        if (f < bestF) {
          bestF = f;
          bestI = i;
        }
      }
      const curK = open[bestI]!;
      open[bestI] = open[open.length - 1]!;
      open.pop();
      inOpen.delete(curK);

      if (curK === goalK) {
        found = true;
        break;
      }
      if (closed.has(curK)) continue;
      closed.add(curK);

      const cx = curK % this.size;
      const cy = (curK / this.size) | 0;
      for (const n of this.walkableNeighbours({ x: cx, y: cy })) {
        const nk = key(n.x, n.y);
        if (closed.has(nk)) continue;
        const stepCost = wobbly ? 1 + this.pathNoise(n.x, n.y) : 1;
        const tentative = (gScore.get(curK) ?? Infinity) + stepCost;
        if (tentative >= (gScore.get(nk) ?? Infinity)) continue;
        cameFrom.set(nk, curK);
        gScore.set(nk, tentative);
        if (!inOpen.has(nk)) {
          open.push(nk);
          inOpen.add(nk);
        }
      }
    }

    if (!found) return null;

    let cur = goalK;
    while (true) {
      const prev = cameFrom.get(cur);
      if (prev === undefined) return null;
      if (prev === startK) {
        return { x: cur % this.size, y: (cur / this.size) | 0 };
      }
      cur = prev;
    }
  }

  /** True if any known edible bush still has fruit (excluding avoided). */
  knowsEdibleFood(avoid: ReadonlySet<TileType>): boolean {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const k = this.known[y]![x];
        if (!k || !isBerryTile(k) || avoid.has(k)) continue;
        if (this.hasBerries[y]![x]) return true;
      }
    }
    return false;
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

  findSpawn(): GridPos {
    return this.spawn;
  }
}
