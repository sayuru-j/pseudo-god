import {
  clockPartsToTick,
  formatTimelineTick,
  tickToClockParts,
} from './editorClock';
import {
  EDITOR_TILE_TYPES,
  type EditorBrushSize,
  type EditorTool,
} from './editorDocument';
import type { StoryTimelineEvent } from '../story/types';
import { TILE_LABELS, type TileType } from '../world';

export interface MapEditorPanelCallbacks {
  onToolChange: (tool: EditorTool) => void;
  onTileTypeChange: (type: TileType) => void;
  onBrushSizeChange: (size: EditorBrushSize) => void;
  onUndo: () => void;
  onRedo: () => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
  onExportTimeline: () => void;
  onImportTimelineFile: (file: File) => void;
  onTimelineChanged: () => void;
  /** Begin map-click to set a ping tile (add or edit). */
  onRequestPingTile: (draft: {
    tick: number;
    editIndex: number | null;
  }) => void;
  onCancelPingTile: () => void;
  onTest: () => void;
  onBack: () => void;
}

/**
 * Floating toolbar for the in-game Story map editor (DOM only).
 */
export class MapEditorPanel {
  readonly root: HTMLElement;
  private readonly callbacks: MapEditorPanelCallbacks;
  private readonly statusEl: HTMLElement;
  private readonly importInput: HTMLInputElement;
  private readonly timelineImportInput: HTMLInputElement;
  private readonly timelineList: HTMLElement;
  private readonly eventTypeSelect: HTMLSelectElement;
  private readonly dayInput: HTMLInputElement;
  private readonly hourInput: HTMLInputElement;
  private readonly minuteInput: HTMLInputElement;
  private readonly addEventBtn: HTMLButtonElement;
  private readonly saveEventBtn: HTMLButtonElement;
  private readonly cancelEditBtn: HTMLButtonElement;
  private open = false;
  private tool: EditorTool = 'brush';
  private tileType: TileType = 'grass';
  private brushSize: EditorBrushSize = 1;
  private events: StoryTimelineEvent[] = [];
  private editIndex: number | null = null;
  private awaitingPing = false;

