import { parseStoryMap } from '../story/loadStory';
import type { StoryMap, StoryMapJson } from '../story/types';
import type { TileType } from '../world';

export const EDITOR_TILE_TYPES: readonly TileType[] = [
  'sea',
  'sand',
  'grass',
  'freshwater',
  'stone',
  'tree',
  'stump',
  'berry',
  'poisonBerry',
  'burningTree',
  'burntStump',
  'campfire',
] as const;

export type EditorBrushSize = 1 | 3 | 5;

export type EditorTool = 'brush' | 'fill' | 'eraser' | 'start';

interface EditorSnapshot {
  tiles: TileType[][];
  start: { x: number; y: number };
}

function cloneTiles(tiles: TileType[][]): TileType[][] {
  return tiles.map((row) => row.slice());
}

function blankSea(size: number): TileType[][] {
  return Array.from({ length: size }, () =>
    Array.from({ length: size }, () => 'sea' as TileType),
  );
}

/** In-memory story map with undo/redo for the editor. */
export class EditorDocument {
  size: number;
  tiles: TileType[][];
  start: { x: number; y: number };
  private readonly undoStack: EditorSnapshot[] = [];
  private readonly redoStack: EditorSnapshot[] = [];
  private readonly maxHistory = 80;

  private constructor(
    size: number,
    tiles: TileType[][],
    start: { x: number; y: number },
  ) {
    this.size = size;
    this.tiles = tiles;
    this.start = { ...start };
  }

  static createBlank(size: number): EditorDocument {
    const s = Math.min(128, Math.max(16, Math.floor(size)));
    const cx = Math.floor(s / 2);
    return new EditorDocument(s, blankSea(s), { x: cx, y: cx });
  }

  static fromStoryMap(map: StoryMap): EditorDocument {
    return new EditorDocument(
      map.size,
      cloneTiles(map.tiles),
      { x: map.start.x, y: map.start.y },
    );
  }

  /** Parse + validate with the same rules as the story loader. */
  static fromJson(raw: unknown, label = 'import'): EditorDocument {
    const map = parseStoryMap(raw, label);
    return EditorDocument.fromStoryMap(map);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private capture(): EditorSnapshot {
    return {
      tiles: cloneTiles(this.tiles),
      start: { ...this.start },
    };
  }

  private restore(snap: EditorSnapshot): void {
    this.tiles = cloneTiles(snap.tiles);
    this.start = { ...snap.start };
    this.size = this.tiles.length;
  }

  /** Call before a mutating stroke. */
  beginStroke(): void {
    this.undoStack.push(this.capture());
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** Drop the snapshot from `beginStroke` when nothing changed. */
  discardStroke(): void {
    this.undoStack.pop();
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(this.capture());
    this.restore(prev);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(this.capture());
    this.restore(next);
    return true;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  /**
   * Paint a Chebyshev brush (1 → 1×1, 3 → 3×3, 5 → 5×5).
   * Does not push history — caller uses beginStroke once per gesture.
   */
  paintAt(
    cx: number,
    cy: number,
    type: TileType,
    brushSize: EditorBrushSize,
  ): boolean {
    const r = (brushSize - 1) / 2;
    let changed = false;
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if (!this.inBounds(x, y)) continue;
        if (this.tiles[y]![x] === type) continue;
        this.tiles[y]![x] = type;
        changed = true;
      }
    }
    return changed;
  }

  /** Flood-fill 4-connected region under (x,y) with `type`. */
  fillAt(x: number, y: number, type: TileType): boolean {
    if (!this.inBounds(x, y)) return false;
    const from = this.tiles[y]![x]!;
    if (from === type) return false;
    const stack: [number, number][] = [[x, y]];
    let changed = false;
    while (stack.length) {
      const [cx, cy] = stack.pop()!;
      if (!this.inBounds(cx, cy)) continue;
      if (this.tiles[cy]![cx] !== from) continue;
      this.tiles[cy]![cx] = type;
      changed = true;
      stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
    return changed;
  }

  setStart(x: number, y: number): boolean {
    if (!this.inBounds(x, y)) return false;
    if (this.start.x === x && this.start.y === y) return false;
    this.start = { x, y };
    return true;
  }

  toJson(): StoryMapJson {
    return {
      size: this.size,
      start: [this.start.x, this.start.y],
      tiles: cloneTiles(this.tiles),
    };
  }

  /** Validate export/test payload with the story loader parser. */
  validate(): StoryMap {
    return parseStoryMap(this.toJson(), 'editor');
  }

  toStoryMap(): StoryMap {
    return {
      size: this.size,
      start: { ...this.start },
      tiles: cloneTiles(this.tiles),
    };
  }
}
