/** Main menu + in-game pause overlay (DOM only). */

import { loadStoryIndex, type StoryIndexEntry } from './story/storyIndex';

export interface MainMenuCallbacks {
  onAdventureStart: (seed: number) => void;
  /** Start a Story pack by id (same as `?story=<id>`). */
  onStoryStart: (id: string) => void;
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
 * Story opens a catalog panel; Recorder settings opens the cine panel.
 */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly adventurePanel: HTMLElement;
  private readonly storyPanel: HTMLElement;
  private readonly storyList: HTMLElement;
  private readonly storyStartBtn: HTMLButtonElement;
  private readonly mainNav: HTMLElement;
  private readonly seedInput: HTMLInputElement;
  private readonly callbacks: MainMenuCallbacks;
  private open = false;
  private stories: StoryIndexEntry[] = [];
  private selectedStoryId: string | null = null;
  private indexLoaded = false;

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
          <div class="menu-story" data-story-panel hidden>
            <div class="menu-story-list" data-story-list role="listbox" aria-label="Stories"></div>
            <div class="menu-adventure-actions">
              <button type="button" class="menu-btn menu-primary" data-story-start disabled>Start</button>
              <button type="button" class="menu-btn" data-story-back>Back</button>
            </div>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.adventurePanel = this.root.querySelector('[data-adventure-panel]')!;
    this.storyPanel = this.root.querySelector('[data-story-panel]')!;
    this.storyList = this.root.querySelector('[data-story-list]')!;
    this.storyStartBtn = this.root.querySelector('[data-story-start]')!;
    this.mainNav = this.root.querySelector('[aria-label="Main menu"]')!;
    this.seedInput = this.root.querySelector('[data-adventure-seed]')!;

    this.root.querySelector('[data-menu-adventure]')!.addEventListener('click', () => {
      this.setSubPanel('adventure');
      queueMicrotask(() => this.seedInput.focus());
    });
    this.root.querySelector('[data-menu-story]')!.addEventListener('click', () => {
      void this.openStoryPanel();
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
      this.setSubPanel('none');
      (this.root.querySelector('[data-menu-adventure]') as HTMLButtonElement).focus();
    });
    this.storyStartBtn.addEventListener('click', () => {
      this.emitStoryStart();
    });
    this.root.querySelector('[data-story-back]')!.addEventListener('click', () => {
      this.setSubPanel('none');
      (this.root.querySelector('[data-menu-story]') as HTMLButtonElement).focus();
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

  isStoryOpen(): boolean {
    return !this.storyPanel.hidden;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (on) {
      this.setSubPanel('none');
      this.seedInput.value = String(ADVENTURE_DEFAULT_SEED);
      queueMicrotask(() => {
        (this.root.querySelector('[data-menu-adventure]') as HTMLButtonElement | null)?.focus();
      });
    }
  }

  /** Close Adventure / Story sub-panels (Esc). */
  closeAdventurePanel(): void {
    if (!this.adventurePanel.hidden || !this.storyPanel.hidden) {
      this.setSubPanel('none');
    }
  }

  private async openStoryPanel(): Promise<void> {
    this.setSubPanel('story');
    if (!this.indexLoaded) {
      this.storyList.innerHTML = '<p class="menu-story-empty">Loading…</p>';
      this.storyStartBtn.disabled = true;
      this.stories = await loadStoryIndex();
      this.indexLoaded = true;
    }
    this.renderStoryList();
  }

  private renderStoryList(): void {
    this.storyList.replaceChildren();
    if (this.stories.length === 0) {
      this.selectedStoryId = null;
      this.storyStartBtn.disabled = true;
      const empty = document.createElement('p');
      empty.className = 'menu-story-empty';
      empty.textContent = 'No stories yet';
      this.storyList.appendChild(empty);
      queueMicrotask(() => {
        (this.root.querySelector('[data-story-back]') as HTMLButtonElement | null)?.focus();
      });
      return;
    }

    if (
      !this.selectedStoryId ||
      !this.stories.some((s) => s.id === this.selectedStoryId)
    ) {
      this.selectedStoryId = this.stories[0]!.id;
    }
    this.storyStartBtn.disabled = false;

    for (const entry of this.stories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-story-item';
      btn.setAttribute('role', 'option');
      btn.dataset.storyId = entry.id;
      const selected = entry.id === this.selectedStoryId;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.innerHTML = `
        <span class="menu-story-item-title"></span>
        <span class="menu-story-item-desc"></span>
      `;
      btn.querySelector('.menu-story-item-title')!.textContent = entry.title;
      btn.querySelector('.menu-story-item-desc')!.textContent =
        entry.description || '';
      btn.addEventListener('click', () => {
        this.selectedStoryId = entry.id;
        this.renderStoryList();
      });
      btn.addEventListener('dblclick', () => {
        this.selectedStoryId = entry.id;
        this.emitStoryStart();
      });
      this.storyList.appendChild(btn);
    }

    queueMicrotask(() => {
      const sel = this.storyList.querySelector(
        '.menu-story-item.selected',
      ) as HTMLButtonElement | null;
      sel?.focus();
    });
  }

  private setSubPanel(which: 'none' | 'adventure' | 'story'): void {
    this.adventurePanel.hidden = which !== 'adventure';
    this.storyPanel.hidden = which !== 'story';
    this.mainNav.hidden = which !== 'none';
  }

  private emitStart(): void {
    const raw = Number(this.seedInput.value);
    const seed = Number.isFinite(raw) ? raw >>> 0 : ADVENTURE_DEFAULT_SEED;
    this.callbacks.onAdventureStart(seed);
  }

  private emitStoryStart(): void {
    if (!this.selectedStoryId) return;
    this.callbacks.onStoryStart(this.selectedStoryId);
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
