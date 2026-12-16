import { gameAudio } from './audio';
import { GOD_CHAT_PROMPTS } from './godChat';
import type { ManStats } from './man';
import { INVENTORY_SIZE } from './man';
import { setStatMeter, statMeterMarkup } from './statMeter';
import { ITEM_LABELS, PLACE_RECIPES, RECIPES, TOTAL_RECIPES, WORLD_RECIPES, type ItemId } from './recipes';
import type { LogEntry, LogKind } from './save';
import { createFindingIcon, FINDING_PLACEHOLDER, getFindingIcon } from './ui/findingIcons';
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
  /** Toggle god freshwater-spring ping targeting mode. */
  onPingToggle?: () => void;
  /** Empty the man's inventory (god). */
  onEmptyInventory?: () => void;
  /** God typed (or picked) a line to the man. */
  onGodChat?: (text: string) => void;
  /** God weather override (visual + ambience). */
  onGodWeather?: (mode: GodWeatherMode) => void;
  onSave?: () => void;
  onLoadFile?: (file: File) => void;
  /** Toggle clean Recording Mode (R). */
  onRecModeToggle?: () => void;
  /** Start/stop video capture (F9). */
  onVideoToggle?: () => void;
  /** Toggle highlight clips (F10). */
  onClipsToggle?: () => void;
  /** Cinematic photo still (P) — opens overlay; Enter downloads. */
  onPhoto?: () => void;
  onVolume?: (volume: number) => void;
  /** Flip 3D quality (High / Low). */
  onQualityToggle?: () => void;
  /** 3D view-settings panel changes (visual only). */
  onViewSettingsChange?: (patch: Record<string, unknown>) => void;
  /** Reset view settings to defaults. */
  onViewSettingsReset?: () => void;
}

export type UiQuality = 'low' | 'high';

/** God-panel weather override (Thunder = lightning, no rain). */
export type GodWeatherMode = 'auto' | 'clear' | 'rain' | 'thunder' | 'storm';

const GOD_WEATHER_ICONS: Record<GodWeatherMode, string> = {
  auto: '/ui/weather_auto.png',
  clear: '/ui/weather_clear.png',
  rain: '/ui/weather_rain.png',
  thunder: '/ui/weather_thunder.png',
  storm: '/ui/weather_storm.png',
};

const GOD_WEATHER_LABELS: Record<GodWeatherMode, string> = {
  auto: 'Auto',
  clear: 'Clear',
  rain: 'Rain',
  thunder: 'Thunder',
  storm: 'Storm',
};

function weatherOptLabel(mode: GodWeatherMode): string {
  return `<img class="god-weather-opt-icon" src="${GOD_WEATHER_ICONS[mode]}" alt="" draggable="false" /><span>${GOD_WEATHER_LABELS[mode]}</span>`;
}

export interface UiOptions {
  quality?: UiQuality;
}

/** God mode is on during Vite dev (`npm run dev`) or `?god=1`. */
export const GOD_MODE = isGodMode();

export class Ui {
  readonly root: HTMLElement;
  private thirstMeter: HTMLElement;
  private hungerMeter: HTMLElement;
  private energyMeter: HTMLElement;
  private intelEl: HTMLElement;
  private recipesEl: HTMLElement;
  private inventoryEl: HTMLElement;
  private actionEl: HTMLElement;
  private clockEl: HTMLElement;
  private seedEl: HTMLElement;
  private logEl: HTMLElement;
  private playLog: HTMLDetailsElement | null = null;
  private storyChronicle = false;
  private playLogBadge: HTMLSpanElement | null = null;
  private unreadDiscoveries = 0;
  private readonly discoveryToast: HTMLElement;
  private readonly recentDiscoveries = new Set<string>();
  private majorDiscoveryInFrame = false;
  private discoveryToastFrame = 0;
  private discoveryToastTimer = 0;
  private pauseBtn: HTMLButtonElement;
  private followBtn: HTMLButtonElement;
  private speedBtns: HTMLButtonElement[] = [];
  private speedInput: HTMLInputElement | null = null;
  private seedInput: HTMLInputElement | null = null;
  private strikeBtn: HTMLButtonElement | null = null;
  private pingBtn: HTMLButtonElement | null = null;
  private emptyBtn: HTMLButtonElement | null = null;
  private weatherToggles: HTMLButtonElement[] = [];
  private weatherMenu: HTMLElement | null = null;
  private weatherMenuAnchor: HTMLElement | null = null;
  private godWeather: GodWeatherMode = 'auto';
  private onGodWeather: ((mode: GodWeatherMode) => void) | null = null;
  private godChatLog: HTMLElement | null = null;
  private godChatInput: HTMLInputElement | null = null;
  private godChatDock: HTMLElement | null = null;
  private godChatOpen = false;
  private godChatOpener: HTMLElement | null = null;
  readonly tooltipEl: HTMLElement;
  private readonly thoughtEl: HTMLElement;
  private toggleBtn: HTMLButtonElement;
  private paused = false;
  private following = true;
  private speed = 1;
  private panelOpen = true;
  private strikeMode = false;
  private pingMode = false;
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
  private qualityBtn: HTMLButtonElement;
  private quality: UiQuality;

