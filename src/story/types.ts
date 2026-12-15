import type { GridPos } from '../iso';
import type { TileType } from '../world';

/** Authoring format for `/stories/<name>/map.json`. */
export interface StoryMapJson {
  size: number;
  /** Man start tile `[x, y]`. */
  start: [number, number];
  /**
   * Optional story clock at tick 0, e.g. `"Day 1 02:00"`.
   * Defaults to Adventure mid-morning (`Day 1 10:00`).
   */
  startAt?: string;
  /** `size × size` grid of tile type strings (row-major, `tiles[y][x]`). */
  tiles: string[][];
}

export type StoryEventType = 'ping' | 'empty' | 'strike' | 'say';

export interface StoryThirstTrigger {
  thirstAbove: number;
}

/** Authoring format for `/stories/<name>/timeline.json` entries. */
export interface StoryTimelineEventJson {
  /** Minutes since story start (after that many sim minutes). */
  tick?: number;
  /** Fixed time on the story clock, e.g. "Day 2 05:00". */
  at?: string;
  type: StoryEventType;
  /** Required for ping and strike. */
  tile?: [number, number] | 'nearMan';
  /** Orthogonal tile distance for a nearMan target. */
  distance?: number;
  trigger?: StoryThirstTrigger;
  notBefore?: string;
  latest?: string;
  /** Spoken / toasted line (`type: "say"`). */
  text?: string;
  /** Optional clip under `/public`, e.g. `dialogues/who am I.mp3`. */
  audio?: string;
}

export interface StoryMap {
  size: number;
  start: GridPos;
  tiles: TileType[][];
  /** Absolute game hours at tick 0 (e.g. 2 = Day 1 02:00). */
  startHours: number;
}

export interface StoryTimelineEvent {
  tick: number;
  type: StoryEventType;
  tile?: GridPos;
  nearManDistance?: number;
  at?: string;
  trigger?: StoryThirstTrigger & { notBefore: string; latest: string; latestTick: number };
  /** Character line (`type: "say"`). */
  text?: string;
  /** Public audio path for the line. */
  audio?: string;
}

export interface LoadedStory {
  name: string;
  /** Stable seed for RNG / weather / brain (from name hash). */
  seed: number;
  /** Absolute game hours when the story clock starts. */
  startHours: number;
  map: StoryMap;
  timeline: StoryTimelineEvent[];
}

export class StoryLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoryLoadError';
  }
}
