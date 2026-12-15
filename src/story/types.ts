import type { GridPos } from '../iso';
import type { TileType } from '../world';

/** Authoring format for `/stories/<name>/map.json`. */
export interface StoryMapJson {
  size: number;
  /** Man start tile `[x, y]`. */
  start: [number, number];
  /** `size × size` grid of tile type strings (row-major, `tiles[y][x]`). */
  tiles: string[][];
}

export type StoryEventType = 'ping' | 'empty';

/** Authoring format for `/stories/<name>/timeline.json` entries. */
export interface StoryTimelineEventJson {
  /** Minutes since story start (after that many sim minutes). */
  tick: number;
  type: StoryEventType;
  /** Required for `ping`: target tile `[x, y]`. */
  tile?: [number, number];
}

export interface StoryMap {
  size: number;
  start: GridPos;
  tiles: TileType[][];
}

export interface StoryTimelineEvent {
  tick: number;
  type: StoryEventType;
  tile?: GridPos;
}

export interface LoadedStory {
  name: string;
  /** Stable seed for RNG / weather / brain (from name hash). */
  seed: number;
  map: StoryMap;
  timeline: StoryTimelineEvent[];
}

export class StoryLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoryLoadError';
  }
}
