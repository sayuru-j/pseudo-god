import { DEFAULT_GAP_MS, START_DELAY_MS, holdMsForText, type DialogueLine } from '../dialoguePlayer';
import type { Renderer3D } from '../render3d/Renderer3D';

/** Story animation beats on the encoded frame clock. The video has no VO track. */
export class CinematicDialogue {
  private readonly queue: DialogueLine[] = [];
  private readonly view: Renderer3D;
  private readonly fps: number;
  private remainingFrames = 0;
  private pendingStart = true;

  constructor(view: Renderer3D, fps: number) {
    this.view = view;
    this.fps = fps;
  }

  private frames(ms: number): number {
    return Math.ceil(ms * this.fps / 1000);
  }

  private beatFrames(line: DialogueLine): number {
    return this.frames(Math.max(line.animForMs ?? 0,
      (line.waitUntilDialogueSaysMs ?? 0) + holdMsForText(line.text)));
  }

  enqueue(line: DialogueLine): void {
    this.queue.push(line);
  }

  get pendingFrames(): number {
    return this.remainingFrames + this.queue.reduce((total, line, index) => total +
      this.beatFrames(line) + (index < this.queue.length - 1 ? this.frames(line.pauseAfterMs ?? DEFAULT_GAP_MS) : 0),
    this.pendingStart && this.queue.length ? this.frames(START_DELAY_MS) : 0);
  }

  /** Advance by one output frame. Returns true while simulation time is held. */
  step(): boolean {
    if (this.remainingFrames === 0 && this.queue.length > 0) {
      if (this.pendingStart) {
        this.pendingStart = false;
        this.remainingFrames = this.frames(START_DELAY_MS);
      } else {
        const line = this.queue.shift()!;
        this.view.presentDialogue(null, line.anim, line.animForMs, line.animLoop);
        this.remainingFrames = this.beatFrames(line);
        if (this.queue.length > 0) {
          this.remainingFrames += this.frames(line.pauseAfterMs ?? DEFAULT_GAP_MS);
        }
      }
    }
    if (this.remainingFrames > 0) {
      this.remainingFrames--;
      return true;
    }
    this.clear();
    return false;
  }

  clear(): void {
    if (!this.pendingStart || this.queue.length > 0) this.view.setForcedManAnim(null);
    this.queue.length = 0;
    this.pendingStart = true;
    this.remainingFrames = 0;
  }
}
