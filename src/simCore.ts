import { Brain } from './brain';
import {
  applyDueGodEmpties,
  type PendingGodEmpty,
} from './godEmpty';
import {
  applyDueGodPings,
  type PendingGodPing,
} from './godPing';
import {
  formatGameClock,
  type GridPos,
  GAME_MINUTE_HOURS,
  WALK_PER_GAME_MINUTE,
} from './iso';
import { Man } from './man';
import { readDebugGodFlag, readDebugPingFlag } from './urlFlags';
import { Weather } from './weather';
import { World, type CustomWorldMap, type TileType } from './world';

/** Start mid-morning — full day lighting (progress 0.917 → past dawn→day at 0.9). */
export const START_GAME_HOURS = 10;

export interface SimCore {
  world: World;
  man: Man;
  brain: Brain;
  weather: Weather;
  seed: number;
  gameHours: number;
  diedLogged: boolean;
  seenTypes: Set<TileType>;
  /** God pings waiting for the next sim minute (deterministic with seed). */
  pendingGodPings: PendingGodPing[];
  /** God empty-inventory actions waiting for the next sim minute. */
  pendingGodEmpties: PendingGodEmpty[];
  episode?: DirectedEpisode;
}

export interface DirectedEpisode {
  warmth: number;
  health: number;
  quiet: boolean;
  ended: boolean;
  step(sim: SimCore): SimStepResult;
}

export interface SimStepEvent {
  kind:
    | 'lightning'
    | 'log'
    | 'discovery'
    | 'ash'
    | 'godPing'
    | 'godEmpty'
    | 'godStrike'
    | 'episodeCue'
    | 'say';
  atHour?: number;
  message?: string;
  type?: TileType;
  x?: number;
  y?: number;
  label?: string;
  /** Dialogue line text (`kind: "say"`). */
  text?: string;
  /** Optional public clip for dialogue or a staged sound effect. */
  audio?: string;
  /** Optional man animation key for this line. */
  anim?: string;
  /** How long that anim runs for this line (ms). */
  animForMs?: number;
  /** Repeat the clip for `animForMs` when true; once+hold when false. */
  animLoop?: boolean;
  /** Delay after anim starts before toast/audio (ms). */
  waitUntilDialogueSaysMs?: number;
  /** Rest after this line before the next (ms). */
  pauseAfterMs?: number;
}

export function createSimCore(
  seed: number,
  customMap?: CustomWorldMap,
  opts?: { startHours?: number },
): SimCore {
  const world = new World(seed >>> 0, customMap);
  if (customMap && !world.isWalkable(world.spawn.x, world.spawn.y)) {
    throw new Error(
      `Start tile (${world.spawn.x},${world.spawn.y}) is not walkable after map setup`,
    );
  }
  const startHours =
    typeof opts?.startHours === 'number' && Number.isFinite(opts.startHours)
      ? opts.startHours
      : START_GAME_HOURS;
  const man = new Man(world.findSpawn());
  const brain = new Brain(world.seed);
  const weather = new Weather(world.seed);
  const sim: SimCore = {
    world,
    man,
    brain,
    weather,
    seed: world.seed,
    gameHours: startHours,
    diedLogged: false,
    seenTypes: new Set(),
    pendingGodPings: [],
    pendingGodEmpties: [],
  };
  world.advanceTime(sim.gameHours, false);
  weather.tick(sim.gameHours, world);
  return sim;
}

/** Initial vision reveal at spawn (no UI). */
export function revealStartCore(sim: SimCore): SimStepEvent[] {
  return applyDiscoveries(sim, sim.world.revealAround(sim.man.pos));
}

export interface SimStepResult {
  events: SimStepEvent[];
  tilesDirty: boolean;
}

