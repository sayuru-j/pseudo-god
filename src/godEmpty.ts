import { GAME_MINUTE_HOURS } from './iso';
import type { Man } from './man';

/** Queued god empty-inventory — applied on the next sim minute after `queuedAtHour`. */
export interface PendingGodEmpty {
  /** Absolute game-hours when the action was accepted. */
  queuedAtHour: number;
}

export interface GodEmptySave {
  pending: PendingGodEmpty[];
}

export function emptyGodEmptySave(): GodEmptySave {
  return { pending: [] };
}

export function captureGodEmptySave(
  pending: readonly PendingGodEmpty[],
): GodEmptySave {
  return {
    pending: pending.map((p) => ({ queuedAtHour: p.queuedAtHour })),
  };
}

export function restoreGodEmptySave(
  data: GodEmptySave | null | undefined,
): PendingGodEmpty[] {
  if (!data || !Array.isArray(data.pending)) return [];
  return data.pending.map((p) => ({
    queuedAtHour: Number(p.queuedAtHour),
  }));
}

export function canQueueGodEmpty(
  man: Man,
  pending: readonly PendingGodEmpty[],
): boolean {
  if (man.inventory.length === 0) return false;
  if (pending.length > 0) return false;
  return true;
}

/** Schedule inventory wipe for the next sim tick. */
export function queueGodEmpty(
  pending: PendingGodEmpty[],
  man: Man,
  gameHours: number,
): boolean {
  if (!canQueueGodEmpty(man, pending)) return false;
  pending.push({ queuedAtHour: gameHours });
  return true;
}

export interface AppliedGodEmpty {
  atHour: number;
  cleared: number;
}

/**
 * Apply queued empties. An isolated Story queue can include actions
 * scheduled for the current minute.
 */
export function applyDueGodEmpties(
  pending: PendingGodEmpty[],
  man: Man,
  gameHours: number,
  includeCurrentMinute = false,
): AppliedGodEmpty[] {
  const applied: AppliedGodEmpty[] = [];
  const keep: PendingGodEmpty[] = [];
  const cutoff = includeCurrentMinute ? gameHours : gameHours - GAME_MINUTE_HOURS;
  for (const ev of pending) {
    if (ev.queuedAtHour > cutoff + 1e-9) {
      keep.push(ev);
      continue;
    }
    const cleared = man.clearInventory();
    if (cleared > 0) {
      applied.push({ atHour: gameHours, cleared });
    }
  }
  pending.length = 0;
  pending.push(...keep);
  return applied;
}
