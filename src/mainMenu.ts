/** Main menu + in-game pause overlay (DOM only). */

import { gameAudio } from './audio';
import { loadPlaySettings, savePlaySettings } from './playSettings';
import { loadStoryIndex, type StoryIndexEntry } from './story/storyIndex';

const MENU_HOVER_SEL =
  'button.menu-link, button.menu-btn, button.menu-story-item, .menu-options-row';

/** Graphics prefs shared by main-menu Options and in-game Settings. */
export interface MenuGraphicsState {
  qualityHigh: boolean;
  shadows: boolean;
  fog: boolean;
  bloom: boolean;
}

export interface MainMenuCallbacks {
  onAdventureStart: (seed: number) => void;
  /** Start a Story pack by id (same as `?story=<id>`). */
  onStoryStart: (id: string) => void;
  /** Open the map editor with a blank sea map. */
  onEditorNew: (size: number) => void;
  /** Open the map editor loading `/stories/<id>/map.json`. */
  onEditorOpen: (id: string) => void;
  /** Open empty Play (manual WASD sandbox). */
  onPlay: () => void;
  onOpenRecorderSettings: () => void;
  rollSeed: () => number;
  getMuted: () => boolean;
  onMuteChange: (muted: boolean) => void;
  onShowDevToolsChange: (on: boolean) => void;
  getGraphics: () => MenuGraphicsState;
  onGraphicsChange: (patch: Partial<MenuGraphicsState>) => void;
}

const EDITOR_DEFAULT_SIZE = 48;

export interface PauseMenuCallbacks {
  onResume: () => void;
  onRestart: () => void;
  onMainMenu: () => void;
  /** Editor playtest: leave the test and return to the map editor. */
  onBackToEditor?: () => void;
}

export type PauseMenuMode = {
  showRestart: boolean;
  showBackToEditor: boolean;
};

const ADVENTURE_DEFAULT_SEED = 69;

