import type { GridPos } from './iso';
import { GAME_MINUTE_HOURS } from './iso';
import type { Man } from './man';
import type { World } from './world';

/** Queued god ping — applied on the next sim minute after `queuedAtHour`. */
export interface PendingGodPing {
  x: number;
  y: number;
  /** Absolute game-hours when the click was accepted. */
  queuedAtHour: number;
}

export interface GodPingSave {
  pending: PendingGodPing[];
}

export function emptyGodPingSave(): GodPingSave {
  return { pending: [] };
}

export function captureGodPingSave(pending: readonly PendingGodPing[]): GodPingSave {
  return {
    pending: pending.map((p) => ({
      x: p.x,
      y: p.y,
      queuedAtHour: p.queuedAtHour,
    })),
  };
}

export function restoreGodPingSave(data: GodPingSave | null | undefined): PendingGodPing[] {
  if (!data || !Array.isArray(data.pending)) return [];
  return data.pending.map((p) => ({
    x: Number(p.x),
    y: Number(p.y),
    queuedAtHour: Number(p.queuedAtHour),
  }));
}

/**
 * Walkable ground the god may turn into a spring.
 * Rejects water, rocks, trees/stone, and the man's current tile.
 */
export function canQueueGodPing(
  world: World,
  man: Man,
  x: number,
  y: number,
): boolean {
  if (!world.inBounds(x, y)) return false;
  if (x === man.x && y === man.y) return false;
  if (man.moving && x === man.fromX && y === man.fromY) return false;
  if (!world.isWalkable(x, y)) return false;
  if (world.isGodSpring(x, y)) return false;
  return true;
}

/** Schedule a ping for the next sim tick (deterministic with seed + queue). */
export function queueGodPing(
  pending: PendingGodPing[],
  world: World,
  man: Man,
  x: number,
  y: number,
  gameHours: number,
): boolean {
  if (!canQueueGodPing(world, man, x, y)) return false;
  // Avoid duplicate pending on the same tile.
  if (pending.some((p) => p.x === x && p.y === y)) return false;
  pending.push({ x, y, queuedAtHour: gameHours });
  // Stable order for identical multi-ping frames.
  pending.sort(
    (a, b) =>
      a.queuedAtHour - b.queuedAtHour || a.y - b.y || a.x - b.x,
  );
  return true;
}

export interface AppliedGodPing {
  x: number;
  y: number;
  atHour: number;
}

/**
 * Apply queued pings and return the springs placed. An isolated Story queue
 * can include actions scheduled for the current minute.
 */
export function applyDueGodPings(
  pending: PendingGodPing[],
  world: World,
  man: Man,
  gameHours: number,
  includeCurrentMinute = false,
): AppliedGodPing[] {
  const applied: AppliedGodPing[] = [];
  const keep: PendingGodPing[] = [];
  const cutoff = includeCurrentMinute ? gameHours : gameHours - GAME_MINUTE_HOURS;
  for (const ping of pending) {
    if (ping.queuedAtHour > cutoff + 1e-9) {
      keep.push(ping);
      continue;
    }
    if (!canQueueGodPing(world, man, ping.x, ping.y)) {
      // Tile became invalid (man moved onto it, etc.) — drop.
      continue;
    }
    world.updateSight(man.pos);
    const visible = world.isVisible(ping.x, ping.y);
    if (!world.placeGodSpring(ping.x, ping.y, { revealIfVisible: visible })) {
      continue;
    }
    applied.push({ x: ping.x, y: ping.y, atHour: gameHours });
  }
  pending.length = 0;
  pending.push(...keep);
  return applied;
}

export function springKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function parseSpringKey(key: string): GridPos | null {
  const i = key.indexOf(',');
  if (i < 0) return null;
  const x = Number(key.slice(0, i));
  const y = Number(key.slice(i + 1));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}
