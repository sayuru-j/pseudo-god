/** Main menu + in-game pause overlay (DOM only). */

import { loadStoryIndex, type StoryIndexEntry } from './story/storyIndex';

export interface MainMenuCallbacks {
  onAdventureStart: (seed: number) => void;
  /** Start a Story pack by id (same as `?story=<id>`). */
  onStoryStart: (id: string) => void;
  /** Open the map editor with a blank sea map. */
  onEditorNew: (size: number) => void;
  /** Open the map editor loading `/stories/<id>/map.json`. */
  onEditorOpen: (id: string) => void;
  /** Open an empty Three.js environment. */
  onPlay: () => void;
  onOpenRecorderSettings: () => void;
  rollSeed: () => number;
}

const EDITOR_DEFAULT_SIZE = 48;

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
  private readonly editorPanel: HTMLElement;
  private readonly storyList: HTMLElement;
  private readonly editorStoryList: HTMLElement;
  private readonly storyStartBtn: HTMLButtonElement;
  private readonly editorOpenBtn: HTMLButtonElement;
  private readonly editorSizeInput: HTMLInputElement;
  private readonly mainNav: HTMLElement;
  private readonly seedInput: HTMLInputElement;
  private readonly callbacks: MainMenuCallbacks;
  private open = false;
  private stories: StoryIndexEntry[] = [];
  private selectedStoryId: string | null = null;
  private selectedEditorStoryId: string | null = null;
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
            <button type="button" class="menu-btn" data-menu-play>Play</button>
            <button type="button" class="menu-btn" data-menu-adventure>Adventure</button>
            <button type="button" class="menu-btn" data-menu-story>Story</button>
            <button type="button" class="menu-btn" data-menu-editor>Editor</button>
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
          <div class="menu-editor" data-editor-panel hidden>
            <label class="menu-seed-label">New map size
              <input type="number" data-editor-size min="16" max="128" step="1" value="${EDITOR_DEFAULT_SIZE}" />
            </label>
            <div class="menu-adventure-actions">
              <button type="button" class="menu-btn menu-primary" data-editor-new>New map</button>
            </div>
            <p class="menu-editor-heading">Open story map</p>
            <div class="menu-story-list" data-editor-story-list role="listbox" aria-label="Story maps"></div>
            <div class="menu-adventure-actions">
              <button type="button" class="menu-btn menu-primary" data-editor-open disabled>Open</button>
              <button type="button" class="menu-btn" data-editor-back>Back</button>
            </div>
          </div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.adventurePanel = this.root.querySelector('[data-adventure-panel]')!;
    this.storyPanel = this.root.querySelector('[data-story-panel]')!;
    this.editorPanel = this.root.querySelector('[data-editor-panel]')!;
    this.storyList = this.root.querySelector('[data-story-list]')!;
    this.editorStoryList = this.root.querySelector('[data-editor-story-list]')!;
    this.storyStartBtn = this.root.querySelector('[data-story-start]')!;
    this.editorOpenBtn = this.root.querySelector('[data-editor-open]')!;
    this.editorSizeInput = this.root.querySelector('[data-editor-size]')!;
    this.mainNav = this.root.querySelector('[aria-label="Main menu"]')!;
    this.seedInput = this.root.querySelector('[data-adventure-seed]')!;

    this.root.querySelector('[data-menu-play]')!.addEventListener('click', () => {
      this.callbacks.onPlay();
    });
    this.root.querySelector('[data-menu-adventure]')!.addEventListener('click', () => {
      this.setSubPanel('adventure');
      queueMicrotask(() => this.seedInput.focus());
    });
    this.root.querySelector('[data-menu-story]')!.addEventListener('click', () => {
      void this.openStoryPanel();
    });
    this.root.querySelector('[data-menu-editor]')!.addEventListener('click', () => {
      void this.openEditorPanel();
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
    this.root.querySelector('[data-editor-new]')!.addEventListener('click', () => {
      this.emitEditorNew();
    });
    this.editorOpenBtn.addEventListener('click', () => {
      this.emitEditorOpen();
    });
    this.root.querySelector('[data-editor-back]')!.addEventListener('click', () => {
      this.setSubPanel('none');
      (this.root.querySelector('[data-menu-editor]') as HTMLButtonElement).focus();
    });
    this.seedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.emitStart();
      }
    });
    this.editorSizeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.emitEditorNew();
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

  isEditorOpen(): boolean {
    return !this.editorPanel.hidden;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (on) {
      this.setSubPanel('none');
      this.seedInput.value = String(ADVENTURE_DEFAULT_SEED);
      this.editorSizeInput.value = String(EDITOR_DEFAULT_SIZE);
      queueMicrotask(() => {
        (this.root.querySelector('[data-menu-adventure]') as HTMLButtonElement | null)?.focus();
      });
    }
  }

  /** Close Adventure / Story / Editor sub-panels (Esc). */
  closeAdventurePanel(): void {
    if (
      !this.adventurePanel.hidden ||
      !this.storyPanel.hidden ||
      !this.editorPanel.hidden
    ) {
      this.setSubPanel('none');
    }
  }

  private async ensureIndex(): Promise<void> {
    if (this.indexLoaded) return;
    this.stories = await loadStoryIndex();
    this.indexLoaded = true;
  }

  private async openStoryPanel(): Promise<void> {
    this.setSubPanel('story');
    this.storyList.innerHTML = '<p class="menu-story-empty">Loading…</p>';
    this.storyStartBtn.disabled = true;
    await this.ensureIndex();
    this.renderStoryList();
  }

  private async openEditorPanel(): Promise<void> {
    this.setSubPanel('editor');
    this.editorStoryList.innerHTML = '<p class="menu-story-empty">Loading…</p>';
    this.editorOpenBtn.disabled = true;
    await this.ensureIndex();
    this.renderEditorStoryList();
    queueMicrotask(() => this.editorSizeInput.focus());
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

  private renderEditorStoryList(): void {
    this.editorStoryList.replaceChildren();
    if (this.stories.length === 0) {
      this.selectedEditorStoryId = null;
      this.editorOpenBtn.disabled = true;
      const empty = document.createElement('p');
      empty.className = 'menu-story-empty';
      empty.textContent = 'No stories yet';
      this.editorStoryList.appendChild(empty);
      return;
    }

    if (
      !this.selectedEditorStoryId ||
      !this.stories.some((s) => s.id === this.selectedEditorStoryId)
    ) {
      this.selectedEditorStoryId = this.stories[0]!.id;
    }
    this.editorOpenBtn.disabled = false;

    for (const entry of this.stories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-story-item';
      btn.setAttribute('role', 'option');
      btn.dataset.storyId = entry.id;
      const selected = entry.id === this.selectedEditorStoryId;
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
        this.selectedEditorStoryId = entry.id;
        this.renderEditorStoryList();
      });
      btn.addEventListener('dblclick', () => {
        this.selectedEditorStoryId = entry.id;
        this.emitEditorOpen();
      });
      this.editorStoryList.appendChild(btn);
    }
  }

  private setSubPanel(which: 'none' | 'adventure' | 'story' | 'editor'): void {
    this.adventurePanel.hidden = which !== 'adventure';
    this.storyPanel.hidden = which !== 'story';
    this.editorPanel.hidden = which !== 'editor';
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

  private emitEditorNew(): void {
    const raw = Number(this.editorSizeInput.value);
    let size = Number.isFinite(raw) ? Math.floor(raw) : EDITOR_DEFAULT_SIZE;
    size = Math.min(128, Math.max(16, size));
    this.editorSizeInput.value = String(size);
    this.callbacks.onEditorNew(size);
  }

  private emitEditorOpen(): void {
    if (!this.selectedEditorStoryId) return;
    this.callbacks.onEditorOpen(this.selectedEditorStoryId);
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
