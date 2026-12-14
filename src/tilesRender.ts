import { Container, Graphics } from 'pixi.js';
import { gridToScreen, screenToGrid, TILE_H, TILE_W } from './iso';
import {
  isBerryTile,
  isWaterTile,
  TILE_COLORS,
  type TileType,
  type World,
} from './world';

export const CHUNK_SIZE = 16;
/** Extra tiles beyond the visible screen edges. */
export const VIEW_MARGIN_TILES = 4;
/**
 * Only draw real sea *tiles* this far past the finite map.
 * Farther out is a flat ocean backdrop (cheap endless illusion).
 */
export const SEA_TILE_RING = 10;

interface Chunk {
  cx: number;
  cy: number;
  container: Container;
  dirty: boolean;
}

/**
 * Iso tile map split into 16×16 chunk containers.
 * Only chunks overlapping the camera frustum (+ margin) stay visible.
 *
 * Sea:
 * - Near the map: lazy ocean tile chunks (created in view, destroyed off-screen).
 * - Farther than SEA_TILE_RING: one flat backdrop graphic — no per-tile cost.
 */
export class ChunkedTileMap {
  readonly root = new Container();
  /** Flat endless ocean under everything (one draw). */
  private readonly oceanBackdrop = new Graphics();
  /** Tiled sea ring just outside the map. */
  private readonly oceanLayer = new Container();
  private readonly chunkLayer = new Container();
  private readonly chunks = new Map<string, Chunk>();
  /** Live near-shore ocean chunks keyed by "cx,cy". */
  private readonly oceanChunks = new Map<string, Container>();
  private world: World | null = null;
  private chunksX = 0;
  private chunksY = 0;

  private static key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  constructor() {
    this.root.addChild(this.oceanBackdrop, this.oceanLayer, this.chunkLayer);
  }