  constructor(
    parent: HTMLElement,
    seed: number,
    callbacks: UiCallbacks,
    options: UiOptions = {},
  ) {
    this.quality = options.quality ?? 'high';
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.id = 'hover-label';
    this.tooltipEl.hidden = true;
    parent.appendChild(this.tooltipEl);

    this.thoughtEl = document.createElement('div');
    this.thoughtEl.id = 'thought-bubble';
    this.thoughtEl.hidden = true;
    parent.appendChild(this.thoughtEl);

    this.discoveryToast = document.createElement('div');
    this.discoveryToast.id = 'discovery-toast';
    this.discoveryToast.setAttribute('role', 'status');
    parent.appendChild(this.discoveryToast);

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
        <p class="meta"><span data-run-label></span>${GOD_MODE ? ' · <span class="god-badge">GOD</span>' : ''}</p>
        <p class="clock" data-clock>Day 1 00:00</p>
      </header>
      <section class="stats" aria-label="Needs">
        <div class="stat-panel">
          ${statMeterMarkup('thirst')}
          ${statMeterMarkup('hunger')}
          ${statMeterMarkup('energy', 100)}
        </div>
        <div class="stat intel">
          <label>Intelligence</label>
          <span data-intel>1</span>
        </div>
        <div class="stat recipes">
          <label>Recipes</label>
          <span data-recipes>0 / ${TOTAL_RECIPES}</span>
        </div>
        <section class="inventory inventory-frame" aria-labelledby="hud-inventory-heading">
          <div class="inventory-heading-row">
            <h2 id="hud-inventory-heading" class="inventory-heading">Inventory</h2>
            ${
              GOD_MODE
                ? `<div class="inventory-god-icons">
              <button type="button" class="play-inv-toggle god-chat-inv-btn" data-god-chat-open title="Speak to him" aria-label="Speak to him" aria-controls="god-chat-dock">
                <img class="play-inv-icon" src="/ui/god_chat_icon.png" alt="" draggable="false" />
              </button>
              <button type="button" class="play-inv-toggle god-weather-inv-btn" data-god-weather-toggle title="Weather (Auto)" aria-label="Weather" aria-expanded="false">
                <img class="play-inv-icon" data-god-weather-icon src="/ui/weather_auto.png" alt="" draggable="false" />
              </button>
            </div>`
                : ''
            }
          </div>
          <ul data-inventory class="inv-slots" role="list"></ul>
        </section>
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
        <button type="button" data-photo title="Cinematic photo (P)">Photo</button>
        <button type="button" data-quality title="Toggle 3D render quality"></button>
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
                <button type="button" data-god-ping title="Click walkable ground to raise a freshwater spring">💧 Ping</button>
                <button type="button" data-god-empty title="Empty his inventory (X)">∅ Empty</button>
                <label class="god-speed">
                  <span>Speed</span>
                  <input type="number" data-god-speed min="0" step="any" value="1" title="Custom sim speed (god mode)" />
                  <span>×</span>
                </label>
              </div>`
            : ''
        }
        <details class="view-panel" data-view-panel>
                <summary>View</summary>
                <div class="view-grid">
                  <label>Time
                    <select data-view-time>
                      <option value="auto">Auto (sim clock)</option>
                      <option value="day">Day (12:00)</option>
                      <option value="dusk">Dusk (18:00)</option>
                      <option value="night">Night (00:00)</option>
                      <option value="dawn">Dawn (05:00)</option>
                      <option value="manual">Manual</option>
                    </select>
                  </label>
                  <label class="view-check"><input type="checkbox" data-view-freeze /> Lock time of day</label>
                  <label>Custom time
                    <input type="time" data-view-clock step="60" value="12:00" title="HH:MM — locks lighting to this clock" />
                  </label>
                  <label>Locked time
                    <input type="range" data-view-progress min="0" max="1" step="0.01" value="0" title="Cycle progress while locked (0 = noon)" />
                  </label>
                  <label>Weather
                    <select data-view-weather>
                      <option value="auto">Auto</option>
                      <option value="clear">Clear</option>
                      <option value="cloudy">Cloudy</option>
                      <option value="rain">Rain</option>
                      <option value="thunder">Thunder</option>
                      <option value="storm">Storm</option>
                    </select>
                  </label>
                  <label>Zoom
                    <input type="range" data-view-zoom min="0" max="1" step="0.01" value="0.6" />
                  </label>
                  <label class="view-check"><input type="checkbox" data-view-overview /> Overview (O)</label>
                  <label class="view-check"><input type="checkbox" data-view-orbit /> Slow orbit</label>
                  <label>Bloom
                    <input type="range" data-view-bloom min="0" max="1" step="0.01" value="0.25" />
                  </label>
                  <label>DOF
                    <input type="range" data-view-dof min="0" max="3" step="0.05" value="1.5" />
                  </label>
                  <label class="view-check"><input type="checkbox" data-view-fog checked /> Fog</label>
                  <label class="view-check"><input type="checkbox" data-view-shadows checked /> Shadows</label>
                  <label>Wind
                    <input type="range" data-view-wind min="0.05" max="1" step="0.01" value="0.5" />
                  </label>
                  <label class="view-check"><input type="checkbox" data-view-wind-lines checked /> Wind lines</label>
                  <label class="view-check"><input type="checkbox" data-view-man-outline checked /> Show man when hidden</label>
                  <label class="view-check"><input type="checkbox" data-view-fade-trees /> Fade trees near man</label>
                  <button type="button" data-view-reset>Reset to default</button>
                </div>
              </details>
      </section>
      <section class="log-panel" aria-label="Discovery log">
        <h2>Discoveries</h2>
        <ul data-log></ul>
      </section>
      </div>
    `;

    parent.appendChild(this.root);

    if (GOD_MODE) {
      this.weatherMenu = document.createElement('div');
      this.weatherMenu.id = 'god-weather-panel';
      this.weatherMenu.className = 'god-weather-menu';
      this.weatherMenu.dataset.godWeatherMenu = '';
      this.weatherMenu.hidden = true;
      this.weatherMenu.setAttribute('role', 'group');
      this.weatherMenu.setAttribute('aria-label', 'Weather');
      this.weatherMenu.innerHTML = `
        <button type="button" data-god-weather-opt="auto">${weatherOptLabel('auto')}</button>
        <button type="button" data-god-weather-opt="clear">${weatherOptLabel('clear')}</button>
        <button type="button" data-god-weather-opt="rain">${weatherOptLabel('rain')}</button>
        <button type="button" data-god-weather-opt="thunder">${weatherOptLabel('thunder')}</button>
        <button type="button" data-god-weather-opt="storm">${weatherOptLabel('storm')}</button>
      `;
      parent.appendChild(this.weatherMenu);

      this.godChatDock = document.createElement('aside');
      this.godChatDock.id = 'god-chat-dock';
      this.godChatDock.hidden = true;
      this.godChatDock.setAttribute('aria-labelledby', 'god-chat-title');
      this.godChatDock.innerHTML = `
        <div class="god-chat-body">
          <header class="god-chat-dock-head">
            <h2 id="god-chat-title" class="god-chat-dock-title">Speak to him</h2>
            <button type="button" class="god-chat-dock-close" data-god-chat-close aria-label="Close chat">×</button>
          </header>
          <ul class="god-chat-log" data-god-chat-log aria-label="Conversation" aria-live="polite"></ul>
          <div class="god-chat-prompts" role="group" aria-label="Quick lines">
            ${GOD_CHAT_PROMPTS.map(
              (p) =>
                `<button type="button" class="god-chat-prompt" data-god-prompt="${p.replace(/"/g, '&quot;')}">${p}</button>`,
            ).join('')}
          </div>
        </div>
        <form class="god-chat-form" data-god-chat-form>
          <input
            type="text"
            data-god-chat-input
            maxlength="120"
            autocomplete="off"
            placeholder="Say something…"
            aria-label="Message to the man"
          />
          <button type="submit" class="god-chat-send" aria-label="Send">
            <img src="/ui/chat_panel/send_button.png" alt="" draggable="false" />
          </button>
        </form>
      `;
      parent.appendChild(this.godChatDock);
    }

    this.thirstMeter = this.root.querySelector('[data-stat-meter="thirst"]')!;
    this.hungerMeter = this.root.querySelector('[data-stat-meter="hunger"]')!;
    this.energyMeter = this.root.querySelector('[data-stat-meter="energy"]')!;
    this.intelEl = this.root.querySelector('[data-intel]')!;
    this.recipesEl = this.root.querySelector('[data-recipes]')!;
    this.inventoryEl = this.root.querySelector('[data-inventory]')!;
    this.actionEl = this.root.querySelector('[data-action]')!;
    this.clockEl = this.root.querySelector('[data-clock]')!;
    this.seedEl = this.root.querySelector('[data-run-label]')!;
    this.logEl = this.root.querySelector('[data-log]')!;
    this.pauseBtn = this.root.querySelector('[data-pause]')!;
    this.followBtn = this.root.querySelector('[data-follow]')!;
    this.toggleBtn = this.root.querySelector('[data-hud-toggle]')!;
    this.speedInput = this.root.querySelector('[data-god-speed]');
    this.seedInput = this.root.querySelector('[data-god-seed]');
    this.strikeBtn = this.root.querySelector('[data-god-strike]');
    this.pingBtn = this.root.querySelector('[data-god-ping]');
    this.emptyBtn = this.root.querySelector('[data-god-empty]');
    this.godChatLog = this.godChatDock?.querySelector('[data-god-chat-log]') ?? null;
    this.godChatInput = this.godChatDock?.querySelector('[data-god-chat-input]') ?? null;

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

    if (this.pingBtn && callbacks.onPingToggle) {
      this.pingBtn.addEventListener('click', () => {
        callbacks.onPingToggle!();
      });
    }

    if (this.emptyBtn && callbacks.onEmptyInventory) {
      this.emptyBtn.addEventListener('click', () => {
        callbacks.onEmptyInventory!();
      });
    }

    if (this.weatherMenu && callbacks.onGodWeather) {
      this.onGodWeather = callbacks.onGodWeather;
      this.bindWeatherToggle(
        this.root.querySelector<HTMLButtonElement>('[data-god-weather-toggle]'),
      );
      this.weatherMenu.querySelectorAll<HTMLButtonElement>('[data-god-weather-opt]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const mode = btn.dataset.godWeatherOpt as GodWeatherMode | undefined;
          if (!mode || !(mode in GOD_WEATHER_ICONS)) return;
          this.setGodWeather(mode);
          this.setWeatherMenuOpen(false, true);
          this.onGodWeather?.(mode);
        });
      });
      this.weatherMenu.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          this.setWeatherMenuOpen(false, true);
        }
      });
      document.addEventListener('click', (e) => {
        if (e.target instanceof Node && !this.weatherMenu?.contains(e.target)) {
          this.setWeatherMenuOpen(false);
        }
      });
      window.addEventListener('resize', () => this.positionWeatherMenu());
      this.syncWeatherToggle();
    }

    const openChatBtns = [
      ...this.root.querySelectorAll<HTMLButtonElement>('[data-god-chat-open]'),
    ];
    for (const btn of openChatBtns) {
      btn.addEventListener('click', () => this.toggleGodChat());
    }

    const chatForm = this.godChatDock?.querySelector<HTMLFormElement>('[data-god-chat-form]');
    if (chatForm && callbacks.onGodChat) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = this.godChatInput?.value ?? '';
        const text = raw.trim();
        if (!text) return;
        if (this.godChatInput) this.godChatInput.value = '';
        callbacks.onGodChat!(text);
      });
      this.godChatDock?.querySelectorAll<HTMLButtonElement>('[data-god-prompt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const text = btn.dataset.godPrompt?.trim();
          if (!text) return;
          callbacks.onGodChat!(text);
        });
      });
    }
    this.godChatDock
      ?.querySelector('[data-god-chat-close]')
      ?.addEventListener('click', () => this.setGodChatOpen(false));
    this.godChatDock?.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.setGodChatOpen(false);
      }
    });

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
      <button type="button" data-vid-photo title="Cinematic photo (P)">Photo</button>
      <button type="button" data-vid-exit title="Leave Recording Mode (R)">Exit Rec</button>
    `;
    parent.appendChild(this.vidToolbar);
    this.vidRecordBtn = this.vidToolbar.querySelector('[data-vid-record]')!;
    this.vidClipsBtn = this.vidToolbar.querySelector('[data-vid-clips]')!;
    this.vidRecordBtn.addEventListener('click', () => callbacks.onVideoToggle?.());
    this.vidClipsBtn.addEventListener('click', () => callbacks.onClipsToggle?.());
    this.vidToolbar
      .querySelector('[data-vid-photo]')!
      .addEventListener('click', () => callbacks.onPhoto?.());
    this.vidToolbar
      .querySelector('[data-vid-exit]')!
      .addEventListener('click', () => callbacks.onRecModeToggle?.());

    this.root.querySelector('[data-photo]')!.addEventListener('click', () => {
      callbacks.onPhoto?.();
    });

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

    this.qualityBtn = this.root.querySelector('[data-quality]')!;
    this.qualityBtn.addEventListener('click', () => callbacks.onQualityToggle?.());
    this.syncQualityButton();
    this.wireViewPanel(callbacks);
  }

  /** Bind 3D View panel controls (no-op when the section is absent). */
  private wireViewPanel(callbacks: UiCallbacks): void {
    const panel = this.root.querySelector('[data-view-panel]');
    if (!panel || !callbacks.onViewSettingsChange) return;
    const emit = (patch: Record<string, unknown>): void => {
      callbacks.onViewSettingsChange?.(patch);
    };
    const time = panel.querySelector<HTMLSelectElement>('[data-view-time]');
    const clock = panel.querySelector<HTMLInputElement>('[data-view-clock]');
    const progress = panel.querySelector<HTMLInputElement>('[data-view-progress]');
    const freeze = panel.querySelector<HTMLInputElement>('[data-view-freeze]');
    const weather = panel.querySelector<HTMLSelectElement>('[data-view-weather]');
    const zoom = panel.querySelector<HTMLInputElement>('[data-view-zoom]');
    const overview = panel.querySelector<HTMLInputElement>('[data-view-overview]');
    const orbit = panel.querySelector<HTMLInputElement>('[data-view-orbit]');
    const bloom = panel.querySelector<HTMLInputElement>('[data-view-bloom]');
    const dof = panel.querySelector<HTMLInputElement>('[data-view-dof]');
    const fog = panel.querySelector<HTMLInputElement>('[data-view-fog]');
    const shadows = panel.querySelector<HTMLInputElement>('[data-view-shadows]');
    const wind = panel.querySelector<HTMLInputElement>('[data-view-wind]');
    const windLines = panel.querySelector<HTMLInputElement>('[data-view-wind-lines]');
    const manOutline = panel.querySelector<HTMLInputElement>('[data-view-man-outline]');
    const fadeTrees = panel.querySelector<HTMLInputElement>('[data-view-fade-trees]');
    const reset = panel.querySelector<HTMLButtonElement>('[data-view-reset]');

    const syncClockFromProgress = (p: number): void => {
      if (clock) clock.value = hoursToClockValue(progressToHours(p));
    };
    const syncProgressFromHours = (hours: number): void => {
      if (progress) progress.value = String(hoursToProgress(hours));
    };

    time?.addEventListener('change', () => {
      const mode = time.value;
      if (mode === 'auto') {
        emit({ timeMode: 'auto', freezeTime: false });
        return;
      }
      if (mode === 'manual') {
        const hours = parseClockValue(clock?.value ?? '12:00') ?? 12;
        syncProgressFromHours(hours);
        emit({
          timeMode: 'manual',
          dayProgress: hoursToProgress(hours),
          freezeTime: true,
        });
        return;
      }
      // Named presets lock lighting to fixed clock hours.
      const hours = PRESET_CLOCK_HOURS[mode] ?? 12;
      syncProgressFromHours(hours);
      syncClockFromProgress(hoursToProgress(hours));
      emit({ timeMode: mode, dayProgress: hoursToProgress(hours), freezeTime: true });
    });
    clock?.addEventListener('change', () => {
      const hours = parseClockValue(clock.value);
      if (hours === null) return;
      if (time) time.value = 'manual';
      if (freeze) freeze.checked = true;
      syncProgressFromHours(hours);
      emit({
        timeMode: 'manual',
        dayProgress: hoursToProgress(hours),
        freezeTime: true,
      });
    });
    progress?.addEventListener('input', () => {
      const p = Number(progress.value);
      syncClockFromProgress(p);
      if (time) time.value = 'manual';
      if (freeze) freeze.checked = true;
      emit({
        timeMode: 'manual',
        dayProgress: p,
        freezeTime: true,
      });
    });
    freeze?.addEventListener('change', () => {
      if (freeze.checked) {
        const hours = parseClockValue(clock?.value ?? '') ?? progressToHours(Number(progress?.value ?? 0));
        syncProgressFromHours(hours);
        syncClockFromProgress(hoursToProgress(hours));
        emit({
          freezeTime: true,
          timeMode: time?.value === 'auto' ? 'manual' : (time?.value ?? 'manual'),
          dayProgress: hoursToProgress(hours),
        });
        if (time && time.value === 'auto') time.value = 'manual';
      } else {
        if (time) time.value = 'auto';
        emit({ freezeTime: false, timeMode: 'auto' });
      }
    });
    weather?.addEventListener('change', () => emit({ weather: weather.value }));
    zoom?.addEventListener('input', () => emit({ baseRatio: Number(zoom.value) }));
    overview?.addEventListener('change', () => emit({ overview: overview.checked }));
    orbit?.addEventListener('change', () => emit({ orbit: orbit.checked }));
    bloom?.addEventListener('input', () => emit({ bloomStrength: Number(bloom.value) }));
    dof?.addEventListener('input', () => emit({ dofStrength: Number(dof.value) }));
    fog?.addEventListener('change', () => emit({ fogEnabled: fog.checked }));
    shadows?.addEventListener('change', () => emit({ shadowsEnabled: shadows.checked }));
    wind?.addEventListener('input', () => emit({ windStrength: Number(wind.value) }));
    windLines?.addEventListener('change', () =>
      emit({ windLinesEnabled: windLines.checked }),
    );
    manOutline?.addEventListener('change', () =>
      emit({ showManWhenHidden: manOutline.checked }),
    );
    fadeTrees?.addEventListener('change', () =>
      emit({ fadeTreesNearMan: fadeTrees.checked }),
    );
    reset?.addEventListener('click', () => callbacks.onViewSettingsReset?.());
  }

  /** Sync View panel inputs from stored settings. */
  applyViewSettingsToPanel(s: Record<string, unknown>): void {
    const panel = this.root.querySelector('[data-view-panel]');
    if (!panel) return;
    const setSelect = (sel: string, v: unknown) => {
      const el = panel.querySelector<HTMLSelectElement>(sel);
      if (el && typeof v === 'string') el.value = v;
    };
    const setRange = (sel: string, v: unknown) => {
      const el = panel.querySelector<HTMLInputElement>(sel);
      if (el && typeof v === 'number') el.value = String(v);
    };
    const setCheck = (sel: string, v: unknown) => {
      const el = panel.querySelector<HTMLInputElement>(sel);
      if (el && typeof v === 'boolean') el.checked = v;
    };
    setSelect('[data-view-time]', s.timeMode);
    setRange('[data-view-progress]', s.dayProgress);
    setCheck('[data-view-freeze]', s.freezeTime);
    const clockEl = panel.querySelector<HTMLInputElement>('[data-view-clock]');
    if (clockEl) {
      const mode = typeof s.timeMode === 'string' ? s.timeMode : 'auto';
      const presetH = PRESET_CLOCK_HOURS[mode];
      const hours =
        presetH !== undefined
          ? presetH
          : typeof s.dayProgress === 'number'
            ? progressToHours(s.dayProgress)
            : 12;
      clockEl.value = hoursToClockValue(hours);
    }
    setSelect('[data-view-weather]', s.weather);
    setRange('[data-view-zoom]', s.baseRatio);
    setCheck('[data-view-overview]', s.overview);
    setCheck('[data-view-orbit]', s.orbit);
    setRange('[data-view-bloom]', s.bloomStrength);
    setRange('[data-view-dof]', s.dofStrength);
    setCheck('[data-view-fog]', s.fogEnabled);
    setCheck('[data-view-shadows]', s.shadowsEnabled);
    setRange('[data-view-wind]', s.windStrength);
    setCheck('[data-view-wind-lines]', s.windLinesEnabled ?? true);
    setCheck('[data-view-man-outline]', s.showManWhenHidden ?? true);
    setCheck('[data-view-fade-trees]', s.fadeTreesNearMan ?? false);
  }

  /** Update the 3D quality label. */
  setQuality(quality: UiQuality): void {
    this.quality = quality;
    this.syncQualityButton();
  }

  private syncQualityButton(): void {
    this.qualityBtn.textContent =
      this.quality === 'high' ? 'Quality: High' : 'Quality: Low';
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
    setStatMeter(this.thirstMeter, stats.thirst);
    setStatMeter(this.hungerMeter, stats.hunger);
    setStatMeter(this.energyMeter, stats.energy);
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
        li.dataset.item = item;
        li.title = ITEM_LABELS[item];
        const label = document.createElement('span');
        label.textContent = ITEM_LABELS[item];
        li.append(createFindingIcon(item, 48), label);
      } else {
        li.setAttribute('aria-label', 'Empty slot');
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
    this.seedEl.textContent = `seed ${seed}`;
    if (this.seedInput) this.seedInput.value = String(seed);
  }

  /** HUD run label during Story mode (replaces the seed line). */
  setStoryTitle(title: string): void {
    this.seedEl.textContent = title;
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

  setPingMode(on: boolean): void {
    this.pingMode = on;
    if (this.pingBtn) {
      this.pingBtn.classList.toggle('active', on);
      this.pingBtn.textContent = on ? '💧 Click ground…' : '💧 Ping';
    }
  }

  isPingMode(): boolean {
    return this.pingMode;
  }

  /** Enable/disable the Empty button when the pack is bare. */
  setEmptyEnabled(on: boolean): void {
    if (!this.emptyBtn) return;
    this.emptyBtn.disabled = !on;
  }

  setGodWeather(mode: GodWeatherMode): void {
    this.godWeather = mode;
    this.syncWeatherToggle();
  }

  getGodWeather(): GodWeatherMode {
    return this.godWeather;
  }

  /** Extra weather icon (play-inventory toolbar). */
  bindWeatherToggle(btn: HTMLButtonElement | null): void {
    if (!btn || !this.weatherMenu || !this.onGodWeather) return;
    if (this.weatherToggles.includes(btn)) return;
    this.weatherToggles.push(btn);
    btn.setAttribute('aria-controls', this.weatherMenu.id);
    btn.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = this.weatherMenu!.hasAttribute('hidden') || this.weatherMenuAnchor !== btn;
      if (open) this.weatherMenuAnchor = btn;
      this.setWeatherMenuOpen(open);
    });
    this.syncWeatherToggle();
  }

  private setWeatherMenuOpen(open: boolean, restoreFocus = false): void {
    if (!this.weatherMenu) return;
    const anchor = this.weatherMenuAnchor;
    this.weatherMenu.hidden = !open;
    if (open) {
      this.positionWeatherMenu();
      this.weatherMenu.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
        ?.focus({ preventScroll: true });
    } else {
      this.weatherMenuAnchor = null;
      if (restoreFocus) anchor?.focus({ preventScroll: true });
    }
    for (const btn of this.weatherToggles) {
      btn.setAttribute('aria-expanded', open && this.weatherMenuAnchor === btn ? 'true' : 'false');
      btn.classList.toggle('is-open', open && this.weatherMenuAnchor === btn);
    }
  }

  private positionWeatherMenu(): void {
    const menu = this.weatherMenu;
    const anchor = this.weatherMenuAnchor;
    if (!menu || menu.hidden || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const above = rect.top - height - margin;
    const left = rect.left + (rect.width - width) / 2;
    menu.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
    const top = above >= margin ? above : rect.bottom + margin;
    menu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
  }

  private syncWeatherToggle(): void {
    const mode = this.godWeather;
    const label = GOD_WEATHER_LABELS[mode];
    const icon = GOD_WEATHER_ICONS[mode];
    for (const btn of this.weatherToggles) {
      btn.title = `Weather (${label})`;
      btn.setAttribute('aria-label', btn.title);
      btn.classList.toggle('active', mode !== 'auto');
      const img =
        btn.querySelector<HTMLImageElement>('[data-god-weather-icon]') ??
        btn.querySelector<HTMLImageElement>('img.play-inv-icon');
      if (img) img.src = icon;
    }
    this.weatherMenu
      ?.querySelectorAll<HTMLButtonElement>('[data-god-weather-opt]')
      .forEach((btn) => {
        const selected = btn.dataset.godWeatherOpt === mode;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
      });
  }

  /** Append a line to the god ↔ man chat transcript. */
  appendGodChat(role: 'god' | 'man', text: string): void {
    const log = this.godChatLog;
    if (!log) return;
    const line = text.trim();
    if (!line) return;
    const li = document.createElement('li');
    li.className = role === 'god' ? 'god-chat-god' : 'god-chat-man';
    const avatar = document.createElement('img');
    avatar.className = 'god-chat-avatar';
    avatar.src = role === 'god' ? '/ui/chat_panel/god_avatar.png' : '/ui/chat_panel/man_avatar.png';
    avatar.alt = '';
    avatar.draggable = false;
    const message = document.createElement('div');
    message.className = 'god-chat-message';
    const who = document.createElement('span');
    who.className = 'god-chat-who';
    who.textContent = role === 'god' ? 'God' : 'Man';
    const body = document.createElement('span');
    body.className = 'god-chat-text';
    body.textContent = line;
    message.append(who, body);
    li.append(avatar, message);
    log.appendChild(li);
    while (log.children.length > 40) log.firstElementChild?.remove();
    if (!this.godChatOpen) this.setGodChatOpen(true);
    log.scrollTop = log.scrollHeight;
  }

  clearGodChat(): void {
    this.godChatLog?.replaceChildren();
  }

  isGodChatOpen(): boolean {
    return this.godChatOpen;
  }

  toggleGodChat(): void {
    this.setGodChatOpen(!this.godChatOpen);
  }

  /** Open/close the floating Speak-to-him dock (god mode). */
  setGodChatOpen(on: boolean): void {
    if (!this.godChatDock || this.godChatOpen === on) return;
    const active = document.activeElement;
    if (on) {
      this.godChatOpener = active instanceof HTMLButtonElement && active.matches('[data-god-chat-open]')
        ? active
        : null;
    }
    this.godChatOpen = on;
    this.godChatDock.hidden = !on;
    this.godChatDock.classList.toggle('is-open', on);
    document.querySelectorAll<HTMLButtonElement>('[data-god-chat-open]').forEach((btn) => {
      btn.setAttribute('aria-expanded', on ? 'true' : 'false');
      btn.classList.toggle('is-open', on);
    });
    if (on) {
      this.godChatInput?.focus({ preventScroll: true });
    } else {
      if (this.godChatDock.contains(active)) this.godChatOpener?.focus({ preventScroll: true });
      this.godChatOpener = null;
    }
  }

  /**
   * Thought bubble sticky above the man. `screenX`/`screenY` are CSS viewport
   * pixels (from `Renderer3D.getManThoughtScreen`); font size stays fixed.
   */
  setThought(
    text: string | null,
    screenX?: number,
    screenY?: number,
  ): void {
    if (!text) {
      this.thoughtEl.hidden = true;
      this.thoughtEl.textContent = '';
      return;
    }
    this.thoughtEl.hidden = false;
    this.thoughtEl.textContent = text;
    if (screenX !== undefined && screenY !== undefined) {
      this.thoughtEl.style.left = `${screenX}px`;
      this.thoughtEl.style.top = `${screenY}px`;
    }
  }

  /** Hide full HUD chrome for recording mode (minimap/hover handled outside). */
  setRecordingMode(on: boolean): void {
    this.recModeOn = on;
    this.root.classList.toggle('rec-hidden', on);
    this.tooltipEl.classList.toggle('rec-hidden', on);
    this.thoughtEl.classList.toggle('rec-hidden', on);
    this.vidToolbar.hidden = !on;
    if (on) {
      this.setHoverLabel(null);
      this.clearDiscoveryToast();
    }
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

  /** Sync the volume slider (0..1) without firing onVolume. */
  setVolume(volume: number): void {
    const v = Math.min(1, Math.max(0, volume));
    this.volumeInput.value = String(Math.round(v * 100));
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
    this.setUnreadDiscoveries(0);
    this.clearDiscoveryToast();
  }

  setPlayLog(parent: HTMLElement | null, gifts?: readonly GenesisGift[]): void {
    if (parent && !this.playLog) {
      const details = document.createElement('details');
      details.id = 'play-story-log';
      details.className = 'log-panel';
      const title = document.createElement('summary');
      title.textContent = 'Discoveries';
      const badge = document.createElement('span');
      badge.className = 'play-log-unread';
      badge.hidden = true;
      title.append(' ', badge);
      details.addEventListener('toggle', () => {
        if (this.playLog === details && details.open) this.setUnreadDiscoveries(0);
      });
      details.append(title);
      parent.appendChild(details);
      this.playLog = details;
      this.playLogBadge = badge;
    } else if (!parent && this.playLog) {
      this.root.querySelector('.log-panel')!.appendChild(this.logEl);
      this.playLog.remove();
      this.playLog = null;
      this.playLogBadge = null;
      const wasChronicle = this.storyChronicle;
      this.storyChronicle = false;
      if (wasChronicle) {
        this.logEntries = this.logEntries.slice(0, 200);
        this.renderLogEntries();
      }
      this.unreadDiscoveries = 0;
      this.clearDiscoveryToast();
    }
    const details = this.playLog;
    if (!parent || !details) return;
    const wasChronicle = this.storyChronicle;
    this.storyChronicle = gifts !== undefined;
    details.classList.toggle('has-story-chronicle', this.storyChronicle);
    const title = details.querySelector('summary')!;
    title.firstChild!.textContent = gifts ? 'Chronicle' : 'Discoveries';
    if (gifts) {
      const sections = document.createElement('div');
      sections.className = 'story-chronicle';
      sections.tabIndex = 0;
      sections.setAttribute('role', 'region');
      sections.setAttribute('aria-label', 'Chronicle entries');
      const given = document.createElement('section');
      given.className = 'chronicle-given';
      const givenTitle = document.createElement('h2');
      givenTitle.textContent = 'Given';
      const givenList = document.createElement('ul');
      givenList.append(...gifts.map(createGenesisGift));
      given.append(givenTitle, givenList);
      const discovered = document.createElement('section');
      const discoveredTitle = document.createElement('h2');
      discoveredTitle.textContent = 'Discovered';
      discovered.append(discoveredTitle, this.logEl);
      sections.append(given, discovered);
      const footer = document.createElement('div');
      footer.className = 'chronicle-footer';
      const latest = document.createElement('button');
      latest.type = 'button';
      latest.textContent = 'Latest entry';
      latest.addEventListener('click', () => {
        sections.scrollTop = sections.scrollHeight;
      });
      footer.appendChild(latest);
      details.replaceChildren(title, sections, footer);
    } else {
      details.replaceChildren(title, this.logEl);
    }
    if (wasChronicle !== this.storyChronicle) this.renderLogEntries();
  }

  getLogEntries(): LogEntry[] {
    return this.logEntries.slice();
  }

  /** Saved entries are newest first, independently of presentation. */
  restoreLog(entries: LogEntry[]): void {
    this.clearLog();
    this.logEntries = entries.slice(0, 200);
    this.renderLogEntries();
  }

  private renderLogEntries(): void {
    const entries = this.storyChronicle ? [...this.logEntries].reverse() : this.logEntries;
    this.logEl.replaceChildren(...entries.map((entry) => this.makeLogLi(entry)));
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

  /** Record and announce a new tile, item, or recipe discovery. */
  logDiscovery(clockLabel: string, discovery: { type?: TileType; message?: string }): void {
    const { type, message } = discovery;
    const text = message ?? (type ? `Discovered ${(DISCOVERY_NAMES[type] ?? TILE_LABELS[type]).toUpperCase()}` : '');
    if (!text) return;
    this.pushLog('discovery', clockLabel, text);
    if (this.playLog && !this.playLog.open) {
      this.setUnreadDiscoveries(this.unreadDiscoveries + 1);
    }
    if (!this.canShowDiscoveryFeedback()) return;
    if (this.recentDiscoveries.has(text)) return;
    this.recentDiscoveries.add(text);
    this.majorDiscoveryInFrame ||= type === 'freshwater' || type === 'burningTree' ||
      type === 'campfire' || RECIPE_DISCOVERIES.has(text);
    if (this.discoveryToastFrame) return;
    this.discoveryToastFrame = requestAnimationFrame(() => {
      this.discoveryToastFrame = 0;
      const lines = [...this.recentDiscoveries];
      const visible = lines.slice(-4).map((finding) => {
        const row = document.createElement('div');
        row.className = 'finding-toast-row';
        const label = document.createElement('span');
        label.textContent = finding;
        row.append(createFindingIcon(finding, 64), label);
        return row;
      });
      this.discoveryToast.replaceChildren(...visible);
      if (lines.length > visible.length) {
        this.discoveryToast.prepend(`+${lines.length - visible.length} more in Discoveries`);
      }
      if (this.canShowDiscoveryFeedback()) gameAudio.playDiscovery(this.majorDiscoveryInFrame);
      this.majorDiscoveryInFrame = false;
      window.clearTimeout(this.discoveryToastTimer);
      this.discoveryToastTimer = window.setTimeout(() => this.clearDiscoveryToast(), 4500);
    });
  }

  clearDiscoveryToast(): void {
    cancelAnimationFrame(this.discoveryToastFrame);
    window.clearTimeout(this.discoveryToastTimer);
    this.discoveryToastFrame = 0;
    this.discoveryToastTimer = 0;
    this.majorDiscoveryInFrame = false;
    this.recentDiscoveries.clear();
    this.discoveryToast.textContent = '';
  }

  private setUnreadDiscoveries(count: number): void {
    this.unreadDiscoveries = count;
    if (!this.playLogBadge) return;
    this.playLogBadge.textContent = count ? `${count} new` : '';
    this.playLogBadge.hidden = count === 0;
  }

  private canShowDiscoveryFeedback(): boolean {
    return !this.recModeOn && !this.root.parentElement?.matches(
      '.cine-capturing, .photo-capturing, .app-menu, .app-exit, .app-settings',
    );
  }

  logMessage(clockLabel: string, message: string): void {
    this.pushLog('msg', clockLabel, message);
  }

  /** World events (lightning, god strike) — gold, with full clock label. */
  logEvent(clockLabel: string, message: string): void {
    this.pushLog('event', clockLabel, message);
    if (!this.canShowDiscoveryFeedback()) return;
    queueMicrotask(() => {
      if (!this.discoveryToastFrame && this.canShowDiscoveryFeedback()) gameAudio.playChronicleWrite();
    });
  }

  private pushLog(kind: LogKind, clock: string, text: string): void {
    const entry: LogEntry = { kind, clock, text };
    this.logEntries.unshift(entry);
    if (this.storyChronicle) {
      const scroll = this.playLog?.open
        ? this.playLog.querySelector<HTMLElement>('.story-chronicle')
        : null;
      const atEnd = scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 12;
      this.logEl.appendChild(this.makeLogLi(entry));
      if (atEnd) scroll.scrollTop = scroll.scrollHeight;
      return;
    }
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
    if (this.storyChronicle) {
      li.classList.add('chronicle-entry');
      const clock = document.createElement('span');
      clock.className = 'chronicle-entry-clock';
      clock.textContent = entry.clock;
      const text = document.createElement('span');
      text.textContent = entry.text;
      li.append(clock, ' ', text);
    } else {
      li.textContent = `${entry.clock}: ${entry.text}`;
    }
    if (this.storyChronicle && (entry.kind === 'discovery' ||
      (entry.kind === 'event' && getFindingIcon(entry.text) !== FINDING_PLACEHOLDER))) {
      li.classList.add('finding-chronicle-row');
      li.prepend(createFindingIcon(entry.text, 32));
    }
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

const DISCOVERY_NAMES: Partial<Record<TileType, string>> = {
  berry: 'Berry',
  poisonBerry: 'Red berry',
  burningTree: 'Fire',
  burntStump: 'Ash',
};

const RECIPE_DISCOVERIES = new Set(
  [...RECIPES, ...WORLD_RECIPES, ...PLACE_RECIPES].map((recipe) => `Discovered ${recipe.name.toUpperCase()}`),
);

/** View-panel preset clock hours (matches DayCycles PRESET_HOURS). */
const PRESET_CLOCK_HOURS: Record<string, number> = {
  day: 12,
  dusk: 18,
  night: 0,
  dawn: 5,
};

/** Progress 0 = noon → hours in [0, 24). */
function progressToHours(progress: number): number {
  const p = ((progress % 1) + 1) % 1;
  return (p * 24 + 12) % 24;
}

/** Hours in [0, 24) → progress with 0 = noon. */
function hoursToProgress(hours: number): number {
  const h = ((hours % 24) + 24) % 24;
  return (((h - 12) / 24) + 1) % 1;
}

function hoursToClockValue(hours: number): string {
  const h = Math.floor(((hours % 24) + 24) % 24);
  const m = Math.round((hours - Math.floor(hours)) * 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Parse `HH:MM` / `H:MM` → hours, or null. */
function parseClockValue(raw: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
  return h + min / 60;
}
import { createGenesisGift, type GenesisGift } from './story/genesis';
