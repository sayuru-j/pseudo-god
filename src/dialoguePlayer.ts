/**
 * Sequential story / character dialogue: on-screen line + optional MP3.
 * Real-time queue (independent of sim speed). Clips play through
 * {@link gameAudio} (Web Audio) so mute/volume and unlock apply.
 */

import { gameAudio } from './audio';

export interface DialogueLine {
  text: string;
  /** Public URL, e.g. `/dialogues/who%20am%20I.mp3`. */
  audio?: string;
}

export type DialoguePresent = (text: string) => void;
export type DialogueClear = () => void;
/** Fired when the queue drains after the last line (not on cancel). */
export type DialogueIdle = () => void;

const GAP_MS = 450;
/** Pause before the first line of a new queue (story open). */
const START_DELAY_MS = 2200;
/** If audio never ends, advance after this (ms). */
const AUDIO_FALLBACK_MS = 14_000;

/** No-audio lines: roughly reading pace + minimum hold. */
function holdMsForText(text: string): number {
  return Math.min(8000, Math.max(2200, 400 + text.length * 55));
}

function toPublicUrl(audio: string): string {
  const raw = audio.trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  // Encode each path segment so spaces / ellipses in filenames work.
  const path = raw.startsWith('/') ? raw.slice(1) : raw;
  return (
    '/' +
    path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')
  );
}

export class DialoguePlayer {
  private readonly queue: DialogueLine[] = [];
  private playing = false;
  private generation = 0;
  /** Next pump should wait {@link START_DELAY_MS} before the first line. */
  private pendingStartDelay = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private present: DialoguePresent;
  private clear: DialogueClear;
  private onIdle: DialogueIdle | null = null;

  constructor(present: DialoguePresent, clear: DialogueClear) {
    this.present = present;
    this.clear = clear;
  }

  setOnIdle(cb: DialogueIdle | null): void {
    this.onIdle = cb;
  }

  get busy(): boolean {
    return this.playing || this.queue.length > 0;
  }

  enqueue(line: DialogueLine): void {
    const text = line.text.trim();
    if (!text) return;
    this.queue.push({
      text,
      audio: line.audio?.trim() ? toPublicUrl(line.audio) : undefined,
    });
    if (!this.playing) void this.pump();
  }

  enqueueMany(lines: readonly DialogueLine[]): void {
    for (const line of lines) this.enqueue(line);
  }

  /** Stop current + queued lines (leaving a story, mute, Esc, etc.). */
  cancel(): void {
    this.generation += 1;
    this.queue.length = 0;
    this.clearTimer();
    gameAudio.stopDialogueClip();
    this.playing = false;
    this.pendingStartDelay = true;
    this.clear();
  }

  /** Volume/mute live on the Web Audio master — nothing extra to sync. */
  syncAudioPrefs(): void {
    /* master gain already applies */
  }

  private async pump(): Promise<void> {
    if (this.playing) return;
    const next = this.queue.shift();
    if (!next) {
      this.clear();
      return;
    }
    const gen = this.generation;
    this.playing = true;

    if (this.pendingStartDelay) {
      this.pendingStartDelay = false;
      await this.wait(START_DELAY_MS);
      if (gen !== this.generation) return;
    }

    this.present(next.text);
    await gameAudio.unlock();
    if (gen !== this.generation) return;

    try {
      if (next.audio && !gameAudio.muted) {
        await this.playAudio(next.audio, gen);
      } else {
        await this.wait(holdMsForText(next.text));
      }
    } finally {
      if (gen === this.generation) {
        gameAudio.stopDialogueClip();
        this.clearTimer();
        this.playing = false;
      }
    }

    if (gen !== this.generation) return;

    if (this.queue.length > 0) {
      await this.wait(GAP_MS);
      if (gen !== this.generation) return;
      void this.pump();
    } else {
      this.clear();
      this.onIdle?.();
    }
  }

  private async playAudio(url: string, gen: number): Promise<void> {
    let finished = false;
    const fallback = new Promise<void>((resolve) => {
      this.clearTimer();
      this.timer = setTimeout(() => {
        finished = true;
        resolve();
      }, AUDIO_FALLBACK_MS);
    });

    try {
      await Promise.race([
        gameAudio.playDialogueUrl(url).then(() => {
          if (!finished) {
            this.clearTimer();
          }
        }),
        fallback,
      ]);
    } catch (err) {
      console.warn('[dialogue]', url, err);
      if (gen === this.generation) await this.wait(2800);
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.clearTimer();
      this.timer = setTimeout(resolve, ms);
    });
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
