import type { CineFps, CineMode, CineRecordOptions, CineResolution } from './types';

export interface CinematicPanelCallbacks {
  getSeed: () => number;
  onStart: (opts: CineRecordOptions) => void;
  onCancel: () => void;
}

/**
 * Floating recorder panel (toggled with R).
 * Not drawn into the WebGL/WebGPU canvas — safe during offline encode.
 */
export class CinematicPanel {
  readonly root: HTMLElement;
  private readonly modeEl: HTMLSelectElement;
  private readonly fpsEl: HTMLSelectElement;
  private readonly resEl: HTMLSelectElement;
  private readonly durEl: HTMLInputElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly progressEl: HTMLProgressElement;
  private readonly statusEl: HTMLElement;
  private readonly callbacks: CinematicPanelCallbacks;
  private open = false;
  private recording = false;

  constructor(parent: HTMLElement, callbacks: CinematicPanelCallbacks) {
    this.callbacks = callbacks;
    this.root = document.createElement('div');
    this.root.id = 'cine-panel';
    this.root.hidden = true;
    this.root.innerHTML = `
      <header class="cine-head">
        <strong>Cinematic Recorder</strong>
        <button type="button" data-cine-close title="Close (R)">✕</button>
      </header>
      <div class="cine-grid">
        <label>Mode
          <select data-cine-mode>
            <option value="cinematic">Cinematic</option>
            <option value="still">Still</option>
          </select>
        </label>
        <label>FPS
          <select data-cine-fps>
            <option value="60" selected>60</option>
            <option value="120">120</option>
            <option value="144">144</option>
          </select>
        </label>
        <label>Resolution
          <select data-cine-res>
            <option value="1080p" selected>1080p (1920×1080)</option>
            <option value="2k">2K (2560×1440)</option>
            <option value="4k">4K (3840×2160)</option>
          </select>
        </label>
        <label>Duration (s)
          <input type="number" data-cine-dur min="1" max="120" step="1" value="10" />
        </label>
      </div>
      <div class="cine-actions">
        <button type="button" data-cine-start>Start</button>
        <button type="button" data-cine-cancel disabled>Cancel</button>
      </div>
      <progress data-cine-progress max="1" value="0"></progress>
      <p class="cine-status" data-cine-status>Ready</p>
    `;
    parent.appendChild(this.root);

    this.modeEl = this.root.querySelector('[data-cine-mode]')!;
    this.fpsEl = this.root.querySelector('[data-cine-fps]')!;
    this.resEl = this.root.querySelector('[data-cine-res]')!;
    this.durEl = this.root.querySelector('[data-cine-dur]')!;
    this.startBtn = this.root.querySelector('[data-cine-start]')!;
    this.cancelBtn = this.root.querySelector('[data-cine-cancel]')!;
    this.progressEl = this.root.querySelector('[data-cine-progress]')!;
    this.statusEl = this.root.querySelector('[data-cine-status]')!;

    this.modeEl.addEventListener('change', () => this.syncModeFields());
    this.root.querySelector('[data-cine-close]')!.addEventListener('click', () => {
      if (!this.recording) this.setOpen(false);
    });
    this.startBtn.addEventListener('click', () => this.emitStart());
    this.cancelBtn.addEventListener('click', () => this.callbacks.onCancel());
    this.syncModeFields();
  }

  isOpen(): boolean {
    return this.open;
  }

  isRecording(): boolean {
    return this.recording;
  }

  setOpen(on: boolean): void {
    if (this.recording && !on) return;
    this.open = on;
    this.root.hidden = !on;
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setRecording(on: boolean): void {
    this.recording = on;
    this.startBtn.disabled = on;
    this.cancelBtn.disabled = !on;
    this.modeEl.disabled = on;
    this.resEl.disabled = on;
    if (on) {
      this.setOpen(true);
      this.root.classList.add('cine-capturing');
      this.fpsEl.disabled = true;
      this.durEl.disabled = true;
      this.statusEl.textContent = 'Recording…';
      this.progressEl.value = 0;
    } else {
      this.root.classList.remove('cine-capturing');
      this.syncModeFields();
    }
  }

  setProgress(ratio: number, label?: string): void {
    this.progressEl.value = Math.min(1, Math.max(0, ratio));
    if (label) this.statusEl.textContent = label;
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  private syncModeFields(): void {
    const still = this.modeEl.value === 'still';
    this.fpsEl.disabled = still || this.recording;
    this.durEl.disabled = still || this.recording;
  }

  private emitStart(): void {
    const mode = this.modeEl.value as CineMode;
    const fps = Number(this.fpsEl.value) as CineFps;
    const resolution = this.resEl.value as CineResolution;
    const durationSec = Math.max(1, Math.min(120, Number(this.durEl.value) || 10));
    this.callbacks.onStart({
      mode,
      fps,
      resolution,
      durationSec: mode === 'still' ? 0 : durationSec,
      seed: this.callbacks.getSeed(),
    });
  }
}
