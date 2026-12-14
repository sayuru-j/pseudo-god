import type { ManStats } from './man';
import { INVENTORY_SIZE } from './man';
import { ITEM_LABELS, TOTAL_RECIPES, type ItemId } from './recipes';
import type { LogEntry, LogKind } from './save';
import type { TileType } from './world';
import { DEFAULT_SEED, TILE_LABELS } from './world';

/** Preset buttons; god mode also allows any custom multiplier. */
export type SpeedPreset = 1 | 2 | 4 | 10 | 50 | 200;

/** God mode: Vite dev, or production with `?god=1`. */
export function isGodMode(): boolean {
  if (import.meta.env.DEV) return true;
  try {
    return new URLSearchParams(window.location.search).get('god') === '1';
  } catch {
    return false;
  }
}

export interface UiCallbacks {
  onPauseToggle: () => void;
  onSpeedChange: (speed: number) => void;
  /** Toggle camera follow on/off. */
  onFollowToggle: () => void;
  /** Apply a specific seed (from input / reset). */
  onLoadSeed: (seed: number) => void;
  /**
   * New World: if the god seed field has a number, use it;
   * otherwise pick a random seed (caller decides how).
   */
  onNewWorld: (seedFromInput: number | null) => void;
  /** Toggle god lightning-strike targeting mode. */
  onStrikeToggle?: () => void;
  onSave?: () => void;
  onLoadFile?: (file: File) => void;
  /** Toggle clean Recording Mode (R). */
  onRecModeToggle?: () => void;
  /** Start/stop video capture (F9). */
  onVideoToggle?: () => void;
  /** Toggle highlight clips (F10). */
  onClipsToggle?: () => void;
  onVolume?: (volume: number) => void;
}

/** God mode is on during Vite dev (`npm run dev`) or `?god=1`. */
export const GOD_MODE = isGodMode();

export class Ui {
  readonly root: HTMLElement;
  private thirstFill: HTMLElement;
  private hungerFill: HTMLElement;
  private energyFill: HTMLElement;
  private intelEl: HTMLElement;
  private recipesEl: HTMLElement;
  private inventoryEl: HTMLElement;
  private actionEl: HTMLElement;
  private clockEl: HTMLElement;
  private seedEl: HTMLElement;
  private logEl: HTMLElement;
  private pauseBtn: HTMLButtonElement;
  private followBtn: HTMLButtonElement;
  private speedBtns: HTMLButtonElement[] = [];
  private speedInput: HTMLInputElement | null = null;
  private seedInput: HTMLInputElement | null = null;
  private strikeBtn: HTMLButtonElement | null = null;
  readonly tooltipEl: HTMLElement;
  private toggleBtn: HTMLButtonElement;
  private paused = false;
  private following = true;
  private speed = 1;
  private panelOpen = true;
  private strikeMode = false;
  private logEntries: LogEntry[] = [];
  private fileInput: HTMLInputElement | null = null;
  private recModeBtn: HTMLButtonElement;
  private recordBtn: HTMLButtonElement;
  private readonly vidToolbar: HTMLElement;
  private readonly vidRecordBtn: HTMLButtonElement;
  private readonly vidClipsBtn: HTMLButtonElement;
  private recModeOn = false;
  private videoOn = false;
  private clipsOn = false;
  private volumeInput: HTMLInputElement;
  private volumeLabel: HTMLElement;
  private muted = false;

