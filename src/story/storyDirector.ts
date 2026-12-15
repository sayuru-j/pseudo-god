import { queueGodEmpty, type PendingGodEmpty } from '../godEmpty';
import { queueGodPing, type PendingGodPing } from '../godPing';
import type { GridPos } from '../iso';
import {
  applyGodQueues,
  applyGodStrike,
  START_GAME_HOURS,
  type SimCore,
  type SimStepEvent,
  type SimStepResult,
} from '../simCore';
import type { StoryTimelineEvent } from './types';

/** Resolve authored Story actions against the live world and the man's sight. */
export class StoryDirector {
  private readonly events: readonly StoryTimelineEvent[];
  private readonly startHours: number;
  private next = 0;
  private minutes = 0;
  private waiting: StoryTimelineEvent[] = [];

  constructor(
    events: readonly StoryTimelineEvent[],
    startHours: number = START_GAME_HOURS,
  ) {
    this.events = events;
    this.startHours = startHours;
  }

  onStart(sim: SimCore): SimStepResult {
    return this.fireDue(sim);
  }

  afterSimMinute(sim: SimCore): SimStepResult {
    this.minutes += 1;
    return this.fireDue(sim);
  }

  private fireDue(sim: SimCore): SimStepResult {
    while (this.next < this.events.length && this.events[this.next]!.tick <= this.minutes) {
      this.waiting.push(this.events[this.next++]!);
    }
    const result: SimStepResult = { events: [], tilesDirty: false };
    this.waiting = this.waiting.filter((event) => {
      const atHour = this.startHours + this.minutes / 60;
      if (event.type === 'say') {
        result.events.push({
          kind: 'say',
          atHour,
          text: event.text,
          audio: event.audio,
          anim: event.anim,
          animForMs: event.animForMs,
          animLoop: event.animLoop,
          waitUntilDialogueSaysMs: event.waitUntilDialogueSaysMs,
          pauseAfterMs: event.pauseAfterMs,
          message: event.text,
        });
        return false;
      }

      const { trigger } = event;
      const canWait = trigger !== undefined && this.minutes < trigger.latestTick;
      if (canWait && sim.man.thirst / 100 <= trigger.thirstAbove) return true;

      const tile = event.nearManDistance === undefined
        ? event.tile
        : findNearbyTile(sim, event.nearManDistance);
      if (event.type !== 'empty' && !tile) {
        if (canWait) return true;
        result.events.push({
          kind: 'log',
          atHour,
          message: `The god could not find a visible tile for the ${event.type}.`,
        });
        return false;
      }

      // Old tick-based pings and empties still apply on the next sim minute.
      if (!event.at && !event.trigger && event.nearManDistance === undefined && event.type !== 'strike') {
        if (event.type === 'ping' && tile) {
          queueGodPing(sim.pendingGodPings, sim.world, sim.man, tile.x, tile.y, sim.gameHours);
        } else {
          queueGodEmpty(sim.pendingGodEmpties, sim.man, sim.gameHours);
        }
        return false;
      }

      const applied = applyStoryAction(sim, event, tile);
      for (const action of applied.events) result.events.push({ ...action, atHour });
      result.tilesDirty ||= applied.tilesDirty;
      return false;
    });
    return result;
  }
}

function findNearbyTile(sim: SimCore, distance: number): GridPos | undefined {
  const { man, world } = sim;
  world.updateSight(man.pos);
  const forwardX = man.x - man.fromX;
  const forwardY = man.y - man.fromY;
  let best: GridPos | undefined;
  let bestAlignment = -Infinity;
  for (const tile of world.getVisibleTiles()) {
    const dx = tile.x - man.x;
    const dy = tile.y - man.y;
    if (Math.abs(dx) + Math.abs(dy) !== distance) continue;
    if (man.moving && tile.x === man.fromX && tile.y === man.fromY) continue;
    const type = world.get(tile.x, tile.y);
    if ((type !== 'grass' && type !== 'sand') || !world.isWalkable(tile.x, tile.y)) continue;
    const alignment = (forwardX * dx + forwardY * dy) / Math.hypot(dx, dy);
    if (alignment <= bestAlignment) continue;
    best = tile;
    bestAlignment = alignment;
  }
  return best;
}

function applyStoryAction(
  sim: SimCore,
  event: StoryTimelineEvent,
  tile: GridPos | undefined,
): SimStepResult {
  if (event.type === 'strike' && tile) {
    const applied = applyGodStrike(sim, tile, true);
    if (!applied.events.length) {
      applied.events.push({ kind: 'godStrike', message: 'The god could not strike the target tile.' });
    }
    return applied;
  }

  const pings: PendingGodPing[] = [];
  const empties: PendingGodEmpty[] = [];
  if (event.type === 'ping' && tile) {
    queueGodPing(pings, sim.world, sim.man, tile.x, tile.y, sim.gameHours);
  } else {
    queueGodEmpty(empties, sim.man, sim.gameHours);
  }
  const applied = applyGodQueues(sim, pings, empties, true);
  const [action] = applied.events;
  if (action?.kind === 'godPing') {
    action.message = `The god made a spring at (${action.x}, ${action.y}).`;
  } else if (action?.kind === 'godEmpty') {
    action.message = 'The god emptied his inventory.';
  } else {
    const missed: SimStepEvent = event.type === 'empty'
      ? { kind: 'godEmpty', message: 'The god found his inventory empty.' }
      : { kind: 'godPing', message: 'The god could not make a spring at the target tile.' };
    applied.events.push(missed);
  }
  return applied;
}
