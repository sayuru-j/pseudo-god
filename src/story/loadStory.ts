import type { TileType } from '../world';
import { isSolidBlocker, isWaterTile, SIGHT_RADIUS } from '../world';
import { START_GAME_HOURS } from '../simCore';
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

/** Absolute game hours from `"Day N HH:MM"` (Day 1 00:00 → 0). */
export function absoluteHoursFromStoryClock(
  value: unknown,
  label: string,
): number {
  const match =
    typeof value === 'string' && /^Day ([1-9]\d*) (\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new StoryLoadError(`${label} must be "Day N HH:MM"`);
  const day = Number(match[1]);
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) {
    throw new StoryLoadError(`${label} must be a valid clock time`);
  }
  const abs = (day - 1) * 24 + hours + minutes / 60;
  if (!Number.isFinite(abs) || abs < 0) {
    throw new StoryLoadError(`${label} must be a valid time`);
  }
  return abs;
}

function parseStoryClock(
  value: unknown,
  label: string,
  startHours: number,
): number {
  const abs = absoluteHoursFromStoryClock(value, label);
  const tick = Math.round((abs - startHours) * 60);
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new StoryLoadError(`${label} must be a valid time on or after story start`);
  }
  return tick;
}

function parseEventSchedule(
  entry: StoryTimelineEventJson,
  label: string,
  startHours: number,
): Pick<StoryTimelineEvent, 'tick' | 'at' | 'trigger'> {
  if (entry.trigger !== undefined) {
    if (entry.tick !== undefined || entry.at !== undefined) {
      throw new StoryLoadError(`${label}: use notBefore and latest for a triggered event`);
    }
    const thirstAbove = entry.trigger?.thirstAbove;
    if (typeof thirstAbove !== 'number' || !Number.isFinite(thirstAbove) || thirstAbove < 0 || thirstAbove > 1) {
      throw new StoryLoadError(`${label}.trigger.thirstAbove must be between 0 and 1`);
    }
    const tick = parseStoryClock(entry.notBefore, `${label}.notBefore`, startHours);
    const latestTick = parseStoryClock(entry.latest, `${label}.latest`, startHours);
    if (latestTick < tick) throw new StoryLoadError(`${label}.latest is before notBefore`);
    return { tick, trigger: { thirstAbove, notBefore: entry.notBefore!, latest: entry.latest!, latestTick } };
  }
  if (entry.notBefore !== undefined || entry.latest !== undefined) {
    throw new StoryLoadError(`${label}: notBefore and latest require a trigger`);
  }
  if (entry.at !== undefined) {
    if (entry.tick !== undefined) throw new StoryLoadError(`${label}: specify either at or tick`);
    return { tick: parseStoryClock(entry.at, `${label}.at`, startHours), at: entry.at };
  }
  const tick = assertFiniteInt(entry.tick, `${label}.tick`);
  if (tick < 0) throw new StoryLoadError(`${label}.tick must be nonnegative`);
  return { tick };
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

  let startHours = START_GAME_HOURS;
  if (data.startAt !== undefined) {
    startHours = absoluteHoursFromStoryClock(data.startAt, 'map.startAt');
  }

  return { size, start: { x: sx, y: sy }, tiles, startHours };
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
  const startHours = map.startHours;
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as StoryTimelineEventJson;
    if (!entry || typeof entry !== 'object') {
      throw new StoryLoadError(`timeline[${i}]: expected an object`);
    }
    const label = `timeline[${i}]`;
    const schedule = parseEventSchedule(entry, label, startHours);
    const type = entry.type;
    if (type !== 'ping' && type !== 'empty' && type !== 'strike' && type !== 'say') {
      throw new StoryLoadError(
        `${label}.type must be "ping", "empty", "strike" or "say" (got ${JSON.stringify(type)})`,
      );
    }
    if (type === 'say') {
      const text = typeof entry.text === 'string' ? entry.text.trim() : '';
      if (!text) {
        throw new StoryLoadError(`${label}.text is required for say events`);
      }
      if (entry.tile !== undefined || entry.distance !== undefined) {
        throw new StoryLoadError(`${label}: say events do not take tile/distance`);
      }
      if (entry.trigger !== undefined) {
        throw new StoryLoadError(`${label}: say events do not take triggers`);
      }
      const audio =
        typeof entry.audio === 'string' && entry.audio.trim()
          ? entry.audio.trim()
          : undefined;
      const anim =
        typeof entry.anim === 'string' && entry.anim.trim()
          ? entry.anim.trim()
          : undefined;
      let animForMs: number | undefined;
      if (entry.animFor !== undefined) {
        if (
          typeof entry.animFor !== 'number' ||
          !Number.isFinite(entry.animFor) ||
          entry.animFor < 0
        ) {
          throw new StoryLoadError(
            `${label}.animFor must be a non-negative number (seconds)`,
          );
        }
        animForMs = Math.round(entry.animFor * 1000);
      }
      let animLoop: boolean | undefined;
      if (entry.loop !== undefined) {
        if (typeof entry.loop !== 'boolean') {
          throw new StoryLoadError(`${label}.loop must be true or false`);
        }
        animLoop = entry.loop;
      }
      const waitUntilRaw =
        entry.wait_until_dialogue_says !== undefined
          ? entry.wait_until_dialogue_says
          : entry.waitUntilDialogueSays;
      let waitUntilDialogueSaysMs: number | undefined;
      if (waitUntilRaw !== undefined) {
        if (
          typeof waitUntilRaw !== 'number' ||
          !Number.isFinite(waitUntilRaw) ||
          waitUntilRaw < 0
        ) {
          throw new StoryLoadError(
            `${label}.wait_until_dialogue_says must be a non-negative number (seconds)`,
          );
        }
        waitUntilDialogueSaysMs = Math.round(waitUntilRaw * 1000);
      }
      let pauseAfterMs: number | undefined;
      if (entry.pauseAfter !== undefined) {
        if (
          typeof entry.pauseAfter !== 'number' ||
          !Number.isFinite(entry.pauseAfter) ||
          entry.pauseAfter < 0
        ) {
          throw new StoryLoadError(
            `${label}.pauseAfter must be a non-negative number (seconds)`,
          );
        }
        pauseAfterMs = Math.round(entry.pauseAfter * 1000);
      }
      events.push({
        ...schedule,
        type,
        text,
        audio,
        anim,
        animForMs,
        animLoop,
        waitUntilDialogueSaysMs,
        pauseAfterMs,
      });
      continue;
    }
    if (type !== 'empty') {
      if (entry.tile === 'nearMan') {
        const distance = assertFiniteInt(entry.distance, `${label}.distance`);
        if (distance < 1 || distance > SIGHT_RADIUS) {
          throw new StoryLoadError(`${label}.distance must be between 1 and ${SIGHT_RADIUS}`);
        }
        events.push({ ...schedule, type, nearManDistance: distance });
        continue;
      }
      const [tx, ty] = parseTilePair(entry.tile, `${label}.tile`);
      if (tx < 0 || ty < 0 || tx >= map.size || ty >= map.size) {
        throw new StoryLoadError(
          `timeline[${i}].tile (${tx},${ty}) is out of bounds`,
        );
      }
      if (type === 'ping' && !isMapWalkable(map.tiles, tx, ty, map.size)) {
        throw new StoryLoadError(
          `timeline[${i}].tile (${tx},${ty}) is not walkable (${map.tiles[ty]![tx]})`,
        );
      }
      if (tx === map.start.x && ty === map.start.y) {
        throw new StoryLoadError(
          `timeline[${i}].tile cannot be the man's start tile`,
        );
      }
      events.push({ ...schedule, type, tile: { x: tx, y: ty } });
    } else {
      events.push({ ...schedule, type });
    }
  }
  events.sort((a, b) => a.tick - b.tick || a.type.localeCompare(b.type));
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

async function loadGenesis(base: string): Promise<StoryGenesis> {
  const url = `${base}/genesis.json`;
  const response = await fetch(url);
  // When served with SPA fallback, a missing story file can return index.html.
  if (response.status === 404 || (response.ok && response.headers.get('content-type')?.startsWith('text/html'))) {
    return DEFAULT_GENESIS;
  }
  if (!response.ok) throw new StoryLoadError(`Failed to load ${url} (HTTP ${response.status})`);
  return parseGenesis(await response.json());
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
  const [mapRaw, timelineRaw, genesis] = await Promise.all([
    fetchJson(`${base}/map.json`, `${base}/map.json`),
    fetchJson(`${base}/timeline.json`, `${base}/timeline.json`),
    loadGenesis(base),
  ]);
  const map = parseStoryMap(mapRaw, trimmed);
  const timeline = parseStoryTimeline(timelineRaw, trimmed, map);
  return {
    name: trimmed,
    seed: seedFromStoryName(trimmed),
    startHours: map.startHours,
    map,
    timeline,
    genesis,
  };
}
import { DEFAULT_GENESIS, parseGenesis, type StoryGenesis } from './genesis';
