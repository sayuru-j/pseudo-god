/** Main menu + in-game pause overlay (DOM only). */

export interface MainMenuCallbacks {
  onAdventureStart: (seed: number) => void;
  /** Start a Story pack by name (e.g. `"example"`). */
  onStoryStart: (name: string) => void;
  onOpenRecorderSettings: () => void;
  rollSeed: () => number;
}

export interface PauseMenuCallbacks {
  onResume: () => void;
  onRestart: () => void;
  onMainMenu: () => void;
}

const ADVENTURE_DEFAULT_SEED = 69;

/**
 * Title screen over the 3D backdrop. Adventure opens a seed sub-panel;
 * Story loads the example pack; Recorder settings opens the cine panel.
 */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly adventurePanel: HTMLElement;
  private readonly mainNav: HTMLElement;
  private readonly seedInput: HTMLInputElement;
  private readonly callbacks: MainMenuCallbacks;
  private open = false;

  constructor(parent: HTMLElement, callbacks: MainMenuCallbacks) {
    this.callbacks = callbacks;
    this.root = document.createElement('div');
    this.root.id = 'main-menu';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'main-menu-title');
    this.root.innerHTML = `
      <div class="menu-card">
        <img class="menu-frame-art" src="/ui/menu_frame.png" alt="" draggable="false" />
        <div class="menu-card-inner">
          <h1 id="main-menu-title" class="menu-title">
            <img
              class="menu-title-art"
              src="/ui/logo_with_title.png"
              alt="Tales of Pseudo God"
              draggable="false"
            />
          </h1>
          <nav class="menu-nav" aria-label="Main menu">
            <button type="button" class="menu-btn" data-menu-adventure>Adventure</button>
            <button type="button" class="menu-btn" data-menu-story>Story</button>
            <button type="button" class="menu-btn" data-menu-recorder>Recorder settings</button>
          </nav>
          <div class="menu-adventure" data-adventure-panel hidden>
            <label class="menu-seed-label">Seed
              <input type="number" data-adventure-seed min="0" step="1" value="${ADVENTURE_DEFAULT_SEED}" />
            </label>
            <div class="menu-adventure-actions">
              <button type="button" class="menu-btn" data-adventure-random>Random</button>
              <button type="button" class="menu-btn menu-primary" data-adventure-start>Start</button>
              <button type="button" class="menu-btn" data-adventure-back>Back</button>
            </div>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.adventurePanel = this.root.querySelector('[data-adventure-panel]')!;
    this.mainNav = this.root.querySelector('[aria-label="Main menu"]')!;
    this.seedInput = this.root.querySelector('[data-adventure-seed]')!;

    this.root.querySelector('[data-menu-adventure]')!.addEventListener('click', () => {
      this.showAdventurePanel(true);
    });
    this.root.querySelector('[data-menu-story]')!.addEventListener('click', () => {
      this.callbacks.onStoryStart('example');
    });
    this.root.querySelector('[data-menu-recorder]')!.addEventListener('click', () => {
      this.callbacks.onOpenRecorderSettings();
    });
    this.root.querySelector('[data-adventure-random]')!.addEventListener('click', () => {
      this.seedInput.value = String(this.callbacks.rollSeed() >>> 0);
      this.seedInput.focus();
    });
    this.root.querySelector('[data-adventure-start]')!.addEventListener('click', () => {
      this.emitStart();
    });
    this.root.querySelector('[data-adventure-back]')!.addEventListener('click', () => {
      this.showAdventurePanel(false);
      (this.root.querySelector('[data-menu-adventure]') as HTMLButtonElement).focus();
    });
    this.seedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.emitStart();
      }
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  isAdventureOpen(): boolean {
    return !this.adventurePanel.hidden;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (on) {
      this.showAdventurePanel(false);
      this.seedInput.value = String(ADVENTURE_DEFAULT_SEED);
      queueMicrotask(() => {
        (this.root.querySelector('[data-menu-adventure]') as HTMLButtonElement | null)?.focus();
      });
    }
  }

  /** Close the Adventure seed panel (Esc). */
  closeAdventurePanel(): void {
    if (!this.adventurePanel.hidden) this.showAdventurePanel(false);
  }

  private showAdventurePanel(on: boolean): void {
    this.adventurePanel.hidden = !on;
    // Hide main nav while picking a seed so the frame stays centered (no scrollbar).
    this.mainNav.hidden = on;
    if (on) {
      queueMicrotask(() => this.seedInput.focus());
    }
  }

  private emitStart(): void {
    const raw = Number(this.seedInput.value);
    const seed = Number.isFinite(raw) ? raw >>> 0 : ADVENTURE_DEFAULT_SEED;
    this.callbacks.onAdventureStart(seed);
  }
}

/** Esc pause overlay: Resume / Restart / Main menu. */
export class PauseMenu {
  readonly root: HTMLElement;
  private readonly callbacks: PauseMenuCallbacks;
  private open = false;

  constructor(parent: HTMLElement, callbacks: PauseMenuCallbacks) {
    this.callbacks = callbacks;
    this.root = document.createElement('div');
    this.root.id = 'pause-menu';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'pause-menu-title');
    this.root.innerHTML = `
      <div class="menu-card menu-card-pause">
        <img class="menu-frame-art" src="/ui/menu_frame.png" alt="" draggable="false" />
        <div class="menu-card-inner">
          <h2 id="pause-menu-title">Paused</h2>
          <nav class="menu-nav" aria-label="Pause menu">
            <button type="button" class="menu-btn menu-primary" data-pause-resume>Resume</button>
            <button type="button" class="menu-btn" data-pause-restart>Restart</button>
            <button type="button" class="menu-btn" data-pause-main>Main menu</button>
          </nav>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.root.querySelector('[data-pause-resume]')!.addEventListener('click', () => {
      this.callbacks.onResume();
    });
    this.root.querySelector('[data-pause-restart]')!.addEventListener('click', () => {
      this.callbacks.onRestart();
    });
    this.root.querySelector('[data-pause-main]')!.addEventListener('click', () => {
      this.callbacks.onMainMenu();
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (on) {
      queueMicrotask(() => {
        (this.root.querySelector('[data-pause-resume]') as HTMLButtonElement | null)?.focus();
      });
    }
  }
}
