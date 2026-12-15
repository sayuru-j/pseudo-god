import type { BrainSave } from './brain';
import {
  captureGodEmptySave,
  emptyGodEmptySave,
  restoreGodEmptySave,
  type GodEmptySave,
} from './godEmpty';
import {
  captureGodPingSave,
  emptyGodPingSave,
  restoreGodPingSave,
  type GodPingSave,
} from './godPing';
import { formatGameClock } from './iso';
import type { ManSave } from './man';
import {
  createSimCore,
  revealStartCore,
  runSimUntil,
  START_GAME_HOURS,
  type SimCore,
} from './simCore';
import { createRng, type TileType, type WorldSave } from './world';
import type { WeatherSave } from './weather';

export const SAVE_SCHEMA_VERSION = 1;
export const AUTOSAVE_KEY = 'pseudo-god-autosave';

export type LogKind = 'discovery' | 'msg' | 'event';

export interface LogEntry {
  kind: LogKind;
  clock: string;
  text: string;
}

export interface GameState {
  schemaVersion: number;
  seed: number;
  gameHours: number;
  speed: number;
  diedLogged: boolean;
  seenTypes: TileType[];
  world: WorldSave;
  man: ManSave;
  brain: BrainSave;
  weather: WeatherSave;
  godPing: GodPingSave;
  godEmpty: GodEmptySave;
  log: LogEntry[];
}

/** Fill defaults for older saves so Episode 1 files still load. */
export function migrate(raw: unknown): GameState {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Save is not a JSON object');
  }
  const s = raw as Record<string, unknown>;
  const version = Number(s.schemaVersion ?? 0);
  if (!Number.isFinite(version) || version < 1) {
    // Pre-versioned / partial → treat as v1 after filling.
  }
  if (version > SAVE_SCHEMA_VERSION) {
    throw new Error(
      `Save schema ${version} is newer than this build (${SAVE_SCHEMA_VERSION})`,
    );
  }

  const world = requireObj(s.world, 'world');
  const man = requireObj(s.man, 'man');
  const brain = requireObj(s.brain, 'brain');
  const weather = requireObj(s.weather, 'weather');

  const state: GameState = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    seed: num(s.seed, 'seed'),
    gameHours: num(s.gameHours ?? START_GAME_HOURS, 'gameHours'),
    speed: Math.max(0, num(s.speed ?? 1, 'speed')),
    diedLogged: Boolean(s.diedLogged ?? false),
    seenTypes: Array.isArray(s.seenTypes)
      ? (s.seenTypes as TileType[])
      : [],
    world: migrateWorld(world, num(s.seed, 'seed')),
    man: migrateMan(man),
    brain: migrateBrain(brain, num(s.seed, 'seed')),
    weather: migrateWeather(weather, num(s.seed, 'seed')),
    godPing: migrateGodPing(s.godPing),
    godEmpty: migrateGodEmpty(s.godEmpty),
    log: Array.isArray(s.log) ? (s.log as LogEntry[]) : [],
  };

  validateGrids(state);
  return state;
}

export function captureGameState(
  sim: SimCore,
  speed: number,
  log: LogEntry[],
): GameState {
  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    seed: sim.seed,
    gameHours: sim.gameHours,
    speed,
    diedLogged: sim.diedLogged,
    seenTypes: [...sim.seenTypes].sort(),
    world: sim.world.captureSave(),
    man: sim.man.captureSave(),
    brain: sim.brain.captureSave(),
    weather: sim.weather.captureSave(),
    godPing: captureGodPingSave(sim.pendingGodPings),
    godEmpty: captureGodEmptySave(sim.pendingGodEmpties),
    log: log.slice(0, 200),
  };
}

/** Rebuild sim from seed, then overlay saved mutable state. */
export function applyGameState(state: GameState): SimCore {
  const migrated = migrate(state);
  const sim = createSimCore(migrated.seed);
  sim.world.restoreSave(migrated.world);
  sim.man.restoreSave(migrated.man);
  sim.brain.restoreSave(migrated.brain);
  sim.weather.restoreSave(migrated.weather);
  sim.gameHours = migrated.gameHours;
  sim.diedLogged = migrated.diedLogged;
  sim.seenTypes = new Set(migrated.seenTypes);
  sim.pendingGodPings = restoreGodPingSave(migrated.godPing);
  sim.pendingGodEmpties = restoreGodEmptySave(migrated.godEmpty);
  return sim;
}

