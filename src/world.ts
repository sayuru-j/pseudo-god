import { ORTHO, type GridPos } from './iso';
import {
  createRng,
  generateIsland,
  MAP_SIZE,
  SPAWN_CLEARANCE,
  type Rng,
} from './worldgen';

/** Serializable world overlay (seed + mutable sim state). */
export interface WorldSave {
  seed: number;
  tiles: TileType[][];
  known: (TileType | null)[][];
  hasBerries: boolean[][];
  regrowAt: number[][];
  fireStartedAt: number[][];
  fireDuration: number[][];
  fireRainHours: number[][];
  gameHours: number;
  fireHourCursor: number;
  rngState: number;
  /** God-created freshwater springs (`"x,y"`), for one-shot wonder reactions. */
  godSprings?: string[];
}

interface ResourceRoute {
  target: GridPos;
  step: GridPos | null;
}

export type TileType =
  | 'grass'
  | 'sand'
  | 'sea'
  | 'freshwater'
  | 'stone'
  | 'tree'
  | 'stump'
  | 'berry'
  | 'poisonBerry'
  | 'burningTree'
  | 'burntStump'
  | 'campfire';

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
  burningTree: 0xe85d04,
  burntStump: 0x3a3030,
  campfire: 0xf48c06,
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
  burningTree: 'burning tree',
  burntStump: 'burnt stump',
  campfire: 'campfire',
};

/** Hours of rain on a fire before it goes out. */
export const FIRE_RAIN_HOURS = 2;
/** Campfire burn duration. */
export const CAMPFIRE_BURN_HOURS = 12;

export { MAP_SIZE, SPAWN_CLEARANCE };
/**
 * Circular sight radius in tiles. Exploration + FoW use this (with LOS).
 * Kept as the single config knob for how far the man can see.
 */
export const SIGHT_RADIUS = 6;
/** @deprecated Use SIGHT_RADIUS — left as alias for older call sites. */
export const VISION_RANGE = SIGHT_RADIUS;
/** Berries respawn after one in-game day. */
export const BERRY_REGROW_HOURS = 24;

export { createRng, DEFAULT_SEED, generateIsland } from './worldgen';

export function isBerryTile(type: TileType): boolean {
  return type === 'berry' || type === 'poisonBerry';
}

export function isWaterTile(type: TileType): boolean {
  return type === 'sea' || type === 'freshwater';
}

export function isFireTile(type: TileType): boolean {
  return type === 'burningTree' || type === 'campfire';
}

export function isTreeBlocker(type: TileType): boolean {
  return type === 'tree' || type === 'burningTree';
}

/** Solid tile types the man cannot stand on (trunks + stone cells). Bushes stay walkable. */
export function isSolidBlocker(type: TileType): boolean {
  return isTreeBlocker(type) || type === 'stone';
}

/**
 * Seeded rock instances (sim source of truth). Renderer must place meshes from
 * this list — do not re-scatter in the client or visuals drift from collision.
 * RNG stream matches the former Renderer3D.rebuildStoneProps loop.
 */
export interface RockPlacement {
  tileX: number;
  tileY: number;
  /** World XZ in tile space (tile centre + jitter). */
  x: number;
  z: number;
  variant: number;
  seed: number;
  scaleMul: number;
  flat: boolean;
}

/** Keep in sync with Renderer3D / world_assets rock variant count. */
export const ROCK_VARIANT_COUNT = 4;

/** Build rock instances for every `stone` tile (deterministic from world seed). */
export function generateRockPlacements(
  worldSeed: number,
  size: number,
  tiles: TileType[][],
): RockPlacement[] {
  const rocks: RockPlacement[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (tiles[y]![x] !== 'stone') continue;
      const rng = createRng((worldSeed ^ x ^ y) >>> 0);
      const count = 1 + Math.floor(rng() * 3); // 1–3
      for (let n = 0; n < count; n++) {
        const variant =
          Math.floor(rng() * ROCK_VARIANT_COUNT) % ROCK_VARIANT_COUNT;
        const ox = (rng() - 0.5) * 0.55;
        const oz = (rng() - 0.5) * 0.55;
        rocks.push({
          tileX: x,
          tileY: y,
          x: x + 0.5 + ox,
          z: y + 0.5 + oz,
          variant,
          seed: (worldSeed ^ x ^ Math.imul(y, n + 1)) >>> 0,
          scaleMul: 1,
          // Procedural every-3rd + rock_flat GLB index 3 when assets load.
          flat: variant % 3 === 0 || variant === 3,
        });
      }
    }
  }
  return rocks;
}