  constructor(parent: HTMLElement, callbacks: MapEditorPanelCallbacks) {
    this.callbacks = callbacks;
    this.root = document.createElement('div');
    this.root.id = 'map-editor';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="editor-bar">
        <div class="editor-row editor-tools" data-editor-tools></div>
        <div class="editor-row">
          <label class="editor-field">Tile
            <select data-editor-tile></select>
          </label>
          <label class="editor-field">Brush
            <select data-editor-brush>
              <option value="1">1</option>
              <option value="3">3</option>
              <option value="5">5</option>
            </select>
          </label>
          <button type="button" class="editor-btn" data-editor-undo title="Ctrl+Z">Undo</button>
          <button type="button" class="editor-btn" data-editor-redo title="Ctrl+Y">Redo</button>
        </div>
        <div class="editor-row">
          <button type="button" class="editor-btn" data-editor-export>Export map</button>
          <button type="button" class="editor-btn" data-editor-import>Import map</button>
          <button type="button" class="editor-btn" data-editor-export-tl>Export timeline</button>
          <button type="button" class="editor-btn" data-editor-import-tl>Import timeline</button>
          <button type="button" class="editor-btn editor-primary" data-editor-test>Test</button>
          <button type="button" class="editor-btn" data-editor-back>Back</button>
          <input type="file" data-editor-file accept="application/json,.json" hidden />
          <input type="file" data-editor-tl-file accept="application/json,.json" hidden />
        </div>
        <div class="editor-timeline">
          <h3 class="editor-timeline-title">Timeline</h3>
          <div class="editor-timeline-list" data-timeline-list></div>
          <div class="editor-row editor-timeline-form">
            <label class="editor-field">Type
              <select data-event-type>
                <option value="ping">ping</option>
                <option value="empty">empty</option>
              </select>
            </label>
            <label class="editor-field">Day
              <input type="number" data-event-day min="1" step="1" value="1" />
            </label>
            <label class="editor-field">HH
              <input type="number" data-event-hour min="0" max="23" step="1" value="10" />
            </label>
            <label class="editor-field">MM
              <input type="number" data-event-minute min="0" max="59" step="1" value="20" />
            </label>
            <button type="button" class="editor-btn editor-primary" data-event-add>Add event</button>
            <button type="button" class="editor-btn" data-event-save hidden>Save</button>
            <button type="button" class="editor-btn" data-event-cancel-edit hidden>Cancel</button>
          </div>
        </div>
        <p class="editor-status" data-editor-status></p>
      </div>
    `;
    parent.appendChild(this.root);

    this.statusEl = this.root.querySelector('[data-editor-status]')!;
    this.importInput = this.root.querySelector('[data-editor-file]')!;
    this.timelineImportInput = this.root.querySelector('[data-editor-tl-file]')!;
    this.timelineList = this.root.querySelector('[data-timeline-list]')!;
    this.eventTypeSelect = this.root.querySelector('[data-event-type]')!;
    this.dayInput = this.root.querySelector('[data-event-day]')!;
    this.hourInput = this.root.querySelector('[data-event-hour]')!;
    this.minuteInput = this.root.querySelector('[data-event-minute]')!;
    this.addEventBtn = this.root.querySelector('[data-event-add]')!;
    this.saveEventBtn = this.root.querySelector('[data-event-save]')!;
    this.cancelEditBtn = this.root.querySelector('[data-event-cancel-edit]')!;

    const tools = this.root.querySelector('[data-editor-tools]')!;
    const toolDefs: { id: EditorTool; label: string }[] = [
      { id: 'brush', label: 'Brush' },
      { id: 'fill', label: 'Fill' },
      { id: 'eraser', label: 'Eraser' },
      { id: 'start', label: 'Set start' },
    ];
    for (const t of toolDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'editor-btn';
      btn.dataset.tool = t.id;
      btn.textContent = t.label;
      btn.addEventListener('click', () => this.setTool(t.id));
      tools.appendChild(btn);
    }

    const tileSelect = this.root.querySelector(
      '[data-editor-tile]',
    ) as HTMLSelectElement;
    for (const type of EDITOR_TILE_TYPES) {
      const opt = document.createElement('option');
      opt.value = type;
      opt.textContent = TILE_LABELS[type] ?? type;
      tileSelect.appendChild(opt);
    }
    tileSelect.value = this.tileType;
    tileSelect.addEventListener('change', () => {
      this.tileType = tileSelect.value as TileType;
      this.callbacks.onTileTypeChange(this.tileType);
    });

    const brushSelect = this.root.querySelector(
      '[data-editor-brush]',
    ) as HTMLSelectElement;
    brushSelect.addEventListener('change', () => {
      const n = Number(brushSelect.value);
      this.brushSize = n === 5 || n === 3 ? n : 1;
      this.callbacks.onBrushSizeChange(this.brushSize);
    });

    this.root.querySelector('[data-editor-undo]')!.addEventListener('click', () => {
      this.callbacks.onUndo();
    });
    this.root.querySelector('[data-editor-redo]')!.addEventListener('click', () => {
      this.callbacks.onRedo();
    });
    this.root.querySelector('[data-editor-export]')!.addEventListener('click', () => {
      this.callbacks.onExport();
    });
    this.root.querySelector('[data-editor-import]')!.addEventListener('click', () => {
      this.importInput.click();
    });
    this.importInput.addEventListener('change', () => {
      const file = this.importInput.files?.[0];
      this.importInput.value = '';
      if (file) this.callbacks.onImportFile(file);
    });
    this.root
      .querySelector('[data-editor-export-tl]')!
      .addEventListener('click', () => {
        this.callbacks.onExportTimeline();
      });
    this.root
      .querySelector('[data-editor-import-tl]')!
      .addEventListener('click', () => {
        this.timelineImportInput.click();
      });
    this.timelineImportInput.addEventListener('change', () => {
      const file = this.timelineImportInput.files?.[0];
      this.timelineImportInput.value = '';
      if (file) this.callbacks.onImportTimelineFile(file);
    });
    this.root.querySelector('[data-editor-test]')!.addEventListener('click', () => {
      this.callbacks.onTest();
    });
    this.root.querySelector('[data-editor-back]')!.addEventListener('click', () => {
      this.callbacks.onBack();
    });

    this.addEventBtn.addEventListener('click', () => this.beginAddEvent());
    this.saveEventBtn.addEventListener('click', () => this.beginSaveEdit());
    this.cancelEditBtn.addEventListener('click', () => this.cancelEdit());

    this.syncToolButtons();
    this.renderTimeline();
  }

  getTool(): EditorTool {
    return this.tool;
  }

  getTileType(): TileType {
    return this.tileType;
  }

  getBrushSize(): EditorBrushSize {
    return this.brushSize;
  }

  isAwaitingPing(): boolean {
    return this.awaitingPing;
  }

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
    if (!on) {
      this.awaitingPing = false;
      this.editIndex = null;
      this.syncEditForm();
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  setStatus(message: string, kind: 'info' | 'error' = 'info'): void {
    this.statusEl.textContent = message;
    this.statusEl.dataset.kind = kind;
  }

  setTimeline(events: readonly StoryTimelineEvent[]): void {
    this.events = events.map((e) =>
      e.type === 'ping' && e.tile
        ? { tick: e.tick, type: 'ping' as const, tile: { ...e.tile } }
        : { tick: e.tick, type: 'empty' as const },
    );
    this.editIndex = null;
    this.awaitingPing = false;
    this.syncEditForm();
    this.renderTimeline();
  }

  /**
   * Finish a ping placement from a map click (add or replace tile on edit).
   */
  completePingPlacement(tile: { x: number; y: number }): void {
    if (!this.awaitingPing) return;
    let tick: number;
    try {
      tick = this.readFormTick();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : String(err), 'error');
      return;
    }
    const mode = this.editIndex !== null ? 'edit' : 'add';
    const editIndex = this.editIndex;
    this.pendingComplete = {
      mode,
      editIndex,
      ev: { tick, type: 'ping', tile: { ...tile } },
    };
    this.awaitingPing = false;
    this.editIndex = null;
    this.syncEditForm();
    this.setStatus(
      `${mode === 'edit' ? 'Updated' : 'Added'} ping @ ${formatTimelineTick(tick)} (${tile.x},${tile.y})`,
    );
    this.callbacks.onTimelineChanged();
  }

  /** Consumed by run.ts after Add / Save / Delete / ping click. */
  pendingComplete:
    | {
        mode: 'add' | 'edit';
        editIndex: number | null;
        ev: StoryTimelineEvent;
      }
    | { mode: 'delete'; index: number }
    | null = null;

  takePendingComplete(): typeof this.pendingComplete {
    const p = this.pendingComplete;
    this.pendingComplete = null;
    return p;
  }

  private beginAddEvent(): void {
    let tick: number;
    try {
      tick = this.readFormTick();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : String(err), 'error');
      return;
    }
    const type = this.eventTypeSelect.value === 'empty' ? 'empty' : 'ping';
    this.editIndex = null;
    if (type === 'empty') {
      this.pendingComplete = {
        mode: 'add',
        editIndex: null,
        ev: { tick, type: 'empty' },
      };
      this.callbacks.onTimelineChanged();
      this.setStatus(`Added empty @ ${formatTimelineTick(tick)}`);
      return;
    }
    this.awaitingPing = true;
    this.callbacks.onRequestPingTile({ tick, editIndex: null });
    this.setStatus('Click a walkable land tile for the ping…');
  }

  private beginSaveEdit(): void {
    if (this.editIndex === null) return;
    let tick: number;
    try {
      tick = this.readFormTick();
    } catch (err) {
      this.setStatus(err instanceof Error ? err.message : String(err), 'error');
      return;
    }
    const type = this.eventTypeSelect.value === 'empty' ? 'empty' : 'ping';
    const existing = this.events[this.editIndex];
    if (type === 'empty') {
      this.pendingComplete = {
        mode: 'edit',
        editIndex: this.editIndex,
        ev: { tick, type: 'empty' },
      };
      this.awaitingPing = false;
      this.callbacks.onCancelPingTile();
      this.editIndex = null;
      this.syncEditForm();
      this.callbacks.onTimelineChanged();
      this.setStatus(`Saved empty @ ${formatTimelineTick(tick)}`);
      return;
    }
    // Ping: keep tile unless user re-picks via Retarget.
    if (existing?.type === 'ping' && existing.tile) {
      this.pendingComplete = {
        mode: 'edit',
        editIndex: this.editIndex,
        ev: { tick, type: 'ping', tile: { ...existing.tile } },
      };
      this.awaitingPing = false;
      this.callbacks.onCancelPingTile();
      this.editIndex = null;
      this.syncEditForm();
      this.callbacks.onTimelineChanged();
      this.setStatus(
        `Saved ping @ ${formatTimelineTick(tick)} (${existing.tile.x},${existing.tile.y})`,
      );
      return;
    }
    this.awaitingPing = true;
    this.callbacks.onRequestPingTile({ tick, editIndex: this.editIndex });
    this.setStatus('Click a walkable land tile for the ping…');
  }

  private cancelEdit(): void {
    this.editIndex = null;
    this.awaitingPing = false;
    this.callbacks.onCancelPingTile();
    this.syncEditForm();
    this.setStatus('Edit cancelled');
  }

  private startEdit(index: number): void {
    const ev = this.events[index];
    if (!ev) return;
    this.editIndex = index;
    this.awaitingPing = false;
    this.callbacks.onCancelPingTile();
    this.eventTypeSelect.value = ev.type;
    const parts = tickToClockParts(ev.tick);
    this.dayInput.value = String(parts.day);
    this.hourInput.value = String(parts.hours);
    this.minuteInput.value = String(parts.minutes);
    this.syncEditForm();
    this.setStatus(`Editing #${index + 1} — change fields, Save, or re-pick ping tile`);
  }

