/** Isometric helpers for 2:1 diamond tiles (64×32). */

export const TILE_W = 64;
export const TILE_H = 32;

/** Physical scale: one tile edge is 2 metres. */
export const TILE_METERS = 2;

/** Walking speed (m/s) → ~1.43s per tile at 1×. */
export const WALK_SPEED_MPS = 1.4;
export const TILE_WALK_SECONDS = TILE_METERS / WALK_SPEED_MPS;
export const TILE_WALK_MS = TILE_WALK_SECONDS * 1000;

/**
 * World clock: 1 in-game hour = 1 real minute at 1×.
 * So 1 real second at 1× = 1/60 in-game hours.
 */
export const REAL_SECONDS_PER_GAME_HOUR = 60;

export type GridPos = { x: number; y: number };
export type ScreenPos = { x: number; y: number };

/** Grid (col, row) → screen pixel at tile top-center origin. */
export function gridToScreen(col: number, row: number): ScreenPos {
  return {
    x: (col - row) * (TILE_W / 2),
    y: (col + row) * (TILE_H / 2),
  };
}

/** Screen pixel → fractional grid (col, row). */
export function screenToGrid(sx: number, sy: number): GridPos {
  const halfW = TILE_W / 2;
  const halfH = TILE_H / 2;
  return {
    x: (sx / halfW + sy / halfH) / 2,
    y: (sy / halfH - sx / halfW) / 2,
  };
}

/** Manhattan distance on the grid. */
export function manhattan(a: GridPos, b: GridPos): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Four-neighbour offsets (orthogonal walks on the iso grid). */
export const ORTHO: readonly GridPos[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/** Draw a filled isometric diamond into a Graphics-like path builder. */
export function diamondPath(
  g: { moveTo(x: number, y: number): unknown; lineTo(x: number, y: number): unknown; closePath(): unknown },
  cx: number,
  cy: number,
  w = TILE_W,
  h = TILE_H,
): void {
  const hw = w / 2;
  const hh = h / 2;
  g.moveTo(cx, cy - hh);
  g.lineTo(cx + hw, cy);
  g.lineTo(cx, cy + hh);
  g.lineTo(cx - hw, cy);
  g.closePath();
}

/** Convert real milliseconds (already speed-scaled) → in-game hours. */
export function realMsToGameHours(ms: number): number {
  return ms / 1000 / REAL_SECONDS_PER_GAME_HOUR;
}

/** Fixed sim step: 1 in-game minute. */
export const GAME_MINUTE_HOURS = 1 / 60;

/**
 * Fraction of one tile walked per game-minute step at normal speed.
 * At 1×, 1 game minute ≈ 1 real second, so this matches TILE_WALK_SECONDS.
 */
export const WALK_PER_GAME_MINUTE = 1 / TILE_WALK_SECONDS;

/** Format absolute game hours as "Day N HH:MM". Starts at Day 1 00:00. */
export function formatGameClock(gameHours: number): string {
  const totalMinutes = Math.floor(gameHours * 60);
  const day = Math.floor(totalMinutes / (24 * 60)) + 1;
  const minutesInDay = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
  const hh = Math.floor(minutesInDay / 60);
  const mm = minutesInDay % 60;
  return `Day ${day} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
