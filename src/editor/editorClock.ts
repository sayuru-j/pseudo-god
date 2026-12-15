import { formatGameClock } from '../iso';
import { START_GAME_HOURS } from '../simCore';

/** Story tick 0 = game clock at {@link START_GAME_HOURS} (Day 1 10:00). */
export function tickToGameHours(tick: number): number {
  return START_GAME_HOURS + tick / 60;
}

/** Display label for a timeline tick, e.g. `Day 1 10:20`. */
export function formatTimelineTick(tick: number): string {
  return formatGameClock(tickToGameHours(tick));
}

export interface TimelineClockParts {
  day: number;
  hours: number;
  minutes: number;
}

/** Split a tick into Day / HH / MM (same basis as {@link formatGameClock}). */
export function tickToClockParts(tick: number): TimelineClockParts {
  const totalMinutes = Math.floor(tickToGameHours(tick) * 60);
  const day = Math.floor(totalMinutes / (24 * 60)) + 1;
  const minutesInDay = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return {
    day,
    hours: Math.floor(minutesInDay / 60),
    minutes: minutesInDay % 60,
  };
}

/**
 * Convert Day N HH:MM back to a story tick (minutes since start).
 * Throws if the time is before the story start clock.
 */
export function clockPartsToTick(parts: TimelineClockParts): number {
  const day = Math.floor(parts.day);
  const hours = Math.floor(parts.hours);
  const minutes = Math.floor(parts.minutes);
  if (day < 1) throw new Error('Day must be ≥ 1');
  if (hours < 0 || hours > 23) throw new Error('Hours must be 0–23');
  if (minutes < 0 || minutes > 59) throw new Error('Minutes must be 0–59');
  const totalMinutes = (day - 1) * 24 * 60 + hours * 60 + minutes;
  const startMinutes = Math.floor(START_GAME_HOURS * 60);
  const tick = totalMinutes - startMinutes;
  if (tick < 0) {
    throw new Error(
      `Time is before story start (${formatGameClock(START_GAME_HOURS)})`,
    );
  }
  return tick;
}
