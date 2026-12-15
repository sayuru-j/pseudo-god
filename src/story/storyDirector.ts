import { queueGodEmpty } from '../godEmpty';
import { queueGodPing } from '../godPing';
import type { SimCore } from '../simCore';
import type { StoryTimelineEvent } from './types';

/**
 * Fires timeline god events at matching sim minutes using the same queues as
 * player god actions. Does not drive the man — only enqueues ping/empty.
 */
export class StoryDirector {
  private readonly events: readonly StoryTimelineEvent[];
  private next = 0;
  private minutes = 0;

  constructor(events: readonly StoryTimelineEvent[]) {
    this.events = events;
  }

  /** Fire any `tick: 0` events at boot (before the first sim minute). */
  onStart(sim: SimCore): void {
    this.fireDue(sim, 0);
  }

  /** Call once after each completed `stepSimMinute`. */
  afterSimMinute(sim: SimCore): void {
    this.minutes += 1;
    this.fireDue(sim, this.minutes);
  }

  private fireDue(sim: SimCore, tick: number): void {
    while (this.next < this.events.length && this.events[this.next]!.tick === tick) {
      const ev = this.events[this.next]!;
      this.next += 1;
      if (ev.type === 'ping' && ev.tile) {
        queueGodPing(
          sim.pendingGodPings,
          sim.world,
          sim.man,
          ev.tile.x,
          ev.tile.y,
          sim.gameHours,
        );
      } else if (ev.type === 'empty') {
        queueGodEmpty(sim.pendingGodEmpties, sim.man, sim.gameHours);
      }
    }
  }
}