  /** Build / rebuild all chunk containers for a world. */
  rebuild(world: World): void {
    this.clear();
    this.world = world;
    this.chunksX = Math.ceil(world.size / CHUNK_SIZE);
    this.chunksY = Math.ceil(world.size / CHUNK_SIZE);
    this.paintOceanBackdrop(world.size);

    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const container = new Container();
        container.sortableChildren = false;
        const chunk: Chunk = { cx, cy, container, dirty: true };
        this.chunks.set(ChunkedTileMap.key(cx, cy), chunk);
        container.visible = false;
        this.chunkLayer.addChild(container);
      }
    }
    // Land + near-shore ocean chunks paint lazily when shown.
  }

  clear(): void {
    for (const chunk of this.chunks.values()) {
      chunk.container.destroy({ children: true });
    }
    this.chunks.clear();
    this.chunkLayer.removeChildren();
    this.destroyAllOceanChunks();
    this.oceanBackdrop.clear();
    this.world = null;
  }

  private destroyAllOceanChunks(): void {
    for (const c of this.oceanChunks.values()) {
      c.destroy({ children: true });
    }
    this.oceanChunks.clear();
    this.oceanLayer.removeChildren();
  }

  /**
   * Single cheap fill covering far ocean — matches sea tile color.
   */
  private paintOceanBackdrop(size: number): void {
    this.oceanBackdrop.clear();
    const mid = (size - 1) / 2;
    const c = gridToScreen(mid, mid);
    // Large enough that zoomed-out pans still read as open ocean.
    const extent = Math.max(size * TILE_W * 3, 20_000);
    this.oceanBackdrop
      .rect(c.x - extent, c.y - extent, extent * 2, extent * 2)
      .fill({ color: TILE_COLORS.sea });
    // Soft lighter bloom near the island so the tile ring blends in.
    const bloom = Math.max(size * TILE_W * 0.55, 2_000);
    this.oceanBackdrop.ellipse(c.x, c.y, bloom, bloom * 0.5).fill({
      color: 0x2a6a9e,
      alpha: 0.12,
    });
  }

  markAllDirty(): void {
    for (const chunk of this.chunks.values()) chunk.dirty = true;
  }

  markTileDirty(x: number, y: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cy = Math.floor(y / CHUNK_SIZE);
    const chunk = this.chunks.get(ChunkedTileMap.key(cx, cy));
    if (chunk) chunk.dirty = true;
  }

  markDirtyAround(x: number, y: number, radius = 1): void {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        this.markTileDirty(x + dx, y + dy);
      }
    }
  }

  /**
   * Redraw dirty chunks that are currently visible.
   * Off-screen dirty chunks stay dirty until shown.
   */
  redrawDirty(): void {
    const world = this.world;
    if (!world) return;
    for (const chunk of this.chunks.values()) {
      if (!chunk.dirty || !chunk.container.visible) continue;
      this.paintChunk(chunk, world);
      chunk.dirty = false;
    }
  }

  /**
   * Toggle chunk visibility from the current camera transform.
   * Paints dirty chunks the first time they enter view.
   */
  updateVisibility(
    worldLayer: Container,
    screenW: number,
    screenH: number,
  ): void {
    const world = this.world;
    if (!world) return;

    const { x0, x1, y0, y1 } = viewTileBounds(worldLayer, screenW, screenH);

    const cx0 = Math.max(0, Math.floor(x0 / CHUNK_SIZE));
    const cx1 = Math.min(this.chunksX - 1, Math.floor(x1 / CHUNK_SIZE));
    const cy0 = Math.max(0, Math.floor(y0 / CHUNK_SIZE));
    const cy1 = Math.min(this.chunksY - 1, Math.floor(y1 / CHUNK_SIZE));

    for (const chunk of this.chunks.values()) {
      const on =
        chunk.cx >= cx0 &&
        chunk.cx <= cx1 &&
        chunk.cy >= cy0 &&
        chunk.cy <= cy1;
      chunk.container.visible = on;
      if (on && chunk.dirty) {
        this.paintChunk(chunk, world);
        chunk.dirty = false;
      }
    }

    this.syncOceanChunks(x0, x1, y0, y1, world.size);
  }

  /**
   * Near-shore ocean tiles only (within SEA_TILE_RING of the map).
   * Farther water is the flat backdrop. Chunks unload when off-screen.
   */
  private syncOceanChunks(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    size: number,
  ): void {
    const ocx0 = Math.floor(x0 / CHUNK_SIZE);
    const ocx1 = Math.floor(x1 / CHUNK_SIZE);
    const ocy0 = Math.floor(y0 / CHUNK_SIZE);
    const ocy1 = Math.floor(y1 / CHUNK_SIZE);

    const needed = new Set<string>();
    for (let cy = ocy0; cy <= ocy1; cy++) {
      for (let cx = ocx0; cx <= ocx1; cx++) {
        if (cx >= 0 && cx < this.chunksX && cy >= 0 && cy < this.chunksY) {
          continue;
        }
        const dist = chebyshevDistOutsideMap(cx, cy, size);
        if (dist === null || dist > SEA_TILE_RING) continue;

        const k = ChunkedTileMap.key(cx, cy);
        needed.add(k);
        if (!this.oceanChunks.has(k)) {
          const container = new Container();
          this.paintOceanChunk(container, cx, cy, size);
          this.oceanLayer.addChild(container);
          this.oceanChunks.set(k, container);
        }
      }
    }

    for (const [k, container] of this.oceanChunks) {
      if (needed.has(k)) continue;
      this.oceanLayer.removeChild(container);
      container.destroy({ children: true });
      this.oceanChunks.delete(k);
    }
  }

  private paintOceanChunk(
    container: Container,
    cx: number,
    cy: number,
    size: number,
  ): void {
    const tx0 = cx * CHUNK_SIZE;
    const ty0 = cy * CHUNK_SIZE;
    const order: { x: number; y: number }[] = [];
    for (let y = ty0; y < ty0 + CHUNK_SIZE; y++) {
      for (let x = tx0; x < tx0 + CHUNK_SIZE; x++) {
        if (x >= 0 && x < size && y >= 0 && y < size) continue;
        order.push({ x, y });
      }
    }
    order.sort((a, b) => a.x + a.y - (b.x + b.y));
    for (const t of order) {
      container.addChild(drawSeaTile(t.x, t.y));
    }
  }

  private paintChunk(chunk: Chunk, world: World): void {
    const { container, cx, cy } = chunk;
    container.removeChildren().forEach((c) => c.destroy());

    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    const x1 = Math.min(world.size, x0 + CHUNK_SIZE);
    const y1 = Math.min(world.size, y0 + CHUNK_SIZE);

    const order: { x: number; y: number; type: TileType; known: boolean }[] = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        order.push({
          x,
          y,
          type: world.get(x, y),
          known: world.known[y]![x] !== null,
        });
      }
    }
    order.sort((a, b) => a.x + a.y - (b.x + b.y));

    for (const t of order) {
      container.addChild(drawTileGraphics(t, world));
    }
  }
}

/**
 * Chebyshev distance (in tiles) from a chunk to the finite map AABB.
 * `null` = chunk lies entirely inside the map (land handles it).
 */
function chebyshevDistOutsideMap(
  cx: number,
  cy: number,
  size: number,
): number | null {
  const tx0 = cx * CHUNK_SIZE;
  const ty0 = cy * CHUNK_SIZE;
  const tx1 = tx0 + CHUNK_SIZE - 1;
  const ty1 = ty0 + CHUNK_SIZE - 1;

  if (tx0 >= 0 && ty0 >= 0 && tx1 < size && ty1 < size) return null;

  let dx = 0;
  if (tx1 < 0) dx = -tx1;
  else if (tx0 >= size) dx = tx0 - (size - 1);

  let dy = 0;
  if (ty1 < 0) dy = -ty1;
  else if (ty0 >= size) dy = ty0 - (size - 1);

  // Overlaps the map rectangle but isn't fully inside (shouldn't happen for
  // our integer chunk grid vs size); treat as on the shore.
  if (
    dx === 0 &&
    dy === 0 &&
    tx0 < size &&
    tx1 >= 0 &&
    ty0 < size &&
    ty1 >= 0
  ) {
    return 0;
  }

  return Math.max(dx, dy);
}