  constructor(parent: HTMLElement, seed: number, callbacks: UiCallbacks) {
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.id = 'hover-label';
    this.tooltipEl.hidden = true;
    parent.appendChild(this.tooltipEl);

    this.root = document.createElement('div');
    this.root.id = 'hud';
    this.root.innerHTML = `
      <button type="button" class="hud-toggle" data-hud-toggle title="Hide panel (H)" aria-expanded="true" aria-controls="hud-body">
        <span class="hud-toggle-icon" aria-hidden="true">‹</span>
        <span class="hud-toggle-label">Panel</span>
      </button>
      <div id="hud-body" class="hud-body">
      <header class="hud-header">
        <h1>Tales of the Pseudo God</h1>
        <p class="meta">seed <span data-seed></span>${GOD_MODE ? ' · <span class="god-badge">GOD</span>' : ''}</p>
        <p class="clock" data-clock>Day 1 00:00</p>
      </header>
      <section class="stats" aria-label="Needs">
        <div class="stat">
          <label>Thirst</label>
          <div class="bar"><div class="fill thirst" data-thirst></div></div>
        </div>
        <div class="stat">
          <label>Hunger</label>
          <div class="bar"><div class="fill hunger" data-hunger></div></div>
        </div>
        <div class="stat">
          <label>Energy</label>
          <div class="bar"><div class="fill energy" data-energy></div></div>
        </div>
        <div class="stat intel">
          <label>Intelligence</label>
          <span data-intel>1</span>
        </div>
        <div class="stat recipes">
          <label>Recipes</label>
          <span data-recipes>0 / ${TOTAL_RECIPES}</span>
        </div>
        <div class="inventory" aria-label="Inventory">
          <label>Inventory</label>
          <ul data-inventory class="inv-slots"></ul>
        </div>
        <p class="action" data-action>idle</p>
      </section>
      <section class="controls" aria-label="Simulation controls">
        <button type="button" data-pause>Pause</button>
        <button type="button" data-follow class="active" title="Follow man (F)">Follow</button>
        <button type="button" data-save title="Download save (Ctrl+S)">Save</button>
        <button type="button" data-load title="Load a .json save">Load</button>
        <button type="button" data-new-world title="Load typed seed, or random if empty">New World</button>
        <button type="button" data-rec-mode title="Clean camera + HUD for filming (R)">Rec Mode</button>
        <button type="button" data-video-rec title="Start/stop video capture (F9)">● Record</button>
        <label class="vol" title="Master volume (M to mute)">
          <span data-vol-label>Vol</span>
          <input type="range" data-volume min="0" max="100" value="70" />
        </label>
        <div class="speeds" role="group" aria-label="Speed">
          <button type="button" data-speed="1" class="active">1×</button>
          <button type="button" data-speed="2">2×</button>
          <button type="button" data-speed="4">4×</button>
          ${
            GOD_MODE
              ? `<button type="button" data-speed="10">10×</button>
          <button type="button" data-speed="50">50×</button>
          <button type="button" data-speed="200">200×</button>`
              : ''
          }
        </div>
        ${
          GOD_MODE
            ? `<div class="god-panel" aria-label="God mode">
                <label class="god-seed">
                  <span>Seed</span>
                  <input type="number" data-god-seed step="1" title="World seed — Enter to load" />
                </label>
                <button type="button" data-reset-seed title="Load default seed ${DEFAULT_SEED}">Reset to ${DEFAULT_SEED}</button>
                <button type="button" data-god-strike title="Click a tree to strike it with lightning">⚡ Strike</button>
                <label class="god-speed">
                  <span>Speed</span>
                  <input type="number" data-god-speed min="0" step="any" value="1" title="Custom sim speed (god mode)" />
                  <span>×</span>
                </label>
              </div>`
            : ''
        }
      </section>
      <section class="log-panel" aria-label="Discovery log">
        <h2>Discoveries</h2>
        <ul data-log></ul>
      </section>
      </div>
    `;

    parent.appendChild(this.root);

    this.thirstFill = this.root.querySelector('[data-thirst]')!;
    this.hungerFill = this.root.querySelector('[data-hunger]')!;
    this.energyFill = this.root.querySelector('[data-energy]')!;
    this.intelEl = this.root.querySelector('[data-intel]')!;
    this.recipesEl = this.root.querySelector('[data-recipes]')!;
    this.inventoryEl = this.root.querySelector('[data-inventory]')!;
    this.actionEl = this.root.querySelector('[data-action]')!;
    this.clockEl = this.root.querySelector('[data-clock]')!;
    this.seedEl = this.root.querySelector('[data-seed]')!;
    this.logEl = this.root.querySelector('[data-log]')!;
    this.pauseBtn = this.root.querySelector('[data-pause]')!;
    this.followBtn = this.root.querySelector('[data-follow]')!;
    this.toggleBtn = this.root.querySelector('[data-hud-toggle]')!;
    this.speedInput = this.root.querySelector('[data-god-speed]');
    this.seedInput = this.root.querySelector('[data-god-seed]');
    this.strikeBtn = this.root.querySelector('[data-god-strike]');

    this.renderInventorySlots([]);
    this.setSeed(seed);
    this.syncFollowBtn();

    this.toggleBtn.addEventListener('click', () => {
      this.setPanelOpen(!this.panelOpen);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'h' && e.key !== 'H') return;
      const t = e.target;
      if (
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        (t instanceof HTMLElement && t.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      this.setPanelOpen(!this.panelOpen);
    });

    this.pauseBtn.addEventListener('click', () => {
      this.paused = !this.paused;
      this.pauseBtn.textContent = this.paused ? 'Resume' : 'Pause';
      this.pauseBtn.classList.toggle('active', this.paused);
      callbacks.onPauseToggle();
    });

    this.followBtn.addEventListener('click', () => {
      callbacks.onFollowToggle();
    });

    this.root.querySelector('[data-new-world]')!.addEventListener('click', () => {
      callbacks.onNewWorld(this.readSeedInput());
    });

    const resetBtn = this.root.querySelector('[data-reset-seed]');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        callbacks.onLoadSeed(DEFAULT_SEED);
      });
    }

    if (this.strikeBtn && callbacks.onStrikeToggle) {
      this.strikeBtn.addEventListener('click', () => {
        callbacks.onStrikeToggle!();
      });
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      this.speedBtns.push(btn);
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.speed);
        this.applySpeed(s, callbacks, { fromPreset: true });
      });
    });

    if (this.seedInput) {
      this.seedInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const s = this.readSeedInput();
        if (s === null) return;
        callbacks.onLoadSeed(s);
        this.seedInput!.blur();
      });
    }

    if (this.speedInput) {
      const commit = (): void => {
        const raw = this.speedInput!.valueAsNumber;
        if (!Number.isFinite(raw) || raw < 0) {
          this.speedInput!.value = String(this.speed);
          return;
        }
        this.applySpeed(raw, callbacks, { fromPreset: false });
      };
      this.speedInput.addEventListener('change', commit);
      this.speedInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          this.speedInput!.blur();
        }
      });
    }

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'application/json,.json';
    this.fileInput.hidden = true;
    parent.appendChild(this.fileInput);
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput!.files?.[0];
      this.fileInput!.value = '';
      if (file && callbacks.onLoadFile) callbacks.onLoadFile(file);
    });

    this.root.querySelector('[data-save]')!.addEventListener('click', () => {
      callbacks.onSave?.();
    });
    this.root.querySelector('[data-load]')!.addEventListener('click', () => {
      this.fileInput?.click();
    });

    this.recModeBtn = this.root.querySelector('[data-rec-mode]')!;
    this.recordBtn = this.root.querySelector('[data-video-rec]')!;
    this.recModeBtn.addEventListener('click', () => callbacks.onRecModeToggle?.());
    this.recordBtn.addEventListener('click', () => callbacks.onVideoToggle?.());

    // Floating toolbar while Rec Mode hides the panel (not drawn on canvas).
    this.vidToolbar = document.createElement('div');
    this.vidToolbar.id = 'vid-toolbar';
    this.vidToolbar.hidden = true;
    this.vidToolbar.innerHTML = `
      <button type="button" data-vid-record title="Start/stop capture (F9)">● Record</button>
      <button type="button" data-vid-clips title="Auto highlight clips (F10)">Clips</button>
      <button type="button" data-vid-exit title="Leave Recording Mode (R)">Exit Rec</button>
    `;
    parent.appendChild(this.vidToolbar);
    this.vidRecordBtn = this.vidToolbar.querySelector('[data-vid-record]')!;
    this.vidClipsBtn = this.vidToolbar.querySelector('[data-vid-clips]')!;
    this.vidRecordBtn.addEventListener('click', () => callbacks.onVideoToggle?.());
    this.vidClipsBtn.addEventListener('click', () => callbacks.onClipsToggle?.());
    this.vidToolbar
      .querySelector('[data-vid-exit]')!
      .addEventListener('click', () => callbacks.onRecModeToggle?.());

    this.volumeInput = this.root.querySelector('[data-volume]')!;
    this.volumeLabel = this.root.querySelector('[data-vol-label]')!;
    this.volumeInput.addEventListener('input', () => {
      const v = Number(this.volumeInput.value) / 100;
      if (this.muted) {
        this.muted = false;
        this.syncVolumeLabel();
      }
      callbacks.onVolume?.(v);
    });
    this.syncVideoButtons();
  }

  /** Parsed god-panel seed, or null if empty / invalid. */
  readSeedInput(): number | null {
    if (!this.seedInput) return null;
    const raw = this.seedInput.value.trim();
    if (raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return n >>> 0;
  }

  private applySpeed(
    speed: number,
    callbacks: UiCallbacks,
    opts: { fromPreset: boolean },
  ): void {
    this.speed = speed;
    if (this.speedInput && opts.fromPreset) {
      this.speedInput.value = String(speed);
    }
    this.speedBtns.forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.speed) === speed);
    });
    callbacks.onSpeedChange(speed);
  }

  updateStats(
    stats: ManStats,
    action: string,
    clockLabel: string,
    alive: boolean,
    inventory: readonly ItemId[] = [],
    recipesFound = 0,
  ): void {
    this.thirstFill.style.width = `${stats.thirst}%`;
    this.hungerFill.style.width = `${stats.hunger}%`;
    this.energyFill.style.width = `${stats.energy}%`;
    this.intelEl.textContent = String(stats.intelligence);
    this.recipesEl.textContent = `${recipesFound} / ${TOTAL_RECIPES}`;
    this.renderInventorySlots(inventory);
    this.clockEl.textContent = clockLabel;
    this.actionEl.textContent = alive ? action : 'DEAD';
    this.actionEl.classList.toggle('dead', !alive);
  }

  private renderInventorySlots(inventory: readonly ItemId[]): void {
    this.inventoryEl.replaceChildren();
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      const li = document.createElement('li');
      const item = inventory[i];
      if (item) {
        li.className = 'filled';
        li.title = ITEM_LABELS[item];
        const icon = inventoryIconEl(item);
        if (icon) {
          li.appendChild(icon);
          const label = document.createElement('span');
          label.className = 'inv-label';
          label.textContent = ITEM_LABELS[item];
          li.appendChild(label);
        } else {
          li.textContent = ITEM_LABELS[item];
        }
      } else {
        li.className = 'empty';
        li.textContent = '·';
      }
      this.inventoryEl.appendChild(li);
    }
  }

  /** Set speed from outside (e.g. ?fast=1). */
  setSpeedExternal(speed: number, callbacks: UiCallbacks): void {
    this.applySpeed(speed, callbacks, { fromPreset: false });
    if (this.speedInput) this.speedInput.value = String(speed);
  }

  setSeed(seed: number): void {
    this.seedEl.textContent = String(seed);
    if (this.seedInput) this.seedInput.value = String(seed);
  }

  setStrikeMode(on: boolean): void {
    this.strikeMode = on;
    if (this.strikeBtn) {
      this.strikeBtn.classList.toggle('active', on);
      this.strikeBtn.textContent = on ? '⚡ Click a tree…' : '⚡ Strike';
    }
  }

  isStrikeMode(): boolean {
    return this.strikeMode;
  }

  /** Hide full HUD chrome for recording mode (minimap/hover handled outside). */
  setRecordingMode(on: boolean): void {
    this.recModeOn = on;
    this.root.classList.toggle('rec-hidden', on);
    this.tooltipEl.classList.toggle('rec-hidden', on);
    this.vidToolbar.hidden = !on;
    if (on) this.setHoverLabel(null);
    this.syncVideoButtons();
  }

  setVideoRecording(on: boolean): void {
    this.videoOn = on;
    this.syncVideoButtons();
  }

  setClipsEnabled(on: boolean): void {
    this.clipsOn = on;
    this.syncVideoButtons();
  }

  setMuted(on: boolean): void {
    this.muted = on;
    this.syncVolumeLabel();
  }

  private syncVolumeLabel(): void {
    this.volumeLabel.textContent = this.muted ? 'Muted' : 'Vol';
    this.volumeInput.classList.toggle('muted', this.muted);
  }

  private syncVideoButtons(): void {
    this.recModeBtn.classList.toggle('active', this.recModeOn);
    this.recModeBtn.textContent = this.recModeOn ? 'Rec Mode: On' : 'Rec Mode';

    const recLabel = this.videoOn ? '■ Stop' : '● Record';
    this.recordBtn.classList.toggle('recording', this.videoOn);
    this.recordBtn.textContent = recLabel;
    this.recordBtn.title = this.videoOn
      ? 'Stop video capture (F9)'
      : 'Start video capture (F9) — needs Rec Mode';

    this.vidRecordBtn.classList.toggle('recording', this.videoOn);
    this.vidRecordBtn.textContent = recLabel;
    this.vidClipsBtn.classList.toggle('active', this.clipsOn);
    this.vidClipsBtn.textContent = this.clipsOn ? 'Clips: On' : 'Clips';
  }

  /** Apply a speed preset from hotkeys (1–5). */
  setSpeedFromHotkey(speed: number, callbacks: UiCallbacks): void {
    this.applySpeed(speed, callbacks, { fromPreset: true });
    if (this.speedInput) this.speedInput.value = String(speed);
  }

  clearLog(): void {
    this.logEntries = [];
    this.logEl.replaceChildren();
  }

  getLogEntries(): LogEntry[] {
    return this.logEntries.slice();
  }

  /** Replace discovery log from a saved game (newest first in DOM). */
  restoreLog(entries: LogEntry[]): void {
    this.logEntries = entries.slice(0, 200);
    this.logEl.replaceChildren();
    for (const e of this.logEntries) {
      this.logEl.appendChild(this.makeLogLi(e));
    }
  }

  /** Floating label under the cursor; pass null to hide. */
  setHoverLabel(label: string | null, clientX = 0, clientY = 0): void {
    if (!label) {
      this.tooltipEl.hidden = true;
      return;
    }
    this.tooltipEl.hidden = false;
    this.tooltipEl.textContent = label;
    const pad = 12;
    const tw = this.tooltipEl.offsetWidth;
    const th = this.tooltipEl.offsetHeight;
    const x = Math.min(window.innerWidth - tw - 8, clientX + pad);
    const y = Math.min(window.innerHeight - th - 8, clientY + pad);
    this.tooltipEl.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }

  /** Log first sighting of a tile type. */
  logDiscovery(clockLabel: string, type: TileType): void {
    const name =
      type === 'berry'
        ? 'BERRY'
        : type === 'poisonBerry'
          ? 'RED BERRY'
          : type === 'sea'
            ? 'SEA'
            : type === 'freshwater'
              ? 'FRESHWATER'
              : type === 'burningTree'
                ? 'FIRE'
                : type === 'burntStump'
                  ? 'ASH'
                  : type === 'campfire'
                    ? 'CAMPFIRE'
                    : TILE_LABELS[type].toUpperCase();
    this.pushLog('discovery', clockLabel, `Discovered ${name}`);
  }

  logMessage(clockLabel: string, message: string): void {
    this.pushLog('msg', clockLabel, message);
  }

  /** World events (lightning, god strike) — gold, with full clock label. */
  logEvent(clockLabel: string, message: string): void {
    this.pushLog('event', clockLabel, message);
  }

  private pushLog(kind: LogKind, clock: string, text: string): void {
    const entry: LogEntry = { kind, clock, text };
    this.logEntries.unshift(entry);
    if (this.logEntries.length > 200) this.logEntries.length = 200;
    this.logEl.prepend(this.makeLogLi(entry));
    while (this.logEl.children.length > 200) {
      this.logEl.lastElementChild?.remove();
    }
  }

  private makeLogLi(entry: LogEntry): HTMLElement {
    const li = document.createElement('li');
    if (entry.kind === 'msg') li.className = 'msg';
    if (entry.kind === 'event') li.className = 'event';
    li.textContent = `${entry.clock}: ${entry.text}`;
    return li;
  }

  /** Keep Follow button in sync when pan/F/camera changes follow. */
  setFollowing(on: boolean): void {
    this.following = on;
    this.syncFollowBtn();
  }

  private syncFollowBtn(): void {
    this.followBtn.classList.toggle('active', this.following);
    this.followBtn.textContent = this.following ? 'Follow: On' : 'Follow: Off';
    this.followBtn.title = this.following
      ? 'Stop following (F)'
      : 'Follow man (F)';
  }

  setPanelOpen(open: boolean): void {
    this.panelOpen = open;
    this.root.classList.toggle('collapsed', !open);
    this.toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    this.toggleBtn.title = open ? 'Hide panel (H)' : 'Show panel (H)';
    this.toggleBtn.querySelector('.hud-toggle-icon')!.textContent = open
      ? '‹'
      : '›';
  }

  get isPanelOpen(): boolean {
    return this.panelOpen;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get currentSpeed(): number {
    return this.speed;
  }
}

/** CSS sprite from public/sprites/icons.png atlas (16×16 cells). */
const ICON_SHEET: Partial<Record<ItemId, { x: number; y: number }>> = {
  stick: { x: 0, y: 0 },
  'sharp stone': { x: 16, y: 0 },
  axe: { x: 32, y: 0 },
};

function inventoryIconEl(item: ItemId): HTMLElement | null {
  const cell = ICON_SHEET[item];
  if (!cell) return null;
  const el = document.createElement('span');
  el.className = 'inv-icon';
  el.style.backgroundImage = 'url(/sprites/icons.png)';
  el.style.backgroundPosition = `-${cell.x}px -${cell.y}px`;
  return el;
}
