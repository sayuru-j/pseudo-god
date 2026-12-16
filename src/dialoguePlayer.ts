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
  /** Optional man mixer key for this line (`wakeLook`, `alertLook`, …). */
  anim?: string;
  /** How long the anim runs for this line (ms). Line waits for max(audio, anim). */
  animForMs?: number;
  /** Repeat the clip for `animForMs` when true; play once and hold when false. */
  animLoop?: boolean;
  /** Delay after anim starts before toast/audio (ms). */
  waitUntilDialogueSaysMs?: number;
  /**
   * Silence after this line before the next (ms).
   * Defaults to {@link DEFAULT_GAP_MS}; toast clears during the rest.
   */
  pauseAfterMs?: number;
}

export type DialoguePresent = (
  text: string | null,
  anim?: string,
  animForMs?: number,
  animLoop?: boolean,
) => void;
export type DialogueClear = () => void;
/** Fired when the queue drains after the last line (not on cancel). */
export type DialogueIdle = () => void;

/** Default rest between lines when `pauseAfterMs` is omitted. */
export const DEFAULT_GAP_MS = 1600;
/** Pause before the first line of a new queue (story open). */
export const START_DELAY_MS = 2200;
/** If audio never ends, advance after this (ms). */
const AUDIO_FALLBACK_MS = 14_000;

/** No-audio lines: roughly reading pace + minimum hold. */
export function holdMsForText(text: string): number {
  return Math.min(8000, Math.max(2200, 400 + text.length * 55));
}

function toPublicUrl(audio: string): string {
  const raw = audio.trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  // Encode each path segment so spaces / ellipses in filenames work.
  // Keep commas literal — Vite on Windows 404/SPA-falls-back on %2C.
  const path = raw.startsWith('/') ? raw.slice(1) : raw;
  return (
    '/' +
    path
      .split('/')
      .map((seg) => encodeURIComponent(seg).replace(/%2C/gi, ','))
      .join('/')
  );
}

function finiteMs(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

export class DialoguePlayer {
  private readonly queue: DialogueLine[] = [];
  private current: DialogueLine | null = null;
  private playing = false;
  private generation = 0;
  /** Next pump should wait {@link START_DELAY_MS} before the first line. */
  private pendingStartDelay = true;
  private releaseManVoice: (() => void) | null = null;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Esc / exit panel — wall-clock waits hold until resumed. */
  private frozen = false;
  private readonly freezeWaiters: Array<() => void> = [];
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

  /** Freeze line timers while the Esc panel is open (audio is suspended separately). */
  setFrozen(on: boolean): void {
    if (this.frozen === on) return;
    this.frozen = on;
    if (!on) {
      const waiters = this.freezeWaiters.splice(0);
      for (const resume of waiters) resume();
    }
  }

  enqueue(line: DialogueLine): void {
    const text = line.text.trim();
    if (!text) return;
    this.queue.push({
      text,
      audio: line.audio?.trim() ? toPublicUrl(line.audio) : undefined,
      anim: line.anim?.trim() || undefined,
      animForMs: finiteMs(line.animForMs),
      animLoop: typeof line.animLoop === 'boolean' ? line.animLoop : undefined,
      waitUntilDialogueSaysMs: finiteMs(line.waitUntilDialogueSaysMs),
      pauseAfterMs: finiteMs(line.pauseAfterMs),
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
    this.current = null;
    this.clearAllTimers();
    this.frozen = false;
    const waiters = this.freezeWaiters.splice(0);
    for (const resume of waiters) resume();
    gameAudio.stopDialogueClip();
    this.restoreManVoice();
    this.playing = false;
    this.pendingStartDelay = true;
    this.clear();
  }

  /** Replay an in-flight line from its visual cue, then run the queued beats. */
  takeForCapture(): DialogueLine[] {
    const lines = this.current ? [this.current, ...this.queue] : [...this.queue];
    this.cancel();
    return lines;
  }

  /** Volume/mute live on the Web Audio master — nothing extra to sync. */
  syncAudioPrefs(): void {
    /* master gain already applies */
  }

  private async pump(): Promise<void> {
    if (this.playing) return;
    const next = this.queue.shift();
    if (!next) {
      this.restoreManVoice();
      this.clear();
      return;
    }
    const gen = this.generation;
    this.playing = true;
    this.current = next;
    this.releaseManVoice ??= gameAudio.suppressManVoiceForDialogue();

    if (this.pendingStartDelay) {
      this.pendingStartDelay = false;
      await this.wait(START_DELAY_MS);
      if (gen !== this.generation) return;
    }

    await gameAudio.unlock();
    await this.waitWhileFrozen();
    if (gen !== this.generation) return;

    const sayDelay = next.waitUntilDialogueSaysMs ?? 0;
    const waits: Promise<void>[] = [];

    // Anim clock starts now (before any dialogue delay).
    if (next.animForMs !== undefined && next.animForMs > 0) {
      waits.push(this.wait(next.animForMs));
    }

    if (next.anim) {
      // text=null → start pose only; toast/audio come after the delay.
      this.present(null, next.anim, next.animForMs, next.animLoop);
    }

    try {
      if (sayDelay > 0) {
        await this.wait(sayDelay);
      }
      await this.waitWhileFrozen();
      if (gen !== this.generation) return;

      this.present(next.text, undefined, undefined, undefined);

      if (next.audio && !gameAudio.muted) {
        waits.push(this.playAudio(next.audio, gen));
      } else if (next.animForMs === undefined) {
        waits.push(this.wait(holdMsForText(next.text)));
      }
      if (waits.length === 0) {
        waits.push(this.wait(holdMsForText(next.text)));
      }
      await Promise.all(waits);
      await this.waitWhileFrozen();
    } finally {
      if (gen === this.generation) {
        gameAudio.stopDialogueClip();
        this.playing = false;
        this.current = null;
      }
    }

    if (gen !== this.generation) return;

    if (this.queue.length > 0) {
      // Drop the toast for the rest so the silence reads as a beat, not a hold.
      this.clear();
      const gap =
        next.pauseAfterMs !== undefined ? next.pauseAfterMs : DEFAULT_GAP_MS;
      if (gap > 0) {
        await this.wait(gap);
        if (gen !== this.generation) return;
      }
      void this.pump();
    } else {
      this.restoreManVoice();
      this.clear();
      this.onIdle?.();
    }
  }

  private restoreManVoice(): void {
    this.releaseManVoice?.();
    this.releaseManVoice = null;
  }

  private async playAudio(url: string, gen: number): Promise<void> {
    try {
      await Promise.race([
        gameAudio.playDialogueUrl(url),
        this.wait(AUDIO_FALLBACK_MS),
      ]);
    } catch (err) {
      console.warn('[dialogue]', url, err);
      if (gen === this.generation) await this.wait(2800);
    }
  }

  private async wait(ms: number): Promise<void> {
    let left = Math.max(0, ms);
    while (left > 0) {
      await this.waitWhileFrozen();
      const slice = Math.min(left, 40);
      await this.sleep(slice);
      // Time only counts while unfrozen (Esc holds the beat).
      if (!this.frozen) left -= slice;
    }
  }

  private waitWhileFrozen(): Promise<void> {
    if (!this.frozen) return Promise.resolve();
    return new Promise((resolve) => {
      this.freezeWaiters.push(resolve);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        this.pendingTimers.delete(id);
        resolve();
      }, ms);
      this.pendingTimers.add(id);
    });
  }

  private clearAllTimers(): void {
    for (const id of this.pendingTimers) clearTimeout(id);
    this.pendingTimers.clear();
  }
}