/** Apply player queues, or an isolated batch of actions due on the Story clock. */
export function applyGodQueues(
  sim: SimCore,
  pings = sim.pendingGodPings,
  empties = sim.pendingGodEmpties,
  includeCurrentMinute = false,
): SimStepResult {
  const events: SimStepEvent[] = [];
  let tilesDirty = false;
  // God pings queued last frame apply on this tick (seed + queue → replay).
  for (const ping of applyDueGodPings(
    pings,
    sim.world,
    sim.man,
    sim.gameHours,
    includeCurrentMinute,
  )) {
    tilesDirty = true;
    events.push({
      kind: 'godPing',
      x: ping.x,
      y: ping.y,
    });
    if (readDebugPingFlag()) {
      console.info(
        `[godPing] applied tick=${sim.gameHours.toFixed(4)} tile=(${ping.x},${ping.y})`,
      );
    }
  }

  // God empty-inventory: wipe pack, then brain enters confusion.
  for (const empty of applyDueGodEmpties(
    empties,
    sim.man,
    sim.gameHours,
    includeCurrentMinute,
  )) {
    sim.brain.onInventoryEmptied(sim.man);
    events.push({
      kind: 'godEmpty',
      label: String(empty.cleared),
    });
    if (readDebugGodFlag()) {
      console.info(
        `[godEmpty] applied tick=${sim.gameHours.toFixed(4)} cleared=${empty.cleared}`,
      );
    }
  }

  return { events, tilesDirty };
}

/** Player strikes ignite trees. A directed strike may also land on empty ground. */
export function applyGodStrike(
  sim: SimCore,
  tile: GridPos,
  allowGround = false,
): SimStepResult {
  const { man, world } = sim;
  const { x, y } = tile;
  if (!world.inBounds(x, y) || (x === man.x && y === man.y) ||
      (man.moving && x === man.fromX && y === man.fromY)) {
    return { events: [], tilesDirty: false };
  }
  const ignited = world.igniteTree(x, y, sim.gameHours);
  if (!ignited && !(allowGround && world.isWalkable(x, y))) {
    return { events: [], tilesDirty: false };
  }
  const message = ignited ? 'The god struck a tree.' : `The god struck the ground at (${x}, ${y}).`;
  return { events: [{ kind: 'godStrike', x, y, message }], tilesDirty: ignited };
}

/**
 * One fixed in-game minute of pure simulation (no rendering).
 * Returns events for optional UI wiring.
 */
export function stepSimMinute(sim: SimCore): SimStepResult {
  if (sim.episode) return sim.episode.step(sim);
  const events: SimStepEvent[] = [];
  let tilesDirty = false;
  const beforeAction = sim.man.action;

  sim.gameHours += GAME_MINUTE_HOURS;
  const raining = sim.weather.isStorming(sim.gameHours);
  if (sim.world.advanceTime(sim.gameHours, raining)) tilesDirty = true;

  for (const strike of sim.weather.tick(sim.gameHours, sim.world)) {
    if (sim.world.igniteTree(strike.pos.x, strike.pos.y, sim.gameHours)) {
      tilesDirty = true;
      events.push({
        kind: 'lightning',
        message: 'Lightning struck a tree.',
        x: strike.pos.x,
        y: strike.pos.y,
      });
    }
  }

  const godActions = applyGodQueues(sim);
  if (godActions.tilesDirty) tilesDirty = true;
  events.push(...godActions.events);

  sim.man.tickCalendar(sim.gameHours);
  sim.brain.tickCraftDay(sim.man.calendarDay);

  const sleeping = sim.man.action === 'sleep';
  const torchAsh = sim.man.advanceNeeds(
    GAME_MINUTE_HOURS,
    sleeping,
    sim.gameHours,
  );
  if (torchAsh === 'ash') {
    events.push({
      kind: 'ash',
      message: 'Discovered ASH',
      x: sim.man.x,
      y: sim.man.y,
      label: 'ASH',
    });
  }
  sim.brain.noteIdleTime(sim.man, GAME_MINUTE_HOURS);

  if (!sim.man.alive) {
    flushLogs(sim, events);
    return { events, tilesDirty };
  }

  const wasMoving = sim.man.moving;
  if (wasMoving) {
    sim.man.advanceMove(WALK_PER_GAME_MINUTE * sim.man.walkSpeedFactor);
  }
  const midTile = sim.man.moving;
  if (wasMoving && !midTile) {
    const disc = revealAround(sim);
    if (disc.length) tilesDirty = true;
    events.push(...disc);
  }

  // Keep sight cache fresh before decide so currentSight matches this tile.
  if (!midTile) {
    sim.world.updateSight(sim.man.pos);
  }
  sim.brain.decide(sim.man, sim.world, {
    moveLocked: midTile,
    visible: sim.world.getVisibleTiles(),
  });
  flushLogs(sim, events);
  // Leave pendingFloats for the renderer; headless callers may discard.

  if (!midTile) {
    const disc = revealAround(sim);
    if (disc.length) tilesDirty = true;
    events.push(...disc);
  }

  if (
    sim.man.action === 'eat' ||
    sim.man.action === 'gather' ||
    sim.man.action === 'craft' ||
    beforeAction === 'gather' ||
    beforeAction === 'craft'
  ) {
    tilesDirty = true;
  }

  return { events, tilesDirty };
}