function viewTileBounds(
  worldLayer: Container,
  screenW: number,
  screenH: number,
): { x0: number; x1: number; y0: number; y1: number } {
  const scale = worldLayer.scale.x;
  const corners = [
    screenToGrid((-worldLayer.x) / scale, (-worldLayer.y) / scale),
    screenToGrid((screenW - worldLayer.x) / scale, (-worldLayer.y) / scale),
    screenToGrid((-worldLayer.x) / scale, (screenH - worldLayer.y) / scale),
    screenToGrid(
      (screenW - worldLayer.x) / scale,
      (screenH - worldLayer.y) / scale,
    ),
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minY = Math.min(minY, c.y);
    maxY = Math.max(maxY, c.y);
  }

  const pad = VIEW_MARGIN_TILES;
  return {
    x0: Math.floor(minX) - pad,
    x1: Math.ceil(maxX) + pad,
    y0: Math.floor(minY) - pad,
    y1: Math.ceil(maxY) + pad,
  };
}

function drawSeaTile(x: number, y: number): Graphics {
  const { x: sx, y: sy } = gridToScreen(x, y);
  const g = new Graphics();
  const base = TILE_COLORS.sea;
  const sheen = 0x2a6a9e;
  g.poly(diamondPoints(sx, sy)).fill({ color: base });
  g.poly(diamondPoints(sx, sy)).stroke({
    width: 1,
    color: 0x000000,
    alpha: 0.18,
  });
  g.poly(diamondPoints(sx, sy, TILE_W * 0.65, TILE_H * 0.65)).fill({
    color: sheen,
    alpha: 0.35,
  });
  return g;
}

function drawTileGraphics(
  t: { x: number; y: number; type: TileType; known: boolean },
  world: World,
): Graphics {
  if (isWaterTile(t.type)) {
    if (t.type === 'sea') return drawSeaTile(t.x, t.y);
    const { x: sx, y: sy } = gridToScreen(t.x, t.y);
    const g = new Graphics();
    const base = TILE_COLORS.freshwater;
    const sheen = 0x7ec8ec;
    g.poly(diamondPoints(sx, sy)).fill({ color: base });
    g.poly(diamondPoints(sx, sy)).stroke({
      width: 1,
      color: 0x000000,
      alpha: 0.18,
    });
    g.poly(diamondPoints(sx, sy, TILE_W * 0.65, TILE_H * 0.65)).fill({
      color: sheen,
      alpha: 0.35,
    });
    return g;
  }

  const { x: sx, y: sy } = gridToScreen(t.x, t.y);
  const g = new Graphics();

  if (!t.known) {
    g.poly(diamondPoints(sx, sy)).fill({ color: 0x2a3138, alpha: 1 });
    g.poly(diamondPoints(sx, sy)).stroke({
      width: 1,
      color: 0x000000,
      alpha: 0.25,
    });
    return g;
  }

  const color = TILE_COLORS[t.type];
  g.poly(diamondPoints(sx, sy)).fill({ color });
  g.poly(diamondPoints(sx, sy)).stroke({
    width: 1,
    color: 0x000000,
    alpha: 0.18,
  });

  if (t.type === 'tree') {
    g.rect(sx - 2, sy - 4, 4, 10).fill({ color: 0x5c3a21 });
    g.circle(sx, sy - 12, 8).fill({ color: 0x1e4d2b });
  } else if (t.type === 'stump') {
    g.rect(sx - 4, sy - 2, 8, 5).fill({ color: 0x5c3a21 });
    g.circle(sx, sy - 2, 5).fill({ color: 0x6b4423 });
  } else if (t.type === 'stone') {
    g.ellipse(sx, sy - 2, 10, 5).fill({ color: 0x6e6e6e });
  } else if (isBerryTile(t.type)) {
    drawBush(g, sx, sy, t.type, world.hasBerries[t.y]![t.x]!);
  }

  return g;
}

function drawBush(
  g: Graphics,
  sx: number,
  sy: number,
  type: TileType,
  hasFruit: boolean,
): void {
  g.ellipse(sx, sy - 2, 11, 7).fill({ color: 0x3d6b38 });
  g.circle(sx - 4, sy - 8, 5).fill({ color: 0x2f5a2c });
  g.circle(sx + 4, sy - 7, 5).fill({ color: 0x356534 });
  if (!hasFruit) return;
  const berryColor = type === 'poisonBerry' ? 0xc23b3b : 0x6b4fcf;
  g.circle(sx - 5, sy - 6, 2.2).fill({ color: berryColor });
  g.circle(sx + 3, sy - 9, 2.2).fill({ color: berryColor });
  g.circle(sx + 1, sy - 4, 2).fill({ color: berryColor });
}

function diamondPoints(cx: number, cy: number, w = TILE_W, h = TILE_H): number[] {
  const hw = w / 2;
  const hh = h / 2;
  return [cx, cy - hh, cx + hw, cy, cx, cy + hh, cx - hw, cy];
}