/**
 * Title screen over the 3D backdrop.
 * Play (Manual) → sandbox; Play (A.I) → Story catalog; Options → prefs;
 * Editor / Recorder settings hidden for now (DOM + handlers kept).
 */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly adventurePanel: HTMLElement;
  private readonly storyPanel: HTMLElement;
  private readonly editorPanel: HTMLElement;
  private readonly optionsPanel: HTMLElement;
  private readonly storyList: HTMLElement;
  private readonly editorStoryList: HTMLElement;
  private readonly storyStartBtn: HTMLButtonElement;
  private readonly editorOpenBtn: HTMLButtonElement;
  private readonly editorSizeInput: HTMLInputElement;
  private readonly optionsMute: HTMLInputElement;
  private readonly optionsDevTools: HTMLInputElement;
  private readonly optionsQuality: HTMLInputElement;
  private readonly optionsShadows: HTMLInputElement;
  private readonly optionsFog: HTMLInputElement;
  private readonly optionsBloom: HTMLInputElement;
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
      <div class="menu-shell">
        <div class="menu-vignette" aria-hidden="true"></div>
        <header class="menu-brand">
          <h1 id="main-menu-title" class="menu-title">
            <img
              class="menu-title-art"
              src="/ui/logo_with_title.png"
              alt="Tales of Pseudo God"
              draggable="false"
            />
          </h1>
        </header>
        <nav class="menu-nav" aria-label="Main menu">
          <button type="button" class="menu-link" data-menu-play>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Play (Manual)</span>
          </button>
          <button type="button" class="menu-link" data-menu-play-ai>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Play (A.I)</span>
          </button>
          <button type="button" class="menu-link" data-menu-options>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Options</span>
          </button>
          <button type="button" class="menu-link" data-menu-story hidden>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Story</span>
          </button>
          <button type="button" class="menu-link" data-menu-editor hidden>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Editor</span>
          </button>
          <button type="button" class="menu-link" data-menu-recorder hidden>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Recorder settings</span>
          </button>
        </nav>
        <div class="menu-panels">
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
            <div class="menu-story-list" data-story-list role="listbox" aria-label="Play (A.I) stories"></div>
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
        <nav class="menu-options" data-options-panel hidden aria-label="Options">
          <p class="menu-options-heading">Options</p>
          <label class="menu-options-row">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-mute />
            <span class="menu-link-label">Mute audio</span>
          </label>
          <label class="menu-options-row">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-devtools />
            <span class="menu-link-label">Show dev tools</span>
          </label>
          <p class="menu-options-heading menu-options-subhead">Graphics</p>
          <label class="menu-options-row is-quality">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-quality />
            <span class="menu-link-label">Quality</span>
          </label>
          <label class="menu-options-row">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-shadows />
            <span class="menu-link-label">Shadows</span>
          </label>
          <label class="menu-options-row">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-fog />
            <span class="menu-link-label">Fog</span>
          </label>
          <label class="menu-options-row">
            <span class="menu-link-mark" aria-hidden="true"></span>
            <input type="checkbox" data-options-bloom />
            <span class="menu-link-label">Bloom</span>
          </label>
          <button type="button" class="menu-link" data-options-back>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Back</span>
          </button>
        </nav>
      </div>
    `;
    parent.appendChild(this.root);

    this.adventurePanel = this.root.querySelector('[data-adventure-panel]')!;
    this.storyPanel = this.root.querySelector('[data-story-panel]')!;
    this.editorPanel = this.root.querySelector('[data-editor-panel]')!;
    this.optionsPanel = this.root.querySelector('[data-options-panel]')!;
    this.storyList = this.root.querySelector('[data-story-list]')!;
    this.editorStoryList = this.root.querySelector('[data-editor-story-list]')!;
    this.storyStartBtn = this.root.querySelector('[data-story-start]')!;
    this.editorOpenBtn = this.root.querySelector('[data-editor-open]')!;
    this.editorSizeInput = this.root.querySelector('[data-editor-size]')!;
    this.optionsMute = this.root.querySelector('[data-options-mute]')!;
    this.optionsDevTools = this.root.querySelector('[data-options-devtools]')!;
    this.optionsQuality = this.root.querySelector('[data-options-quality]')!;
    this.optionsShadows = this.root.querySelector('[data-options-shadows]')!;
    this.optionsFog = this.root.querySelector('[data-options-fog]')!;
    this.optionsBloom = this.root.querySelector('[data-options-bloom]')!;
    this.mainNav = this.root.querySelector('[aria-label="Main menu"]')!;
    this.seedInput = this.root.querySelector('[data-adventure-seed]')!;

    this.root.querySelector('[data-menu-play]')!.addEventListener('click', () => {
      this.callbacks.onPlay();
    });
    this.root.querySelector('[data-menu-play-ai]')!.addEventListener('click', () => {
      void this.openStoryPanel();
    });
    this.root.querySelector('[data-menu-options]')!.addEventListener('click', () => {
      this.openOptionsPanel();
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
    this.optionsMute.addEventListener('change', () => {
      this.callbacks.onMuteChange(this.optionsMute.checked);
    });
    this.optionsDevTools.addEventListener('change', () => {
      const on = this.optionsDevTools.checked;
      savePlaySettings({ showDevTools: on });
      this.callbacks.onShowDevToolsChange(on);
    });
    this.optionsQuality.addEventListener('change', () => {
      this.callbacks.onGraphicsChange({
        qualityHigh: this.optionsQuality.checked,
      });
    });
    this.optionsShadows.addEventListener('change', () => {
      this.callbacks.onGraphicsChange({ shadows: this.optionsShadows.checked });
    });
    this.optionsFog.addEventListener('change', () => {
      this.callbacks.onGraphicsChange({ fog: this.optionsFog.checked });
    });
    this.optionsBloom.addEventListener('change', () => {
      this.callbacks.onGraphicsChange({ bloom: this.optionsBloom.checked });
    });
    this.root.querySelector('[data-options-back]')!.addEventListener('click', () => {
      this.setSubPanel('none');
      (this.root.querySelector('[data-menu-options]') as HTMLButtonElement).focus();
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
      (this.root.querySelector('[data-menu-play-ai]') as HTMLButtonElement).focus();
    });
    this.storyStartBtn.addEventListener('click', () => {
      this.emitStoryStart();
    });
    this.root.querySelector('[data-story-back]')!.addEventListener('click', () => {
      this.setSubPanel('none');
      (this.root.querySelector('[data-menu-play-ai]') as HTMLButtonElement).focus();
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

    // First gesture unlocks Web Audio so title music can start.
    this.root.addEventListener('pointerdown', () => {
      void gameAudio.unlock();
    });
    this.root.addEventListener('pointerover', (e) => {
      const el = (e.target as Element | null)?.closest?.(MENU_HOVER_SEL);
      if (!el || !this.root.contains(el)) return;
      const from = (e.relatedTarget as Element | null)?.closest?.(MENU_HOVER_SEL);
      if (from === el) return;
      void gameAudio.unlock();
      gameAudio.playMenuUi('hover');
    });
    this.root.addEventListener(
      'click',
      (e) => {
        const btn = (e.target as Element | null)?.closest?.('button');
        if (!btn || !this.root.contains(btn)) return;
        void gameAudio.unlock();
        const back =
          btn.hasAttribute('data-adventure-back') ||
          btn.hasAttribute('data-story-back') ||
          btn.hasAttribute('data-editor-back') ||
          btn.hasAttribute('data-options-back');
        gameAudio.playMenuUi(back ? 'back' : 'click');
      },
      true,
    );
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

  isOptionsOpen(): boolean {
    return !this.optionsPanel.hidden;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (on) {
      this.setSubPanel('none');
      this.seedInput.value = String(ADVENTURE_DEFAULT_SEED);
      this.editorSizeInput.value = String(EDITOR_DEFAULT_SIZE);
      queueMicrotask(() => {
        (this.root.querySelector('[data-menu-play]') as HTMLButtonElement | null)?.focus();
      });
    }
  }

  /** Close seed / Story / Editor / Options sub-panels (Esc). */
  closeAdventurePanel(): void {
    if (
      !this.adventurePanel.hidden ||
      !this.storyPanel.hidden ||
      !this.editorPanel.hidden ||
      !this.optionsPanel.hidden
    ) {
      gameAudio.playMenuUi('back');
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

  private openOptionsPanel(): void {
    this.setSubPanel('options');
    this.optionsMute.checked = this.callbacks.getMuted();
    this.optionsDevTools.checked = loadPlaySettings().showDevTools;
    const g = this.callbacks.getGraphics();
    this.optionsQuality.checked = g.qualityHigh;
    this.optionsShadows.checked = g.shadows;
    this.optionsFog.checked = g.fog;
    this.optionsBloom.checked = g.bloom;
    queueMicrotask(() => this.optionsMute.focus());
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

  private setSubPanel(
    which: 'none' | 'adventure' | 'story' | 'editor' | 'options',
  ): void {
    this.adventurePanel.hidden = which !== 'adventure';
    this.storyPanel.hidden = which !== 'story';
    this.editorPanel.hidden = which !== 'editor';
    this.optionsPanel.hidden = which !== 'options';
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

/** Esc exit overlay: Resume / optional Restart / Go to main menu. */
export class PauseMenu {
  readonly root: HTMLElement;
  private readonly callbacks: PauseMenuCallbacks;
  private readonly restartBtn: HTMLButtonElement;
  private readonly backToEditorBtn: HTMLButtonElement;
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
      <div class="menu-shell">
        <div class="menu-vignette" aria-hidden="true"></div>
        <nav class="menu-options menu-exit" aria-label="Exit options">
          <p id="pause-menu-title" class="menu-options-heading">Exit</p>
          <button type="button" class="menu-link" data-pause-resume>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Resume</span>
          </button>
          <button type="button" class="menu-link" data-pause-restart hidden>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Restart</span>
          </button>
          <button type="button" class="menu-link" data-pause-editor hidden>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Back to editor</span>
          </button>
          <button type="button" class="menu-link" data-pause-main>
            <span class="menu-link-mark" aria-hidden="true"></span>
            <span class="menu-link-label">Go to main menu</span>
          </button>
        </nav>
      </div>
    `;
    parent.appendChild(this.root);

    this.restartBtn = this.root.querySelector('[data-pause-restart]')!;
    this.backToEditorBtn = this.root.querySelector('[data-pause-editor]')!;

    this.root.querySelector('[data-pause-resume]')!.addEventListener('click', () => {
      this.callbacks.onResume();
    });
    this.restartBtn.addEventListener('click', () => {
      this.callbacks.onRestart();
    });
    this.backToEditorBtn.addEventListener('click', () => {
      this.callbacks.onBackToEditor?.();
    });
    this.root.querySelector('[data-pause-main]')!.addEventListener('click', () => {
      this.callbacks.onMainMenu();
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  configure(mode: PauseMenuMode): void {
    this.restartBtn.hidden = !mode.showRestart;
    this.backToEditorBtn.hidden = !mode.showBackToEditor;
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
