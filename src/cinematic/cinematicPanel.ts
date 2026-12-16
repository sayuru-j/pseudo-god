import type { CineFps, CineMode, CineRecordOptions, CineResolution, CineSource } from './types';

export interface CinematicPanelCallbacks {
  getSeed: () => number;
  getSource: () => CineSource;
  onStart: (opts: CineRecordOptions) => void;
  onCancel: () => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * Floating recorder panel (toggled with R).
 * Not drawn into the WebGL/WebGPU canvas — safe during offline encode.
 */
export class CinematicPanel {
  readonly root: HTMLElement;
  private readonly modeEl: HTMLSelectElement;
  private readonly contentEl: HTMLSelectElement;
  private readonly fpsEl: HTMLSelectElement;
  private readonly resEl: HTMLSelectElement;
  private readonly durEl: HTMLInputElement;
  private readonly kindEl: HTMLSelectElement;
  private readonly fromEl: HTMLInputElement;
  private readonly toEl: HTMLInputElement;
  private readonly speedEl: HTMLInputElement;
  private readonly sourceEl: HTMLElement;
  private readonly rangeHelpEl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly downloadBtn: HTMLButtonElement;
  private readonly progressEl: HTMLProgressElement;
  private readonly statusEl: HTMLElement;
  private readonly callbacks: CinematicPanelCallbacks;
  private open = false;
  private recording = false;
  private inertSiblings: HTMLElement[] = [];
  private returnFocus: HTMLElement | null = null;
  private pendingDownload: ((save: boolean) => void) | null = null;
  private source: CineSource = 'menu';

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
      <p class="cine-source" data-cine-source></p>
      <div class="cine-grid">
        <label>Mode
          <select data-cine-mode>
            <option value="cinematic">Cinematic</option>
            <option value="still">Still</option>
          </select>
        </label>
        <label>Content
          <select data-cine-content>
            <option value="full">Full game</option>
            <option value="scene">Scene only</option>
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
        <label>Capture
          <select data-cine-kind>
            <option value="timed">Timed · from now</option>
            <option value="dayRange">Day range</option>
          </select>
        </label>
        <label>From day
          <input type="number" data-cine-from-day min="1" step="1" value="1" />
        </label>
        <label>To day
          <input type="number" data-cine-to-day min="1" step="1" value="2" />
        </label>
        <label>Record speed (×)
          <input type="number" data-cine-speed min="1" max="3600" step="1" value="240" />
        </label>
      </div>
      <p class="cine-source" data-cine-full-help>Share this tab and enable tab audio for video. Press Esc to stop capture.</p>
      <p class="cine-source" data-cine-range-help>Restarts the run. One video second advances this many real seconds at 1×. Long exports save as numbered parts.</p>
      <div class="cine-actions">
        <button type="button" data-cine-start>Start</button>
        <button type="button" data-cine-cancel disabled>Cancel</button>
        <button type="button" data-cine-download-part hidden>Download part</button>
      </div>
      <progress data-cine-progress max="1" value="0"></progress>
      <p class="cine-status" data-cine-status>Ready</p>
    `;
    parent.appendChild(this.root);

    this.modeEl = this.root.querySelector('[data-cine-mode]')!;
    this.contentEl = this.root.querySelector('[data-cine-content]')!;
    this.fpsEl = this.root.querySelector('[data-cine-fps]')!;
    this.resEl = this.root.querySelector('[data-cine-res]')!;
    this.durEl = this.root.querySelector('[data-cine-dur]')!;
    this.kindEl = this.root.querySelector('[data-cine-kind]')!;
    this.fromEl = this.root.querySelector('[data-cine-from-day]')!;
    this.toEl = this.root.querySelector('[data-cine-to-day]')!;
    this.speedEl = this.root.querySelector('[data-cine-speed]')!;
    this.sourceEl = this.root.querySelector('[data-cine-source]')!;
    this.rangeHelpEl = this.root.querySelector('[data-cine-range-help]')!;
    this.startBtn = this.root.querySelector('[data-cine-start]')!;
    this.cancelBtn = this.root.querySelector('[data-cine-cancel]')!;
    this.downloadBtn = this.root.querySelector('[data-cine-download-part]')!;
    this.progressEl = this.root.querySelector('[data-cine-progress]')!;
    this.statusEl = this.root.querySelector('[data-cine-status]')!;

    this.modeEl.addEventListener('change', () => this.syncModeFields());
    this.kindEl.addEventListener('change', () => this.syncModeFields());
    this.contentEl.addEventListener('change', () => this.syncModeFields());
    this.root.querySelector('[data-cine-close]')!.addEventListener('click', () => {
      if (!this.recording) this.setOpen(false);
    });
    this.startBtn.addEventListener('click', () => this.emitStart());
    this.cancelBtn.addEventListener('click', () => this.callbacks.onCancel());
    this.downloadBtn.addEventListener('click', () => this.pendingDownload?.(true));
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
    if (on === this.open) {
      if (on) {
        this.syncModeFields();
        this.syncBackgroundInputs();
      }
      return;
    }
    if (on) {
      const active = document.activeElement;
      this.returnFocus = active instanceof HTMLElement ? active : null;
    }
    this.open = on;
    this.root.hidden = !on;
    this.callbacks.onOpenChange(on);
    if (on) {
      this.syncModeFields();
      this.syncBackgroundInputs();
      this.setStatus('Scene paused · Press Start to capture');
      if (!this.recording) this.startBtn.focus({ preventScroll: true });
    } else {
      this.syncBackgroundInputs();
      this.returnFocus?.focus({ preventScroll: true });
      this.returnFocus = null;
    }
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setRecording(on: boolean): void {
    this.recording = on;
    this.startBtn.disabled = on;
    this.cancelBtn.disabled = !on;
    this.modeEl.disabled = on;
    this.contentEl.disabled = on;
    this.resEl.disabled = on;
    if (on) {
      this.setOpen(true);
      this.root.classList.add('cine-capturing');
      this.statusEl.textContent = 'Recording…';
      this.progressEl.value = 0;
    } else {
      this.dismissPartDownload();
      this.root.classList.remove('cine-capturing');
    }
    this.syncModeFields();
    this.syncBackgroundInputs();
  }

  setProgress(ratio: number, label?: string): void {
    this.progressEl.value = Math.min(1, Math.max(0, ratio));
    if (label) this.statusEl.textContent = label;
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  offerPartDownload(part: number, download: () => void): Promise<boolean> {
    this.setStatus(`Part ${part} is ready. Download it to continue recording.`);
    this.downloadBtn.textContent = `Download part ${part}`;
    this.startBtn.hidden = true;
    this.downloadBtn.hidden = false;
    return new Promise((resolve, reject) => {
      this.pendingDownload = (save) => {
        this.pendingDownload = null;
        this.downloadBtn.hidden = true;
        this.startBtn.hidden = false;
        try {
          if (save) download();
          resolve(save);
        } catch (err) {
          reject(err);
        }
      };
    });
  }

  dismissPartDownload(): void {
    this.pendingDownload?.(false);
  }

  private syncBackgroundInputs(): void {
    // Manual keeps its movement and interaction controls during a take.
    if (this.open && (!this.recording || this.source !== 'manual')) {
      for (const sibling of this.root.parentElement?.children ?? []) {
        if (sibling instanceof HTMLElement && sibling !== this.root && !sibling.inert) {
          sibling.inert = true;
          this.inertSiblings.push(sibling);
        }
      }
    } else {
      for (const sibling of this.inertSiblings) sibling.inert = false;
      this.inertSiblings.length = 0;
    }
  }

  private syncModeFields(): void {
    const source = this.callbacks.getSource();
    if (source !== this.source) {
      this.source = source;
      this.kindEl.value = source === 'ai' ? 'dayRange' : 'timed';
    }
    this.sourceEl.textContent = source === 'manual' ? 'Source · Play (Manual)'
      : source === 'ai' ? 'Source · Play (A.I.)' : 'Source · Menu scene';
    const still = this.modeEl.value === 'still';
    this.root.querySelector<HTMLElement>('[data-cine-full-help]')!.hidden = this.contentEl.value !== 'full';
    const canPickRange = source === 'ai' && !still;
    const range = canPickRange && this.kindEl.value === 'dayRange';
    for (const [el, enabled] of [
      [this.kindEl, canPickRange],
      [this.fromEl, range],
      [this.toEl, range],
      [this.speedEl, range],
      [this.durEl, !range && !still],
    ] as const) {
      el.closest('label')!.hidden = !enabled;
      el.disabled = !enabled || this.recording;
    }
    this.rangeHelpEl.hidden = !range;
    this.fpsEl.disabled = still || this.recording;
  }

  private emitStart(): void {
    const mode = this.modeEl.value as CineMode;
    const fps = Number(this.fpsEl.value) as CineFps;
    const resolution = this.resEl.value as CineResolution;
    const durationSec = Math.max(1, Math.min(120, Number(this.durEl.value) || 10));
    const range = this.source === 'ai' && mode !== 'still' && this.kindEl.value === 'dayRange';
    this.callbacks.onStart({
      mode,
      fps,
      resolution,
      durationSec: mode === 'still' ? 0 : durationSec,
      seed: this.callbacks.getSeed(),
      captureKind: range ? 'dayRange' : 'timed',
      includeHudAndAudio: this.contentEl.value === 'full',
      ...(range ? {
        fromDay: this.fromEl.valueAsNumber,
        toDay: this.toEl.valueAsNumber,
        simSpeed: this.speedEl.valueAsNumber,
      } : {}),
    });
  }
}
