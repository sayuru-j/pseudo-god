import {
  EDITOR_TILE_TYPES,
  type EditorBrushSize,
  type EditorTool,
} from './editorDocument';
import { TILE_LABELS, type TileType } from '../world';

export interface MapEditorPanelCallbacks {
  onToolChange: (tool: EditorTool) => void;
  onTileTypeChange: (type: TileType) => void;
  onBrushSizeChange: (size: EditorBrushSize) => void;
  onUndo: () => void;
  onRedo: () => void;
  onExport: () => void;
  onImportFile: (file: File) => void;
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
  private open = false;
  private tool: EditorTool = 'brush';
  private tileType: TileType = 'grass';
  private brushSize: EditorBrushSize = 1;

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
          <button type="button" class="editor-btn" data-editor-export>Export</button>
          <button type="button" class="editor-btn" data-editor-import>Import</button>
          <button type="button" class="editor-btn editor-primary" data-editor-test>Test</button>
          <button type="button" class="editor-btn" data-editor-back>Back</button>
          <input type="file" data-editor-file accept="application/json,.json" hidden />
        </div>
        <p class="editor-status" data-editor-status></p>
      </div>
    `;
    parent.appendChild(this.root);

    this.statusEl = this.root.querySelector('[data-editor-status]')!;
    this.importInput = this.root.querySelector('[data-editor-file]')!;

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
    this.root.querySelector('[data-editor-test]')!.addEventListener('click', () => {
      this.callbacks.onTest();
    });
    this.root.querySelector('[data-editor-back]')!.addEventListener('click', () => {
      this.callbacks.onBack();
    });

    this.syncToolButtons();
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

  setOpen(on: boolean): void {
    this.open = on;
    this.root.hidden = !on;
  }

  isOpen(): boolean {
    return this.open;
  }

  setStatus(message: string, kind: 'info' | 'error' = 'info'): void {
    this.statusEl.textContent = message;
    this.statusEl.dataset.kind = kind;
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