/**
 * Mark tiles whose centres fall under a rock footprint (tile units).
 * Stone tiles are already solid; this catches mesh overhang onto grass.
 */
/** Integer grid line from (x0,y0) to (x1,y1), inclusive. */
export function bresenhamCells(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): GridPos[] {
  const out: GridPos[] = [];
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    out.push({ x, y });
    if (x === x1 && y === y1) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
  return out;
}

export function stampRockFootprints(
  size: number,
  rocks: readonly RockPlacement[],
): boolean[][] {
  const blocked = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );
  for (const rock of rocks) {
    // Cover mesh overhang onto neighbour grass (ROCK_MAX_WIDTH≈0.8 tiles × scale).
    const r = rock.flat ? 0.9 : 0.75;
    const minX = Math.max(0, Math.floor(rock.x - r));
    const maxX = Math.min(size - 1, Math.ceil(rock.x + r) - 1);
    const minY = Math.max(0, Math.floor(rock.z - r));
    const maxY = Math.min(size - 1, Math.ceil(rock.z + r) - 1);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        const dx = rock.x - (tx + 0.5);
        const dz = rock.z - (ty + 0.5);
        if (dx * dx + dz * dz <= r * r) blocked[ty]![tx] = true;
      }
    }
  }
  return blocked;
}

/** Hand-authored map (Story mode). Same tile types as procedural islands. */
export interface CustomWorldMap {
  size: number;
  tiles: TileType[][];
  start: GridPos;
}

export class World {
  episodeOneVisuals = false;
  readonly size: number;
  readonly tiles: TileType[][];
  readonly isCustomMap: boolean;
  /** Height field in generator units (lower = wetter). */
  readonly height: number[][];
  /** Min/max height among land tiles (for elevation shading). */
  readonly landHMin: number;
  readonly landHMax: number;
  /** Known tile types; null = unseen. */
  readonly known: (TileType | null)[][];
  /** Whether a bush currently has fruit (only meaningful for berry tiles). */
  readonly hasBerries: boolean[][];
  /** Seeded rock meshes — collision + renderer share this list. */
  readonly rocks: readonly RockPlacement[];
  /** Extra blocked tiles under rock footprints (not tree/stone tile types). */
  private readonly rockBlocked: boolean[][];
  private pathPriorities?: Float64Array;
  /** Current LOS-visible tiles (cached until the man changes tile / radius). */
  private readonly visibleList: GridPos[] = [];
  private readonly visibleSet = new Set<number>();
  private sightCacheX = Number.NaN;
  private sightCacheY = Number.NaN;
  /** Floored radius² used for the last sight compute. */
  private sightCacheRadiusSquared = -1;
  /** In-game hour when an empty bush will regrow; -1 if full / not a bush. */
  private readonly regrowAt: number[][];
  /** Game-hour when a fire started; -1 if not burning. */
  private readonly fireStartedAt: number[][];
  /** How long this fire burns before becoming ash/stump. */
  private readonly fireDuration: number[][];
  /** Accumulated rain-hours on this fire. */
  private readonly fireRainHours: number[][];
  readonly seed: number;
  readonly spawn: GridPos;
  private readonly rng: Rng;
  private gameHours = 0;
  private fireHourCursor = 0;
  /** Freshwater springs created by god pings (`"x,y"`). */
  private readonly godSprings = new Set<string>();

