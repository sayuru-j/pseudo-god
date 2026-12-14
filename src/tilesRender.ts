import { Container, Graphics, Sprite } from 'pixi.js';
import { gridToScreen, screenToGrid, TILE_H, TILE_W } from './iso';
import { Shoreline } from './shoreline';
import { grassVariant, getTexture, readDebugGridFlag } from './sprites';
import { TILE_COLORS, VISION_RANGE, type TileType, type World } from './world';

export const CHUNK_SIZE = 16;
export const VIEW_MARGIN_TILES = 4;

interface Chunk {
  cx: number;
  cy: number;
  container: Container;
  dirty: boolean;
  waterSprites: Sprite[];
}

/**
 * Iso tile map: sprite ground tiles, flat sea backdrop, optional debug grid.
 * Props (trees/stones/bushes) live in PropLayer, not here.
 */
export class ChunkedTileMap {
  readonly root = new Container();
  private readonly oceanBackdrop = new Graphics();
  private readonly chunkLayer = new Container();
  private readonly debugLayer = new Graphics();
  private readonly shore = new Shoreline();
  private readonly chunks = new Map<string, Chunk>();
  private world: World | null = null;
  private chunksX = 0;
  private chunksY = 0;
  private shimmerT = 0;
  private waterFrame = 0;
  private readonly debugGrid = readDebugGridFlag();

  private static key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  constructor() {
    this.root.addChild(
      this.oceanBackdrop,
      this.chunkLayer,
      this.shore.fillGfx,
      this.shore.foamGfx,
      this.debugLayer,
    );
  }

  rebuild(world: World): void {
    this.clear();
    this.world = world;
    this.chunksX = Math.ceil(world.size / CHUNK_SIZE);
    this.chunksY = Math.ceil(world.size / CHUNK_SIZE);
    this.paintOceanBackdrop(world.size);
    this.shore.rebuild(world);

    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const container = new Container();
        const chunk: Chunk = {
          cx,
          cy,
          container,
          dirty: true,
          waterSprites: [],
        };
        this.chunks.set(ChunkedTileMap.key(cx, cy), chunk);
        container.visible = false;
        this.chunkLayer.addChild(container);
      }
    }
  }

  clear(): void {
    for (const chunk of this.chunks.values()) {
      chunk.container.destroy({ children: true });
    }
    this.chunks.clear();
    this.chunkLayer.removeChildren();
    this.oceanBackdrop.clear();
    this.shore.clear();
    this.debugLayer.clear();
    this.world = null;
  }

  private paintOceanBackdrop(size: number): void {
    this.oceanBackdrop.clear();
    const mid = (size - 1) / 2;
    const c = gridToScreen(mid, mid);
    const extent = Math.max(size * TILE_W * 3, 20_000);
    this.oceanBackdrop
      .rect(c.x - extent, c.y - extent, extent * 2, extent * 2)
      .fill({ color: TILE_COLORS.sea });
  }

  /** Moving foam along the smoothed shoreline. */
  tickShore(dtSec: number): void {
    this.shore.tick(dtSec);
  }

  /** Advance water shimmer frames (~1.2s period). */
  tickShimmer(dtSec: number, _size: number): void {
    this.shimmerT += dtSec;
    const next = Math.floor(this.shimmerT / 0.6) % 2;
    if (next === this.waterFrame) return;
    this.waterFrame = next;
    if (!this.world) return;
    for (const chunk of this.chunks.values()) {
      if (!chunk.container.visible) continue;
      for (const spr of chunk.waterSprites) {
        const kind = spr.label;
        if (kind === 'sea' || kind === 'freshwater') {
          spr.texture = getTexture('tiles', `${kind}_${this.waterFrame}`);
        }
      }
    }
  }

  markAllDirty(): void {
    for (const chunk of this.chunks.values()) chunk.dirty = true;
  }

  /**
   * Intro: force-paint all chunks, then show ground sprites within
   * Manhattan `radius` of spawn (tiles pop in from the centre).
   */
  setIntroReveal(spawnX: number, spawnY: number, radius: number): void {
    if (!this.world) return;
    for (const chunk of this.chunks.values()) {
      chunk.container.visible = true;
      if (chunk.dirty) {
        this.paintChunk(chunk, this.world);
        chunk.dirty = false;
      }
      for (const child of chunk.container.children) {
        const spr = child as Sprite;
        // Recover tile from screen position.
        const g = screenToGrid(spr.x, spr.y);
        const tx = Math.round(g.x);
        const ty = Math.round(g.y);
        const d = Math.abs(tx - spawnX) + Math.abs(ty - spawnY);
        spr.alpha = d <= radius ? 1 : 0;
      }
    }
  }

  /** Restore full alpha after intro. */
  clearIntroReveal(): void {
    for (const chunk of this.chunks.values()) {
      for (const child of chunk.container.children) {
        (child as Sprite).alpha = 1;
      }
    }
  }

  markDirtyAround(x: number, y: number, r = 1): void {
    const x0 = Math.floor((x - r) / CHUNK_SIZE);
    const x1 = Math.floor((x + r) / CHUNK_SIZE);
    const y0 = Math.floor((y - r) / CHUNK_SIZE);
    const y1 = Math.floor((y + r) / CHUNK_SIZE);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const chunk = this.chunks.get(ChunkedTileMap.key(cx, cy));
        if (chunk) chunk.dirty = true;
      }
    }
  }

  redrawDirty(): void {
    if (!this.world) return;
    for (const chunk of this.chunks.values()) {
      if (!chunk.dirty || !chunk.container.visible) continue;
      this.paintChunk(chunk, this.world);
      chunk.dirty = false;
    }
  }

  updateVisibility(
    worldLayer: Container,
    screenW: number,
    screenH: number,
  ): void {
    if (!this.world) return;
    const b = viewTileBounds(worldLayer, screenW, screenH);
    const cx0 = Math.floor(b.x0 / CHUNK_SIZE) - 1;
    const cx1 = Math.floor(b.x1 / CHUNK_SIZE) + 1;
    const cy0 = Math.floor(b.y0 / CHUNK_SIZE) - 1;
    const cy1 = Math.floor(b.y1 / CHUNK_SIZE) + 1;

    for (const chunk of this.chunks.values()) {
      const on =
        chunk.cx >= cx0 &&
        chunk.cx <= cx1 &&
        chunk.cy >= cy0 &&
        chunk.cy <= cy1;
      chunk.container.visible = on;
      if (on && chunk.dirty) {
        this.paintChunk(chunk, this.world);
        chunk.dirty = false;
      }
    }

    if (this.debugGrid) this.paintDebugGrid(b);
  }

  private paintDebugGrid(b: {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  }): void {
    const world = this.world!;
    this.debugLayer.clear();
    const x0 = Math.max(0, b.x0);
    const x1 = Math.min(world.size - 1, b.x1);
    const y0 = Math.max(0, b.y0);
    const y1 = Math.min(world.size - 1, b.y1);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const { x: sx, y: sy } = gridToScreen(x, y);
        this.debugLayer.poly(diamondPoints(sx, sy)).stroke({
          width: 1,
          color: 0x000000,
          alpha: 0.12,
        });
      }
    }
  }

  private paintChunk(chunk: Chunk, world: World): void {
    const { container, cx, cy } = chunk;
    container.removeChildren().forEach((c) => c.destroy());
    chunk.waterSprites = [];

    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    const x1 = Math.min(world.size, x0 + CHUNK_SIZE);
    const y1 = Math.min(world.size, y0 + CHUNK_SIZE);

    const order: { x: number; y: number }[] = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) order.push({ x, y });
    }
    order.sort((a, b) => a.x + a.y - (b.x + b.y));

    for (const t of order) {
      const spr = makeGroundSprite(t.x, t.y, world, this.waterFrame);
      if (!spr) continue;
      container.addChild(spr);
      if (spr.label === 'sea' || spr.label === 'freshwater') {
        chunk.waterSprites.push(spr);
      }
    }
  }
}

