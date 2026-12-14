import { Container, Graphics } from 'pixi.js';
import { gridToScreen, screenToGrid, TILE_H, TILE_W } from './iso';
import {
  isBerryTile,
  TILE_COLORS,
  type TileType,
  type World,
} from './world';

export const CHUNK_SIZE = 16;
/** Extra tiles beyond the visible screen edges. */
export const VIEW_MARGIN_TILES = 4;

interface Chunk {
  cx: number;
  cy: number;
  container: Container;
  dirty: boolean;
}

/**
 * Iso tile map split into 16×16 chunk containers.
 * Sea is a single flat colour (backdrop + seamless fills) — never fogged.
 * Unknown land/freshwater: 60% brightness, 40% desaturated; soft fog frontier.
 */
export class ChunkedTileMap {
  readonly root = new Container();
  private readonly oceanBackdrop = new Graphics();
  private readonly shimmer = new Graphics();
  private readonly chunkLayer = new Container();
  private readonly chunks = new Map<string, Chunk>();
  private world: World | null = null;
  private chunksX = 0;
  private chunksY = 0;
  private shimmerT = 0;

  private static key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  constructor() {
    this.root.addChild(this.oceanBackdrop, this.shimmer, this.chunkLayer);
  }

  rebuild(world: World): void {
    this.clear();
    this.world = world;
    this.chunksX = Math.ceil(world.size / CHUNK_SIZE);
    this.chunksY = Math.ceil(world.size / CHUNK_SIZE);
    this.paintOceanBackdrop(world.size);

    for (let cy = 0; cy < this.chunksY; cy++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const container = new Container();
        const chunk: Chunk = { cx, cy, container, dirty: true };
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
    this.shimmer.clear();
    this.world = null;
  }

  /** Flat sea under the whole world — no tiles, no bloom. */
  private paintOceanBackdrop(size: number): void {
    this.oceanBackdrop.clear();
    const mid = (size - 1) / 2;
    const c = gridToScreen(mid, mid);
    const extent = Math.max(size * TILE_W * 3, 20_000);
    this.oceanBackdrop
      .rect(c.x - extent, c.y - extent, extent * 2, extent * 2)
      .fill({ color: TILE_COLORS.sea });
  }

  /** Optional slow wave shimmer over the flat sea. */
  tickShimmer(dtSec: number, size: number): void {
    this.shimmerT += dtSec;
    const mid = (size - 1) / 2;
    const c = gridToScreen(mid, mid);
    const extent = Math.max(size * TILE_W * 3, 20_000);
    const a = 0.04 + 0.03 * Math.sin(this.shimmerT * 0.35);
    this.shimmer.clear();
    this.shimmer
      .rect(c.x - extent, c.y - extent, extent * 2, extent * 2)
      .fill({ color: 0x2a6a9e, alpha: a });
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

  redrawDirty(): void {
    const world = this.world;
    if (!world) return;
    for (const chunk of this.chunks.values()) {
      if (!chunk.dirty || !chunk.container.visible) continue;
      this.paintChunk(chunk, world);
      chunk.dirty = false;
    }
  }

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
  }

  private paintChunk(chunk: Chunk, world: World): void {
    const { container, cx, cy } = chunk;
    container.removeChildren().forEach((c) => c.destroy());

    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    const x1 = Math.min(world.size, x0 + CHUNK_SIZE);
    const y1 = Math.min(world.size, y0 + CHUNK_SIZE);

    const order: { x: number; y: number; type: TileType; known: boolean }[] =
      [];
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

/** 60% brightness + 40% desaturation for unknown land / freshwater. */
export function fogTint(color: number): number {
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  const gray = 0.3 * r + 0.59 * g + 0.11 * b;
  const desat = 0.4;
  let nr = r + (gray - r) * desat;
  let ng = g + (gray - g) * desat;
  let nb = b + (gray - b) * desat;
  nr *= 0.6;
  ng *= 0.6;
  nb *= 0.6;
  return (
    (Math.round(nr) << 16) | (Math.round(ng) << 8) | Math.round(nb)
  );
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

function shade(color: number, known: boolean): number {
  return known ? color : fogTint(color);
}

/** Scale RGB by factor (1 = unchanged). */
function scaleColor(color: number, factor: number): number {
  const r = Math.min(255, Math.round(((color >> 16) & 0xff) * factor));
  const g = Math.min(255, Math.round(((color >> 8) & 0xff) * factor));
  const b = Math.min(255, Math.round((color & 0xff) * factor));
  return (r << 16) | (g << 8) | b;
}

/**
 * Elevation shading: ±10% brightness from land height
 * (low = darker, high = lighter).
 */
function elevShade(color: number, world: World, x: number, y: number): number {
  const span = world.landHMax - world.landHMin;
  if (span < 1e-6) return color;
  const t = (world.height[y]![x]! - world.landHMin) / span;
  const factor = 0.9 + Math.min(1, Math.max(0, t)) * 0.2;
  return scaleColor(color, factor);
}

function landShade(
  color: number,
  known: boolean,
  world: World,
  x: number,
  y: number,
): number {
  return shade(elevShade(color, world, x, y), known);
}

/**
 * Soft 1px edge only on the known↔unknown frontier.
 * Sea never participates — no coastline outline for fog or coast.
 */
function onFogFrontier(
  x: number,
  y: number,
  known: boolean,
  world: World,
): boolean {
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;
  for (const [dx, dy] of dirs) {
    const nx = x + dx;
    const ny = y + dy;
    if (!world.inBounds(nx, ny)) continue;
    if (world.get(nx, ny) === 'sea') continue;
    const nKnown = world.known[ny]![nx] !== null;
    if (nKnown !== known) return true;
  }
  return false;
}

function drawFogFrontierEdge(g: Graphics, sx: number, sy: number): void {
  g.poly(diamondPoints(sx, sy)).stroke({
    width: 1,
    color: 0x000000,
    alpha: 0.22,
  });
}

function drawTileGraphics(
  t: { x: number; y: number; type: TileType; known: boolean },
  world: World,
): Graphics {
  const { x: sx, y: sy } = gridToScreen(t.x, t.y);
  const g = new Graphics();
  const known = t.known;

  // Sea: always full colour, no fog, no stroke — seamless with backdrop.
  if (t.type === 'sea') {
    g.poly(diamondPoints(sx, sy)).fill({ color: TILE_COLORS.sea });
    return g;
  }

  if (t.type === 'freshwater') {
    g.poly(diamondPoints(sx, sy)).fill({
      color: shade(TILE_COLORS.freshwater, known),
    });
    if (known) {
      g.poly(diamondPoints(sx, sy, TILE_W * 0.65, TILE_H * 0.65)).fill({
        color: 0x7ec8ec,
        alpha: 0.35,
      });
    }
    if (onFogFrontier(t.x, t.y, known, world)) {
      drawFogFrontierEdge(g, sx, sy);
    }
    return g;
  }

  const base = landShade(TILE_COLORS[t.type], known, world, t.x, t.y);
  g.poly(diamondPoints(sx, sy)).fill({ color: base });

  if (t.type === 'tree') {
    g.rect(sx - 2, sy - 4, 4, 10).fill({
      color: landShade(0x5c3a21, known, world, t.x, t.y),
    });
    g.circle(sx, sy - 12, 8).fill({
      color: landShade(0x1e4d2b, known, world, t.x, t.y),
    });
  } else if (t.type === 'stump') {
    g.rect(sx - 4, sy - 2, 8, 5).fill({
      color: landShade(0x5c3a21, known, world, t.x, t.y),
    });
    g.circle(sx, sy - 2, 5).fill({
      color: landShade(0x6b4423, known, world, t.x, t.y),
    });
  } else if (t.type === 'stone') {
    g.ellipse(sx, sy - 2, 10, 5).fill({
      color: landShade(0x6e6e6e, known, world, t.x, t.y),
    });
  } else if (isBerryTile(t.type)) {
    drawBush(g, sx, sy, t.type, world.hasBerries[t.y]![t.x]!, known, world, t.x, t.y);
  }

  if (onFogFrontier(t.x, t.y, known, world)) {
    drawFogFrontierEdge(g, sx, sy);
  }

  return g;
}

function drawBush(
  g: Graphics,
  sx: number,
  sy: number,
  type: TileType,
  hasFruit: boolean,
  known: boolean,
  world: World,
  x: number,
  y: number,
): void {
  g.ellipse(sx, sy - 2, 11, 7).fill({
    color: landShade(0x3d6b38, known, world, x, y),
  });
  g.circle(sx - 4, sy - 8, 5).fill({
    color: landShade(0x2f5a2c, known, world, x, y),
  });
  g.circle(sx + 4, sy - 7, 5).fill({
    color: landShade(0x356534, known, world, x, y),
  });
  if (!hasFruit) return;
  const berryColor = type === 'poisonBerry' ? 0xc23b3b : 0x6b4fcf;
  const bc = landShade(berryColor, known, world, x, y);
  g.circle(sx - 5, sy - 6, 2.2).fill({ color: bc });
  g.circle(sx + 3, sy - 9, 2.2).fill({ color: bc });
  g.circle(sx + 1, sy - 4, 2).fill({ color: bc });
}

function diamondPoints(cx: number, cy: number, w = TILE_W, h = TILE_H): number[] {
  const hw = w / 2;
  const hh = h / 2;
  return [cx, cy - hh, cx + hw, cy, cx, cy + hh, cx - hw, cy];
}

/** Screen-space AABB of the finite map in world layer coords. */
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