export function hashGameState(state: GameState): string {
  // Exclude speed/log (UI) so sim determinism is what we compare.
  const simOnly = {
    schemaVersion: state.schemaVersion,
    seed: state.seed,
    gameHours: state.gameHours,
    diedLogged: state.diedLogged,
    seenTypes: [...state.seenTypes].sort(),
    world: state.world,
    man: state.man,
    brain: {
      ...state.brain,
      pendingLogs: state.brain.pendingLogs,
      pendingFloats: state.brain.pendingFloats,
    },
    weather: state.weather,
    godPing: state.godPing,
    godEmpty: state.godEmpty,
  };
  return fnv1aHex(stableStringify(simOnly));
}

export function saveFilename(state: GameState): string {
  const clock = formatGameClock(state.gameHours); // "Day 5 06:12"
  const m = /^Day (\d+)\s+(\d{2}):(\d{2})$/.exec(clock);
  const day = m?.[1] ?? '1';
  const hh = m?.[2] ?? '00';
  const mm = m?.[3] ?? '00';
  return `pseudo-god_seed${state.seed}_day${day}_${hh}${mm}.json`;
}

export function downloadGameState(state: GameState): void {
  const json = JSON.stringify(state, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = saveFilename(state);
  a.click();
  URL.revokeObjectURL(url);
}

export function parseGameStateJson(text: string): GameState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON');
  }
  return migrate(raw);
}

export function writeAutosave(state: GameState): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(state));
  } catch {
    // Quota / private mode — ignore.
  }
}