function groundFrame(
  type: TileType,
  seed: number,
  x: number,
  y: number,
  _waterFrame: number,
): string | null {
  if (type === 'sea' || type === 'freshwater') return null;
  if (type === 'sand') return 'sand';
  // Burning / campfire / stumps sit on grass (or sand tint via elev).
  return `grass_${grassVariant(seed, x, y)}`;
}

function makeGroundSprite(
  x: number,
  y: number,
  world: World,
  waterFrame: number,
): Sprite | null {
  const type = world.get(x, y);
  const frame = groundFrame(type, world.seed, x, y, waterFrame);
  if (!frame) return null;

  const spr = new Sprite(getTexture('tiles', frame));
  spr.anchor.set(0.5, 0.5);
  const { x: sx, y: sy } = gridToScreen(x, y);
  spr.x = sx;
  spr.y = sy;

  // Fog is a separate blurred overlay — tiles stay full brightness (+ elev tint).
  if (type === 'sea') {
    spr.label = 'sea';
    spr.tint = 0xffffff;
  } else if (type === 'freshwater') {
    spr.label = 'freshwater';
    spr.tint = 0xffffff;
  } else {
    spr.label = type;
    spr.tint = grayTint(elevFactor(world, x, y));
  }
  return spr;
}

/**
 * Minimap fog factor (overlay handles the main view).
 * 100% visible, 85% explored, 55% never seen; sea always full.
 */
export function fogBrightness(
  world: World,
  x: number,
  y: number,
  viewerX: number,
  viewerY: number,
): number {
  if (world.get(x, y) === 'sea') return 1;
  if (world.known[y]![x] === null) return 0.55;
  if (viewerX < 0) return 1;
  const d = Math.abs(viewerX - x) + Math.abs(viewerY - y);
  return d <= VISION_RANGE ? 1 : 0.85;
}

function elevFactor(world: World, x: number, y: number): number {
  const span = world.landHMax - world.landHMin;
  if (span < 1e-6) return 1;
  const t = (world.height[y]![x]! - world.landHMin) / span;
  return 0.9 + Math.min(1, Math.max(0, t)) * 0.2;
}

function grayTint(factor: number): number {
  const c = Math.min(255, Math.max(0, Math.round(255 * factor)));
  return (c << 16) | (c << 8) | c;
}

export function fogTint(color: number): number {
  return scaleColor(color, 0.55);
}

function scaleColor(color: number, factor: number): number {
  const r = Math.min(255, Math.round(((color >> 16) & 0xff) * factor));
  const g = Math.min(255, Math.round(((color >> 8) & 0xff) * factor));
  const b = Math.min(255, Math.round((color & 0xff) * factor));
  return (r << 16) | (g << 8) | b;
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

function diamondPoints(cx: number, cy: number, w = TILE_W, h = TILE_H): number[] {
  const hw = w / 2;
  const hh = h / 2;
  return [cx, cy - hh, cx + hw, cy, cx, cy + hh, cx - hw, cy];
}

export function mapScreenBounds(size: number): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const corners = [
    gridToScreen(0, 0),
    gridToScreen(size - 1, 0),
    gridToScreen(size - 1, size - 1),
    gridToScreen(0, size - 1),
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
  return { minX, maxX, minY, maxY };
}
