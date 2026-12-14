import type { GridPos } from './iso';
import { createRng, type Rng } from './worldgen';
import type { World } from './world';

export interface StormStrike {
  atHour: number;
  pos: GridPos;
}

export interface WeatherSave {
  dayRolled: number;
  stormStart: number;
  stormEnd: number;
  strikes: StormStrike[];
  strikeCursor: number;
  rngState: number;
}

/**
 * Seeded daily storms (25% chance, 1–3 h) with 1–2 lightning strikes on trees.
 */
export class Weather {
  private readonly rng: Rng;
  private dayRolled = 0;
  private stormStart = -1;
  private stormEnd = -1;
  private strikes: StormStrike[] = [];
  private strikeCursor = 0;

  constructor(seed: number) {
    this.rng = createRng(seed ^ 0xa7f11e11);
  }

  captureSave(): WeatherSave {
    return {
      dayRolled: this.dayRolled,
      stormStart: this.stormStart,
      stormEnd: this.stormEnd,
      strikes: this.strikes.map((s) => ({
        atHour: s.atHour,
        pos: { x: s.pos.x, y: s.pos.y },
      })),
      strikeCursor: this.strikeCursor,
      rngState: this.rng.getState(),
    };
  }

  restoreSave(data: WeatherSave): void {
    this.dayRolled = data.dayRolled;
    this.stormStart = data.stormStart;
    this.stormEnd = data.stormEnd;
    this.strikes = data.strikes.map((s) => ({
      atHour: s.atHour,
      pos: { x: s.pos.x, y: s.pos.y },
    }));
    this.strikeCursor = data.strikeCursor;
    this.rng.setState(data.rngState);
  }

  /** Call each sim step; returns strikes that fire this step. */
  tick(gameHours: number, world: World): StormStrike[] {
    const day = Math.floor(gameHours / 24) + 1;
    while (this.dayRolled < day) {
      this.dayRolled += 1;
      this.rollDay(this.dayRolled, world);
    }

    const fired: StormStrike[] = [];
    while (
      this.strikeCursor < this.strikes.length &&
      this.strikes[this.strikeCursor]!.atHour <= gameHours
    ) {
      fired.push(this.strikes[this.strikeCursor]!);
      this.strikeCursor += 1;
    }
    return fired;
  }

  isStorming(gameHours: number): boolean {
    return gameHours >= this.stormStart && gameHours < this.stormEnd;
  }

  private rollDay(day: number, world: World): void {
    if (this.rng() >= 0.25) return;

    const dayStart = (day - 1) * 24;
    const startOffset = this.rng() * 21;
    const duration = 1 + Math.floor(this.rng() * 3); // 1–3 h
    const start = dayStart + startOffset;
    const end = start + duration;

    if (start < this.stormEnd) {
      this.stormEnd = Math.max(this.stormEnd, end);
    } else {
      this.stormStart = start;
      this.stormEnd = end;
    }

    const strikeCount = 1 + (this.rng() < 0.5 ? 1 : 0); // 1–2
    for (let i = 0; i < strikeCount; i++) {
      const t = start + this.rng() * Math.max(0.05, duration);
      const tree = world.randomTree();
      if (!tree) continue;
      this.strikes.push({ atHour: t, pos: { x: tree.x, y: tree.y } });
    }
    this.strikes.sort((a, b) => a.atHour - b.atHour);
  }
}