export function readAutosave(): GameState | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    return migrate(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function clearAutosave(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Determinism self-test: seed 69 → 3 days → save/load → +2 days
 * vs straight 5-day run. Hashes must match.
 */
export function runDeterminismSelfTest(): {
  pass: boolean;
  message: string;
  hashA: string;
  hashB: string;
} {
  const seed = 69;
  const dayHours = 24;
  const t3 = START_GAME_HOURS + 3 * dayHours;
  const t5 = START_GAME_HOURS + 5 * dayHours;

  const split = createSimCore(seed);
  revealStartCore(split);
  runSimUntil(split, t3);
  const mid = captureGameState(split, 1, []);
  const resumed = applyGameState(mid);
  runSimUntil(resumed, t5);
  const hashA = hashGameState(captureGameState(resumed, 1, []));

  const straight = createSimCore(seed);
  revealStartCore(straight);
  runSimUntil(straight, t5);
  const hashB = hashGameState(captureGameState(straight, 1, []));

  const pass = hashA === hashB;
  const message = pass
    ? `SELFTEST PASS seed=69 hash=${hashA}`
    : `SELFTEST FAIL seed=69 split=${hashA} straight=${hashB}`;
  return { pass, message, hashA, hashB };
}

/**
 * Headless checkpoint at end of `maxDays` (absolute hours = dawn + maxDays×24),
 * or earlier if campfire is built.
 */
export function buildEpisodeCheckpoint(seed = 69, maxDays = 5): GameState {
  const sim = createSimCore(seed);
  revealStartCore(sim);
  const target = START_GAME_HOURS + maxDays * 24;
  runSimUntil(sim, target);
  sim.brain.takePendingFloats();
  return captureGameState(sim, 1, []);
}

function migrateWorld(w: Record<string, unknown>, seed: number): WorldSave {
  return {
    seed: num(w.seed ?? seed, 'world.seed'),
    tiles: w.tiles as TileType[][],
    known: w.known as (TileType | null)[][],
    hasBerries: w.hasBerries as boolean[][],
    regrowAt: (w.regrowAt as number[][]) ?? [],
    fireStartedAt: (w.fireStartedAt as number[][]) ?? [],
    fireDuration: (w.fireDuration as number[][]) ?? [],
    fireRainHours: (w.fireRainHours as number[][]) ?? [],
    gameHours: num(w.gameHours ?? START_GAME_HOURS, 'world.gameHours'),
    fireHourCursor: num(w.fireHourCursor ?? 0, 'world.fireHourCursor'),
    rngState: num(
      w.rngState ?? (seed ^ 0x9e3779b9),
      'world.rngState',
    ),
    godSprings: Array.isArray(w.godSprings)
      ? (w.godSprings as string[])
      : [],
  };
}

function migrateMan(m: Record<string, unknown>): ManSave {
  return {
    x: num(m.x, 'man.x'),
    y: num(m.y, 'man.y'),
    fromX: num(m.fromX ?? m.x, 'man.fromX'),
    fromY: num(m.fromY ?? m.y, 'man.fromY'),
    moveT: num(m.moveT ?? 1, 'man.moveT'),
    thirst: num(m.thirst ?? 0, 'man.thirst'),
    hunger: num(m.hunger ?? 0, 'man.hunger'),
    energy: num(m.energy ?? 80, 'man.energy'),
    intelligence: num(m.intelligence ?? 1, 'man.intelligence'),
    intelGainedToday: num(m.intelGainedToday ?? 0, 'man.intelGainedToday'),
    action: (m.action as ManSave['action']) ?? 'idle',
    alive: m.alive !== false,
    deathCause: (m.deathCause as ManSave['deathCause']) ?? null,
    sickRemainingHours: num(m.sickRemainingHours ?? 0, 'man.sickRemainingHours'),
    knowsSeaIsSalty: Boolean(m.knowsSeaIsSalty ?? false),
    knowsFireIsHot: Boolean(m.knowsFireIsHot ?? false),
    fireFearUntil: num(m.fireFearUntil ?? -1, 'man.fireFearUntil'),
    torchExpiresAt: num(m.torchExpiresAt ?? -1, 'man.torchExpiresAt'),
    inventory: Array.isArray(m.inventory) ? (m.inventory as ManSave['inventory']) : [],
    seenItems: Array.isArray(m.seenItems) ? (m.seenItems as ManSave['seenItems']) : [],
    foundRecipes: Array.isArray(m.foundRecipes)
      ? (m.foundRecipes as string[])
      : [],
    failedCombos: Array.isArray(m.failedCombos)
      ? (m.failedCombos as string[])
      : [],
    failedComboCount: num(m.failedComboCount ?? 0, 'man.failedComboCount'),
    calendarDay: num(m.calendarDay ?? 1, 'man.calendarDay'),
  };
}

function migrateBrain(b: Record<string, unknown>, seed: number): BrainSave {
  return {
    sleeping: Boolean(b.sleeping ?? false),
    avoidedFood: Array.isArray(b.avoidedFood)
      ? (b.avoidedFood as BrainSave['avoidedFood'])
      : [],
    firstAteBerry: Boolean(b.firstAteBerry ?? false),
    loggedSickRed: Boolean(b.loggedSickRed ?? false),
    loggedSalty: Boolean(b.loggedSalty ?? false),
    loggedSearchThirst: Boolean(b.loggedSearchThirst ?? false),
    loggedSearchHunger: Boolean(b.loggedSearchHunger ?? false),
    loggedSmokeDiscover: Boolean(b.loggedSmokeDiscover ?? false),
    fireSeenUpClose: Boolean(b.fireSeenUpClose ?? false),
    craftAccHours: num(b.craftAccHours ?? 0, 'brain.craftAccHours'),
    emptyBushes: Array.isArray(b.emptyBushes) ? (b.emptyBushes as string[]) : [],
    lastWasBushEmpty: Boolean(b.lastWasBushEmpty ?? false),
    day1Ring: num(b.day1Ring ?? 0, 'brain.day1Ring'),
    craftDay: num(b.craftDay ?? 1, 'brain.craftDay'),
    combineAttemptsToday: num(
      b.combineAttemptsToday ?? 0,
      'brain.combineAttemptsToday',
    ),
    swapCooldownHours: num(b.swapCooldownHours ?? 0, 'brain.swapCooldownHours'),
    seekItem: (b.seekItem as BrainSave['seekItem']) ?? null,
    exploreHeading: num(b.exploreHeading ?? 0, 'brain.exploreHeading'),
    exploreLegLeft: num(b.exploreLegLeft ?? 0, 'brain.exploreLegLeft'),
    explorePauseLeft: num(b.explorePauseLeft ?? 0, 'brain.explorePauseLeft'),
    exploreGoal: (b.exploreGoal as BrainSave['exploreGoal']) ?? null,
    exploreLastStep: (b.exploreLastStep as BrainSave['exploreLastStep']) ?? null,
    wonderSpring: (b.wonderSpring as BrainSave['wonderSpring']) ?? null,
    wonderPhase: (b.wonderPhase as BrainSave['wonderPhase']) ?? null,
    wonderObserveLeft: num(b.wonderObserveLeft ?? 0, 'brain.wonderObserveLeft'),
    wonderedSprings: Array.isArray(b.wonderedSprings)
      ? (b.wonderedSprings as string[])
      : [],
    confuseLeft: num(b.confuseLeft ?? 0, 'brain.confuseLeft'),
    pendingLogs: Array.isArray(b.pendingLogs) ? (b.pendingLogs as string[]) : [],
    pendingFloats: Array.isArray(b.pendingFloats)
      ? (b.pendingFloats as BrainSave['pendingFloats'])
      : [],
    lastDecision: (b.lastDecision as BrainSave['lastDecision']) ?? {
      urgency: 'none',
      detail: 'idle',
    },
    rngState: num(
      b.rngState ?? defaultBrainRngState(seed),
      'brain.rngState',
    ),
  };
}

function migrateGodPing(raw: unknown): GodPingSave {
  if (!raw || typeof raw !== 'object') return emptyGodPingSave();
  const g = raw as Record<string, unknown>;
  if (!Array.isArray(g.pending)) return emptyGodPingSave();
  return {
    pending: g.pending.map((p) => {
      const row = p as Record<string, unknown>;
      return {
        x: num(row.x, 'godPing.x'),
        y: num(row.y, 'godPing.y'),
        queuedAtHour: num(row.queuedAtHour, 'godPing.queuedAtHour'),
      };
    }),
  };
}

function migrateGodEmpty(raw: unknown): GodEmptySave {
  if (!raw || typeof raw !== 'object') return emptyGodEmptySave();
  const g = raw as Record<string, unknown>;
  if (!Array.isArray(g.pending)) return emptyGodEmptySave();
  return {
    pending: g.pending.map((p) => {
      const row = p as Record<string, unknown>;
      return {
        queuedAtHour: num(row.queuedAtHour, 'godEmpty.queuedAtHour'),
      };
    }),
  };
}

function defaultBrainRngState(seed: number): number {
  const r = createRng(seed ^ 0xc0ffee11);
  r(); // Brain ctor consumes one sample for exploreHeading.
  return r.getState();
}

function migrateWeather(
  w: Record<string, unknown>,
  seed: number,
): WeatherSave {
  return {
    dayRolled: num(w.dayRolled ?? 0, 'weather.dayRolled'),
    stormStart: num(w.stormStart ?? -1, 'weather.stormStart'),
    stormEnd: num(w.stormEnd ?? -1, 'weather.stormEnd'),
    strikes: Array.isArray(w.strikes)
      ? (w.strikes as WeatherSave['strikes'])
      : [],
    strikeCursor: num(w.strikeCursor ?? 0, 'weather.strikeCursor'),
    rngState: num(w.rngState ?? (seed ^ 0xa7f11e11), 'weather.rngState'),
  };
}

function validateGrids(state: GameState): void {
  const n = state.world.tiles?.length;
  if (!n || !Array.isArray(state.world.tiles[0])) {
    throw new Error('Save missing world.tiles');
  }
  if (state.world.known?.length !== n) throw new Error('Save world.known size mismatch');
  if (state.world.hasBerries?.length !== n) {
    throw new Error('Save world.hasBerries size mismatch');
  }
  // Fill missing timer grids for older saves.
  const fill = (grid: number[][] | undefined, fillVal: number): number[][] => {
    if (grid && grid.length === n) return grid;
    return Array.from({ length: n }, (_, y) =>
      Array.from({ length: state.world.tiles[y]!.length }, () => fillVal),
    );
  };
  state.world.regrowAt = fill(state.world.regrowAt, -1);
  state.world.fireStartedAt = fill(state.world.fireStartedAt, -1);
  state.world.fireDuration = fill(state.world.fireDuration, 0);
  state.world.fireRainHours = fill(state.world.fireRainHours, 0);
}

function requireObj(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== 'object') throw new Error(`Save missing ${name}`);
  return v as Record<string, unknown>;
}

function num(v: unknown, name: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Save field ${name} is not a number`);
  return n;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