  private deleteEvent(index: number): void {
    this.pendingComplete = { mode: 'delete', index };
    this.editIndex = null;
    this.awaitingPing = false;
    this.callbacks.onCancelPingTile();
    this.callbacks.onTimelineChanged();
    this.syncEditForm();
  }

  private readFormTick(): number {
    return clockPartsToTick({
      day: Number(this.dayInput.value),
      hours: Number(this.hourInput.value),
      minutes: Number(this.minuteInput.value),
    });
  }

  private syncEditForm(): void {
    const editing = this.editIndex !== null;
    this.addEventBtn.hidden = editing;
    this.saveEventBtn.hidden = !editing;
    this.cancelEditBtn.hidden = !editing;
  }

  private renderTimeline(): void {
    this.timelineList.replaceChildren();
    if (this.events.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'editor-timeline-empty';
      empty.textContent = 'No events yet';
      this.timelineList.appendChild(empty);
      return;
    }
    this.events.forEach((ev, i) => {
      const row = document.createElement('div');
      row.className = 'editor-timeline-item';
      if (this.editIndex === i) row.classList.add('editing');
      const label = document.createElement('span');
      label.className = 'editor-timeline-label';
      const tile =
        ev.type === 'ping' && ev.tile
          ? ` · (${ev.tile.x},${ev.tile.y})`
          : '';
      label.textContent = `#${i + 1} ${formatTimelineTick(ev.tick)} · ${ev.type}${tile}`;
      const actions = document.createElement('span');
      actions.className = 'editor-timeline-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'editor-btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => this.startEdit(i));
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'editor-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => this.deleteEvent(i));
      const retarget =
        ev.type === 'ping'
          ? (() => {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'editor-btn';
              btn.textContent = 'Retarget';
              btn.title = 'Click a new ping tile';
              btn.addEventListener('click', () => {
                this.editIndex = i;
                this.eventTypeSelect.value = 'ping';
                const parts = tickToClockParts(ev.tick);
                this.dayInput.value = String(parts.day);
                this.hourInput.value = String(parts.hours);
                this.minuteInput.value = String(parts.minutes);
                this.syncEditForm();
                this.awaitingPing = true;
                this.callbacks.onRequestPingTile({
                  tick: ev.tick,
                  editIndex: i,
                });
                this.setStatus(
                  `Click a walkable tile for ping #${i + 1}…`,
                );
              });
              return btn;
            })()
          : null;
      actions.appendChild(editBtn);
      if (retarget) actions.appendChild(retarget);
      actions.appendChild(delBtn);
      row.appendChild(label);
      row.appendChild(actions);
      this.timelineList.appendChild(row);
    });
  }

  private setTool(tool: EditorTool): void {
    this.tool = tool;
    this.syncToolButtons();
    this.callbacks.onToolChange(tool);
  }

  private syncToolButtons(): void {
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      btn.classList.toggle('active', btn.dataset.tool === this.tool);
    }
  }
}