  constructor(seed = 42, custom?: CustomWorldMap) {
    this.isCustomMap = custom !== undefined;
    if (custom) {
      this.seed = seed >>> 0;
      this.size = custom.size;
      this.tiles = custom.tiles.map((row) => row.slice());
      this.height = heightFromCustomTiles(this.tiles);
      this.spawn = { x: custom.start.x, y: custom.start.y };
    } else {
      const generated = generateIsland(seed);
      this.seed = generated.seed;
      this.size = generated.size;
      this.tiles = generated.tiles;
      this.height = generated.height;
      this.spawn = generated.spawn;
    }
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
    this.fireStartedAt = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => -1),
    );
    this.fireDuration = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => 0),
    );
    this.fireRainHours = Array.from({ length: this.size }, () =>
      Array.from({ length: this.size }, () => 0),
    );

    this.rocks = generateRockPlacements(this.seed, this.size, this.tiles);
    this.rockBlocked = stampRockFootprints(this.size, this.rocks);
    // Never seal the spawn tile under a rock overhang.
    if (this.rockBlocked[this.spawn.y]![this.spawn.x]) {
      this.rockBlocked[this.spawn.y]![this.spawn.x] = false;
      console.warn(
        `[world] rock footprint cleared on spawn (${this.spawn.x},${this.spawn.y})`,
      );
    }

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

    this.warnRockAccess();
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  get(x: number, y: number): TileType {
    return this.tiles[y]![x]!;
  }

  /** True when a rock mesh footprint covers this tile (may be grass under overhang). */
  isRockBlocked(x: number, y: number): boolean {
    return this.inBounds(x, y) && this.rockBlocked[y]![x] === true;
  }

  isWalkable(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const t = this.get(x, y);
    if (isWaterTile(t) || isSolidBlocker(t)) return false;
    if (this.rockBlocked[y]![x]) return false;
    return true;
  }

  /**
   * Warn when rocks seal spawn or the only bank onto a freshwater tile.
   * Tree blockers are unchanged — this only checks rock footprints + stone.
   */
  private warnRockAccess(): void {
    if (!this.isWalkable(this.spawn.x, this.spawn.y)) {
      console.warn(
        `[world] spawn (${this.spawn.x},${this.spawn.y}) is not walkable after rock blocking`,
      );
    }

    const reachable = this.walkableReachableFrom(this.spawn);
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.get(x, y) !== 'freshwater') continue;
        const banks: GridPos[] = [];
        for (const d of [
          { x: 1, y: 0 },
          { x: -1, y: 0 },
          { x: 0, y: 1 },
          { x: 0, y: -1 },
        ]) {
          const bx = x + d.x;
          const by = y + d.y;
          if (!this.inBounds(bx, by)) continue;
          const t = this.get(bx, by);
          if (isWaterTile(t) || isTreeBlocker(t)) continue;
          banks.push({ x: bx, y: by });
        }
        if (banks.length === 0) continue;
        const openBanks = banks.filter((b) => this.isWalkable(b.x, b.y));
        if (openBanks.length > 0) {
          const anyReachable = openBanks.some((b) =>
            reachable.has(b.y * this.size + b.x),
          );
          if (!anyReachable) {
            console.warn(
              `[world] rock blocks all reachable drinking access to freshwater (${x},${y})`,
            );
          }
          continue;
        }
        console.warn(
          `[world] rock blocks the only access to freshwater (${x},${y})`,
        );
      }
    }
  }

  private walkableReachableFrom(start: GridPos): Set<number> {
    const key = (x: number, y: number) => y * this.size + x;
    const seen = new Set<number>();
    if (!this.isWalkable(start.x, start.y)) return seen;
    const queue: GridPos[] = [{ x: start.x, y: start.y }];
    seen.add(key(start.x, start.y));
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const n of this.walkableNeighbours(cur)) {
        const k = key(n.x, n.y);
        if (seen.has(k)) continue;
        seen.add(k);
        queue.push(n);
      }
    }
    return seen;
  }

  get gameTime(): number {
    return this.gameHours;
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

  /** Strike a tree with lightning / god fire. */
  igniteTree(x: number, y: number, atHour = this.gameHours): boolean {
    if (!this.inBounds(x, y) || this.get(x, y) !== 'tree') return false;
    const dur = 6 + Math.floor(this.rng() * 5); // 6–10 h
    this.tiles[y]![x] = 'burningTree';
    this.fireStartedAt[y]![x] = atHour;
    this.fireDuration[y]![x] = dur;
    this.fireRainHours[y]![x] = 0;
    if (this.known[y]![x] !== null) this.known[y]![x] = 'burningTree';
    return true;
  }

  /** Place a campfire on a walkable empty-ish tile (grass/sand/stump/ash). */
  placeCampfire(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    const t = this.get(x, y);
    if (
      t !== 'grass' &&
      t !== 'sand' &&
      t !== 'stump' &&
      t !== 'burntStump'
    ) {
      return false;
    }
    this.tiles[y]![x] = 'campfire';
    this.fireStartedAt[y]![x] = this.gameHours;
    this.fireDuration[y]![x] = CAMPFIRE_BURN_HOURS;
    this.fireRainHours[y]![x] = 0;
    if (this.known[y]![x] !== null) this.known[y]![x] = 'campfire';
    return true;
  }

  /** True if this tile is a god-created freshwater spring. */
  isGodSpring(x: number, y: number): boolean {
    return this.godSprings.has(`${x},${y}`);
  }

  /** All god spring tile centres (for debug / brain scan). */
  listGodSprings(): GridPos[] {
    const out: GridPos[] = [];
    for (const key of this.godSprings) {
      const i = key.indexOf(',');
      if (i < 0) continue;
      const x = Number(key.slice(0, i));
      const y = Number(key.slice(i + 1));
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      out.push({ x, y });
    }
    out.sort((a, b) => a.y - b.y || a.x - b.x);
    return out;
  }

  /**
   * Turn a walkable tile into drinkable freshwater (god ping).
   * Not walkable afterward — man drinks from an adjacent bank.
   * When `revealIfVisible`, updates `known` so he can react immediately.
   */
  placeGodSpring(
    x: number,
    y: number,
    opts: { revealIfVisible?: boolean } = {},
  ): boolean {
    if (!this.inBounds(x, y)) return false;
    if (!this.isWalkable(x, y)) return false;
    this.tiles[y]![x] = 'freshwater';
    this.hasBerries[y]![x] = false;
    this.regrowAt[y]![x] = -1;
    this.clearFireMeta(x, y);
    this.godSprings.add(`${x},${y}`);
    // Only reveal when currently in sight; fogged/explored tiles stay stale
    // until he sees the spring (revealGodSpringIfSeen).
    if (opts.revealIfVisible) this.known[y]![x] = 'freshwater';
    return true;
  }

  /** Sync known type when a god spring enters sight (explored grass → water). */
  revealGodSpringIfSeen(x: number, y: number): boolean {
    if (!this.isGodSpring(x, y)) return false;
    if (this.get(x, y) !== 'freshwater') return false;
    if (!this.isVisible(x, y)) return false;
    if (this.known[y]![x] === 'freshwater') return false;
    this.known[y]![x] = 'freshwater';
    return true;
  }

  /** All currently burning tiles (tree or campfire). */
  listFires(): GridPos[] {
    const out: GridPos[] = [];
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (isFireTile(this.get(x, y))) out.push({ x, y });
      }
    }
    return out;
  }

  /** Nearest fire (burning tree / campfire), Manhattan, or null. */
  nearestFire(from: GridPos): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (const f of this.listFires()) {
      const d = Math.abs(from.x - f.x) + Math.abs(from.y - f.y);
      if (d < bestDist) {
        bestDist = d;
        best = f;
      }
    }
    return best;
  }

  /** Seeded pick of a living tree tile, or null. */
  randomTree(): GridPos | null {
    const trees: GridPos[] = [];
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.get(x, y) === 'tree') trees.push({ x, y });
      }
    }
    if (trees.length === 0) return null;
    return trees[Math.floor(this.rng() * trees.length)]!;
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
   * Reveal every tile currently in sight of `pos` (circle + LOS).
   * Recomputes the visible set only when the man's tile or radius changes.
   * Returns newly discovered (pos, type) pairs for the Discoveries log.
   */
  revealAround(
    pos: GridPos,
    radius: number = SIGHT_RADIUS,
  ): { x: number; y: number; type: TileType }[] {
    this.updateSight(pos, radius);
    const found: { x: number; y: number; type: TileType }[] = [];
    for (const p of this.visibleList) {
      if (this.known[p.y]![p.x] !== null) continue;
      const type = this.get(p.x, p.y);
      this.known[p.y]![p.x] = type;
      found.push({ x: p.x, y: p.y, type });
    }
    return found;
  }

  /**
   * Tiles the man can currently see within the sight radius and line of sight.
   * Updated by `revealAround` / `updateSight`; empty before the first call.
   */
  getVisibleTiles(): readonly GridPos[] {
    return this.visibleList;
  }

  /** True if `(x,y)` is in the current sight set. */
  isVisible(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    return this.visibleSet.has(y * this.size + x);
  }

  /**
   * Refresh the visible-tile cache when the viewer tile or radius changes.
   * Tree/rock solid tiles block sight beyond them; the blocker itself is seen.
   * @returns true when the visible set was recomputed.
   */
  updateSight(pos: GridPos, radius: number = SIGHT_RADIUS): boolean {
    // Tile-centre distances are squared integers. Recompute only when the
    // radius crosses a squared-distance threshold or the viewer changes tile.
    const r2 = Math.floor(radius * radius);
    if (
      pos.x === this.sightCacheX &&
      pos.y === this.sightCacheY &&
      r2 === this.sightCacheRadiusSquared
    ) {
      return false;
    }
    this.sightCacheX = pos.x;
    this.sightCacheY = pos.y;
    this.sightCacheRadiusSquared = r2;
    this.visibleList.length = 0;
    this.visibleSet.clear();

    const r = Math.max(1, Math.ceil(radius));
    const ox = pos.x;
    const oy = pos.y;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const x = ox + dx;
        const y = oy + dy;
        if (!this.inBounds(x, y)) continue;
        if (!this.hasLineOfSight(ox, oy, x, y)) continue;
        const key = y * this.size + x;
        this.visibleSet.add(key);
        this.visibleList.push({ x, y });
      }
    }
    return true;
  }

  /**
   * Bresenham LOS: solid blockers (tree/rock tiles) occlude tiles behind them.
   * The destination tile is always allowed through (blocker itself is visible).
   */
  private hasLineOfSight(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): boolean {
    if (x0 === x1 && y0 === y1) return true;
    const cells = bresenhamCells(x0, y0, x1, y1);
    // Skip origin and destination — only intermediate tiles can occlude.
    for (let i = 1; i < cells.length - 1; i++) {
      const c = cells[i]!;
      if (isSolidBlocker(this.get(c.x, c.y))) return false;
    }
    return true;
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

  /** Shortest walk to any bank beside a known water tile of an allowed kind. */
  findWaterRoute(from: GridPos, allow: ReadonlySet<TileType>): ResourceRoute | null {
    if (!this.known.some((row) => row.some((tile) => tile !== null && allow.has(tile)))) {
      return null;
    }
    return this.findReachableRoute(from, (tile) => this.adjacentKnownWater(tile, allow) !== null);
  }

  /** Find the closest matching tile by walking distance and return its first step. */
  findReachableRoute(from: GridPos, matches: (tile: GridPos) => boolean): ResourceRoute | null {
    if (!this.inBounds(from.x, from.y)) return null;
    const visited = new Uint8Array(this.size * this.size);
    visited[from.y * this.size + from.x] = 1;
    const queue: ResourceRoute[] = [{ target: from, step: null }];

    for (let i = 0; i < queue.length; i++) {
      const route = queue[i]!;
      if (matches(route.target)) return route;
      for (const next of this.walkableNeighbours(route.target)) {
        const key = next.y * this.size + next.x;
        if (visited[key]) continue;
        visited[key] = 1;
        queue.push({ target: next, step: route.step ?? next });
      }
    }
    return null;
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
    // Blocked goals (tree/rock/water): path to nearest walkable neighbour.
    let dest = goal;
    if (!this.isWalkable(goal.x, goal.y)) {
      const bank = this.approachTile(from, goal);
      if (!bank) return null;
      dest = bank;
      if (from.x === dest.x && from.y === dest.y) return null;
    }

    const key = (x: number, y: number) => y * this.size + x;
    const startK = key(from.x, from.y);
    const goalK = key(dest.x, dest.y);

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
      return Math.abs(x - dest.x) + Math.abs(y - dest.y);
    };
    // A tile's priority only changes when its route cost improves. Avoid
    // recalculating the same priorities during every scan of the open set.
    const priorities = this.pathPriorities ??= new Float64Array(this.size * this.size);
    priorities[startK] = heuristic(startK);

    let found = false;
    while (open.length > 0) {
      let bestI = 0;
      let bestF = Infinity;
      for (let i = 0; i < open.length; i++) {
        const f = priorities[open[i]!]!;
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
      const currentCost = gScore.get(curK) ?? Infinity;
      for (const n of this.walkableNeighbours({ x: cx, y: cy })) {
        const nk = key(n.x, n.y);
        if (closed.has(nk)) continue;
        const stepCost = wobbly ? 1 + this.pathNoise(n.x, n.y) : 1;
        const tentative = currentCost + stepCost;
        if (tentative >= (gScore.get(nk) ?? Infinity)) continue;
        cameFrom.set(nk, curK);
        gScore.set(nk, tentative);
        priorities[nk] = tentative + heuristic(nk);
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

  /**
   * Orthogonal walkable neighbours only — never diagonals, so paths cannot
   * corner-cut between two blocked tiles.
   */
  walkableNeighbours(from: GridPos): GridPos[] {
    const options: GridPos[] = [];
    for (const d of ORTHO) {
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
  /**
   * Advance berry regrowth + fire (spread / burn-out / rain quench).
   * Returns true if any visible tile changed.
   */
  advanceTime(gameHours: number, raining = false): boolean {
    const prev = this.gameHours;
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

    if (raining) {
      const dt = Math.max(0, gameHours - prev);
      if (dt > 0 && this.accumulateRain(dt)) changed = true;
    }

    // Discrete hourly fire ticks (spread + burnout).
    while (this.fireHourCursor + 1 <= gameHours + 1e-9) {
      this.fireHourCursor += 1;
      if (this.tickFireHour(this.fireHourCursor)) changed = true;
    }

    return changed;
  }

  private accumulateRain(dtHours: number): boolean {
    let changed = false;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (!isFireTile(this.get(x, y))) continue;
        this.fireRainHours[y]![x]! += dtHours;
        if (this.fireRainHours[y]![x]! >= FIRE_RAIN_HOURS) {
          this.extinguishFire(x, y);
          changed = true;
        }
      }
    }
    return changed;
  }

  private tickFireHour(atHour: number): boolean {
    let changed = false;
    const spreads: GridPos[] = [];

    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const t = this.get(x, y);
        if (!isFireTile(t)) continue;

        const started = this.fireStartedAt[y]![x]!;
        const dur = this.fireDuration[y]![x]!;
        if (started >= 0 && atHour - started >= dur) {
          this.burnOut(x, y);
          changed = true;
          continue;
        }

        // 20% chance to spread to an adjacent living tree.
        if (t === 'burningTree' && this.rng() < 0.2) {
          const dirs = [
            { x: 1, y: 0 },
            { x: -1, y: 0 },
            { x: 0, y: 1 },
            { x: 0, y: -1 },
          ];
          const d = dirs[Math.floor(this.rng() * dirs.length)]!;
          spreads.push({ x: x + d.x, y: y + d.y });
        }
      }
    }

    for (const s of spreads) {
      if (this.igniteTree(s.x, s.y, atHour)) changed = true;
    }
    return changed;
  }

  private extinguishFire(x: number, y: number): void {
    const t = this.get(x, y);
    if (t === 'burningTree') {
      this.tiles[y]![x] = 'tree';
      if (this.known[y]![x] !== null) this.known[y]![x] = 'tree';
    } else if (t === 'campfire') {
      this.tiles[y]![x] = 'grass';
      if (this.known[y]![x] !== null) this.known[y]![x] = 'grass';
    }
    this.clearFireMeta(x, y);
  }

  private burnOut(x: number, y: number): void {
    const t = this.get(x, y);
    if (t === 'burningTree') {
      this.tiles[y]![x] = 'burntStump';
      if (this.known[y]![x] !== null) this.known[y]![x] = 'burntStump';
    } else if (t === 'campfire') {
      this.tiles[y]![x] = 'grass';
      if (this.known[y]![x] !== null) this.known[y]![x] = 'grass';
    }
    this.clearFireMeta(x, y);
  }

  private clearFireMeta(x: number, y: number): void {
    this.fireStartedAt[y]![x] = -1;
    this.fireDuration[y]![x] = 0;
    this.fireRainHours[y]![x] = 0;
  }

  captureSave(): WorldSave {
    return {
      seed: this.seed,
      tiles: cloneGrid(this.tiles),
      known: cloneGrid(this.known),
      hasBerries: cloneGrid(this.hasBerries),
      regrowAt: cloneGrid(this.regrowAt),
      fireStartedAt: cloneGrid(this.fireStartedAt),
      fireDuration: cloneGrid(this.fireDuration),
      fireRainHours: cloneGrid(this.fireRainHours),
      gameHours: this.gameHours,
      fireHourCursor: this.fireHourCursor,
      rngState: this.rng.getState(),
      godSprings: [...this.godSprings].sort(),
    };
  }

  restoreSave(data: WorldSave): void {
    if (data.seed !== this.seed) {
      throw new Error(`World seed mismatch: save ${data.seed} vs ${this.seed}`);
    }
    copyGrid(data.tiles, this.tiles);
    copyGrid(data.known, this.known);
    copyGrid(data.hasBerries, this.hasBerries);
    copyGrid(data.regrowAt, this.regrowAt);
    copyGrid(data.fireStartedAt, this.fireStartedAt);
    copyGrid(data.fireDuration, this.fireDuration);
    copyGrid(data.fireRainHours, this.fireRainHours);
    this.gameHours = data.gameHours;
    this.fireHourCursor = data.fireHourCursor;
    this.rng.setState(data.rngState);
    this.godSprings.clear();
    for (const key of data.godSprings ?? []) this.godSprings.add(key);
  }

  findSpawn(): GridPos {
    return this.spawn;
  }
}

/** Base elevations on the generator's scale, with sea level at 0.05. */
function heightFromCustomTiles(tiles: TileType[][]): number[][] {
  const size = tiles.length;
  let height: number[][] = tiles.map((row) =>
    row.map((type) => {
      switch (type) {
        case 'sea': return 0;
        case 'freshwater': return 0.12;
        case 'sand': return 0.14;
        case 'stone': return 0.6;
        default: return 0.42;
      }
    }),
  );

  // Three binomial blur passes, with the edge samples extended past the grid.
  for (let pass = 0; pass < 3; pass++) {
    height = height.map((row, y) => {
      const above = height[Math.max(0, y - 1)]!;
      const below = height[Math.min(size - 1, y + 1)]!;
      return row.map((value, x) => {
        const left = Math.max(0, x - 1);
        const right = Math.min(size - 1, x + 1);
        return (
          above[left]! + 2 * above[x]! + above[right]! +
          2 * row[left]! + 4 * value + 2 * row[right]! +
          below[left]! + 2 * below[x]! + below[right]!
        ) / 16;
      });
    });
  }
  return height;
}

function cloneGrid<T>(grid: T[][]): T[][] {
  return grid.map((row) => row.slice());
}

function copyGrid<T>(src: T[][], dest: T[][]): void {
  for (let y = 0; y < dest.length; y++) {
    const s = src[y];
    const d = dest[y]!;
    if (!s || s.length !== d.length) {
      throw new Error(`Grid size mismatch at row ${y}`);
    }
    for (let x = 0; x < d.length; x++) d[x] = s[x]!;
  }
}
