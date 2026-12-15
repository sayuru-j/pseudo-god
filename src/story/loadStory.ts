import type { TileType } from '../world';
import { isSolidBlocker, isWaterTile } from '../world';
import {
  StoryLoadError,
  type LoadedStory,
  type StoryMap,
  type StoryMapJson,
  type StoryTimelineEvent,
  type StoryTimelineEventJson,
} from './types';

const KNOWN_TILE_TYPES = new Set<TileType>([
  'grass',
  'sand',
  'sea',
  'freshwater',
  'stone',
  'tree',
  'stump',
  'berry',
  'poisonBerry',
  'burningTree',
  'burntStump',
  'campfire',
]);

function isTileType(value: string): value is TileType {
  return KNOWN_TILE_TYPES.has(value as TileType);
}

/** Deterministic seed from story name (Adventure seeds stay independent). */
export function seedFromStoryName(name: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function assertFiniteInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new StoryLoadError(`${label} must be an integer`);
  }
  return value;
}

function parseTilePair(value: unknown, label: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new StoryLoadError(`${label} must be [x, y]`);
  }
  const x = assertFiniteInt(value[0], `${label}[0]`);
  const y = assertFiniteInt(value[1], `${label}[1]`);
  return [x, y];
}

/** Tile walkable before rock footprints (same blockers as World.isWalkable sans rocks). */
function isMapWalkable(tiles: TileType[][], x: number, y: number, size: number): boolean {
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const t = tiles[y]![x]!;
  if (isWaterTile(t) || isSolidBlocker(t)) return false;
  return true;
}

export function parseStoryMap(raw: unknown, storyName: string): StoryMap {
  if (!raw || typeof raw !== 'object') {
    throw new StoryLoadError(`stories/${storyName}/map.json: expected an object`);
  }
  const data = raw as StoryMapJson;
  const size = assertFiniteInt(data.size, 'map.size');
  if (size < 3 || size > 128) {
    throw new StoryLoadError(`map.size must be between 3 and 128 (got ${size})`);
  }
  const [sx, sy] = parseTilePair(data.start, 'map.start');
  if (!Array.isArray(data.tiles) || data.tiles.length !== size) {
    throw new StoryLoadError(
      `map.tiles must be a ${size}×${size} grid (got ${Array.isArray(data.tiles) ? data.tiles.length : 0} rows)`,
    );
  }

  const tiles: TileType[][] = [];
  for (let y = 0; y < size; y++) {
    const row = data.tiles[y];
    if (!Array.isArray(row) || row.length !== size) {
      throw new StoryLoadError(
        `map.tiles[${y}] must have ${size} cells (got ${Array.isArray(row) ? row.length : 0})`,
      );
    }
    const out: TileType[] = [];
    for (let x = 0; x < size; x++) {
      const cell = row[x];
      if (typeof cell !== 'string' || !isTileType(cell)) {
        throw new StoryLoadError(
          `Unknown terrain type at (${x},${y}): ${JSON.stringify(cell)}`,
        );
      }
      out.push(cell);
    }
    tiles.push(out);
  }

  if (sx < 0 || sy < 0 || sx >= size || sy >= size) {
    throw new StoryLoadError(
      `Start tile (${sx},${sy}) is out of bounds for size ${size}`,
    );
  }
  if (!isMapWalkable(tiles, sx, sy, size)) {
    throw new StoryLoadError(
      `Start tile (${sx},${sy}) is not walkable (${tiles[sy]![sx]})`,
    );
  }

  return { size, start: { x: sx, y: sy }, tiles };
}

export function parseStoryTimeline(
  raw: unknown,
  storyName: string,
  map: StoryMap,
): StoryTimelineEvent[] {
  if (!Array.isArray(raw)) {
    throw new StoryLoadError(
      `stories/${storyName}/timeline.json: expected an array`,
    );
  }
  const events: StoryTimelineEvent[] = [];
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as StoryTimelineEventJson;
    if (!entry || typeof entry !== 'object') {
      throw new StoryLoadError(`timeline[${i}]: expected an object`);
    }
    const tick = assertFiniteInt(entry.tick, `timeline[${i}].tick`);
    if (tick < 0) {
      throw new StoryLoadError(`timeline[${i}].tick must be ≥ 0`);
    }
    const type = entry.type;
    if (type !== 'ping' && type !== 'empty') {
      throw new StoryLoadError(
        `timeline[${i}].type must be "ping" or "empty" (got ${JSON.stringify(type)})`,
      );
    }
    if (type === 'ping') {
      const [tx, ty] = parseTilePair(entry.tile, `timeline[${i}].tile`);
      if (tx < 0 || ty < 0 || tx >= map.size || ty >= map.size) {
        throw new StoryLoadError(
          `timeline[${i}].tile (${tx},${ty}) is out of bounds`,
        );
      }
      if (!isMapWalkable(map.tiles, tx, ty, map.size)) {
        throw new StoryLoadError(
          `timeline[${i}].tile (${tx},${ty}) is not walkable (${map.tiles[ty]![tx]})`,
        );
      }
      if (tx === map.start.x && ty === map.start.y) {
        throw new StoryLoadError(
          `timeline[${i}].tile cannot be the man's start tile`,
        );
      }
      events.push({ tick, type, tile: { x: tx, y: ty } });
    } else {
      events.push({ tick, type: 'empty' });
    }
  }
  events.sort((a, b) => a.tick - b.tick || (a.type < b.type ? -1 : 1));
  return events;
}

async function fetchJson(url: string, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new StoryLoadError(`Failed to fetch ${label}`);
  }
  if (!res.ok) {
    throw new StoryLoadError(`Failed to load ${label} (HTTP ${res.status})`);
  }
  try {
    return await res.json();
  } catch {
    throw new StoryLoadError(`${label} is not valid JSON`);
  }
}

/**
 * Load `/stories/<name>/map.json` + `timeline.json`, validate, and return a pack.
 * Throws {@link StoryLoadError} with a clear message on any authoring problem.
 */
export async function loadStory(name: string): Promise<LoadedStory> {
  const trimmed = name.trim();
  if (!trimmed || /[^a-zA-Z0-9_-]/.test(trimmed)) {
    throw new StoryLoadError(
      `Invalid story name ${JSON.stringify(name)} (use letters, digits, _ or -)`,
    );
  }
  const base = `/stories/${trimmed}`;
  const [mapRaw, timelineRaw] = await Promise.all([
    fetchJson(`${base}/map.json`, `${base}/map.json`),
    fetchJson(`${base}/timeline.json`, `${base}/timeline.json`),
  ]);
  const map = parseStoryMap(mapRaw, trimmed);
  const timeline = parseStoryTimeline(timelineRaw, trimmed, map);
  return {
    name: trimmed,
    seed: seedFromStoryName(trimmed),
    map,
    timeline,
  };
}