/** Run until absolute gameHours >= target (exclusive of overshoot past one minute). */
export function runSimUntil(sim: SimCore, targetHours: number): void {
  const maxSteps = Math.ceil((targetHours - sim.gameHours) * 60) + 10;
  let steps = 0;
  while (sim.gameHours + 1e-9 < targetHours && sim.man.alive && steps < maxSteps) {
    stepSimMinute(sim);
    sim.brain.takePendingFloats();
    steps += 1;
  }
}

export function clockLabel(sim: SimCore): string {
  return formatGameClock(sim.gameHours);
}

function revealAround(sim: SimCore): SimStepEvent[] {
  return applyDiscoveries(sim, sim.world.revealAround(sim.man.pos));
}

function applyDiscoveries(
  sim: SimCore,
  discovered: { x: number; y: number; type: TileType }[],
): SimStepEvent[] {
  const events: SimStepEvent[] = [];
  for (const d of discovered) {
    if (sim.seenTypes.has(d.type)) continue;
    sim.seenTypes.add(d.type);
    sim.man.gainIntelligence();
    if (d.type === 'burningTree') {
      events.push({
        kind: 'discovery',
        message: 'Discovered FIRE. Bright. Warm.',
        type: d.type,
        x: d.x,
        y: d.y,
        label: 'FIRE',
      });
    } else if (d.type === 'burntStump') {
      events.push({
        kind: 'discovery',
        message: 'Discovered ASH',
        type: d.type,
        x: d.x,
        y: d.y,
        label: 'ASH',
      });
    } else if (d.type === 'campfire') {
      events.push({
        kind: 'discovery',
        message: 'Discovered CAMPFIRE',
        type: d.type,
        x: d.x,
        y: d.y,
        label: 'CAMPFIRE',
      });
    } else {
      events.push({
        kind: 'discovery',
        type: d.type,
        x: d.x,
        y: d.y,
      });
    }
  }
  return events;
}

function flushLogs(sim: SimCore, events: SimStepEvent[]): void {
  for (const msg of sim.brain.takePendingLogs()) {
    events.push({ kind: msg.startsWith('Discovered ') ? 'discovery' : 'log', message: msg });
  }
  for (const phase of sim.brain.takePendingPingReactions()) {
    // label distinguishes VO cues from apply-time {x,y} and chronicle messages.
    events.push({ kind: 'godPing', label: phase });
  }
  for (const msg of sim.brain.takePendingGodSpringLogs()) {
    events.push({ kind: 'godPing', message: msg });
  }
  for (const msg of sim.brain.takePendingGodEmptyLogs()) {
    events.push({ kind: 'godEmpty', message: msg });
  }
}
