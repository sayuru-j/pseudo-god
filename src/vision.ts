import {
  BlurFilter,
  Container,
  Graphics,
  Matrix,
  Sprite,
  Text,
  Texture,
} from 'pixi.js';
import { gridToScreen, TILE_H, TILE_W } from './iso';
import type { Man } from './man';
import { type TileType, type World } from './world';

const FOG_RGB = { r: 0x0b, g: 0x12, b: 0x20 };
const FOG_ALPHA_VISIBLE = 0;
const FOG_ALPHA_EXPLORED = 0.25;
const FOG_ALPHA_UNKNOWN = 0.55;

const LIGHT_COLOR = 0xfff2c4;
const LIGHT_ALPHA = 0.35;
const LIGHT_RADIUS_TILES = 2.5;
const LIGHT_FLICKER_PERIOD = 2;
const LIGHT_FLICKER_AMT = 0.05;

const DISCOVER_LIFE = 1.5;
const HOVER_ALPHA = 0.15;

/**
 * Soft fog-of-war: 1px/tile offscreen canvas → iso-projected sprite + blur.
 * Alpha 0 visible, 0.25 explored, 0.55 never seen; sea always clear.
 */
export class FogOverlay {
  readonly root = new Container();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private sprite: Sprite | null = null;
  private texture: Texture | null = null;
  private world: World | null = null;
  private viewerX = -1;
  private viewerY = -1;
  private dirty = true;
  private readonly blur = new BlurFilter({ strength: 8, quality: 3, padding: 16 });

  rebuild(world: World): void {
    this.clear();
    this.world = world;
    const n = world.size;
    const canvas = document.createElement('canvas');
    canvas.width = n;
    canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('fog canvas 2d context missing');
    this.canvas = canvas;
    this.ctx = ctx;

    const texture = Texture.from(canvas);
    texture.source.scaleMode = 'linear';
    texture.source.autoGarbageCollect = false;
    this.texture = texture;

    const sprite = new Sprite(texture);
    // Local space: 1 unit = 1 tile. Iso matrix maps tile → screen.
    sprite.width = n;
    sprite.height = n;
    sprite.filters = [this.blur];
    this.sprite = sprite;

    // sx = (col - row) * TILE_W/2 ; sy = (col + row) * TILE_H/2
    // Pixel centres sit at (col+0.5, row+0.5) → shift Y by -TILE_H/2.
    const m = new Matrix(
      TILE_W / 2,
      TILE_H / 2,
      -TILE_W / 2,
      TILE_H / 2,
      0,
      -TILE_H / 2,
    );
    this.root.setFromMatrix(m);
    this.root.addChild(sprite);
    this.viewerX = -1;
    this.viewerY = -1;
    this.dirty = true;
    this.sync();
  }

  clear(): void {
    this.root.removeChildren();
    this.sprite?.destroy();
    this.texture?.destroy(true);
    this.sprite = null;
    this.texture = null;
    this.canvas = null;
    this.ctx = null;
    this.world = null;
  }

  setViewer(x: number, y: number): void {
    const nx = Math.round(x);
    const ny = Math.round(y);
    if (nx === this.viewerX && ny === this.viewerY) return;
    this.viewerX = nx;
    this.viewerY = ny;
    // Keep FoW “visible” ring aligned with sim LOS cache.
    this.world?.updateSight({ x: nx, y: ny });
    this.dirty = true;
  }

  /** Call after revealAround / any known[] change. */
  markDirty(): void {
    this.dirty = true;
  }

  sync(): void {
    if (!this.dirty || !this.world || !this.ctx || !this.canvas || !this.texture) {
      return;
    }
    this.dirty = false;
    const world = this.world;
    const n = world.size;
    const img = this.ctx.createImageData(n, n);
    const data = img.data;
    const hasViewer = this.viewerX >= 0 && this.viewerY >= 0;

    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = (y * n + x) * 4;
        data[i] = FOG_RGB.r;
        data[i + 1] = FOG_RGB.g;
        data[i + 2] = FOG_RGB.b;

        if (world.get(x, y) === 'sea') {
          data[i + 3] = 0;
          continue;
        }

        let a = FOG_ALPHA_UNKNOWN;
        if (world.known[y]![x] !== null) {
          a =
            hasViewer && world.isVisible(x, y)
              ? FOG_ALPHA_VISIBLE
              : FOG_ALPHA_EXPLORED;
        }
        data[i + 3] = Math.round(a * 255);
      }
    }

    // Soften tile edges ~1–2 cells before GPU BlurFilter.
    const soft = document.createElement('canvas');
    soft.width = n;
    soft.height = n;
    const softCtx = soft.getContext('2d')!;
    softCtx.putImageData(img, 0, 0);
    this.ctx.clearRect(0, 0, n, n);
    this.ctx.filter = 'blur(1.2px)';
    this.ctx.drawImage(soft, 0, 0);
    this.ctx.filter = 'none';
    this.texture.source.update();
  }
}

/** Warm additive vision disc that follows the man with a slow flicker. */
export class VisionLight {
  readonly sprite: Sprite;
  private t = 0;

  constructor() {
    const radiusPx = TILE_W * LIGHT_RADIUS_TILES * 0.55;
    this.sprite = makeRadialLight(radiusPx, LIGHT_COLOR, LIGHT_ALPHA);
  }

  /** Attach under the man body (caller parents it). */
  attach(parent: Container): void {
    this.sprite.zIndex = 1;
    this.sprite.y = -6;
    parent.addChild(this.sprite);
  }

  tick(dtSec: number): void {
    this.t += dtSec;
    const wave = Math.sin((this.t * Math.PI * 2) / LIGHT_FLICKER_PERIOD);
    this.sprite.alpha = LIGHT_ALPHA * (1 + LIGHT_FLICKER_AMT * wave);
  }
}

function makeRadialLight(
  radiusPx: number,
  color: number,
  alpha: number,
): Sprite {
  const size = Math.ceil(radiusPx * 2);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    radiusPx * 0.12,
    size / 2,
    size / 2,
    radiusPx,
  );
  grad.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
  grad.addColorStop(0.45, `rgba(${r},${g},${b},${alpha * 0.45})`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'linear';
  const spr = new Sprite(tex);
  spr.anchor.set(0.5, 0.5);
  spr.blendMode = 'add';
  spr.alpha = alpha;
  return spr;
}

interface DiscoveryFx {
  life: number;
  maxLife: number;
  ring: Graphics;
  label: Text;
  x: number;
  y: number;
}

/**
 * Hover diamond, intent outline, and first-discovery pulse rings + labels.
 */
export class HighlightLayer {
  readonly root = new Container();
  private readonly hover = new Graphics();
  private readonly intent = new Graphics();
  private readonly fxRoot = new Container();
  private readonly discoveries: DiscoveryFx[] = [];
  private hoverTile: { x: number; y: number } | null = null;
  private intentTile: { x: number; y: number } | null = null;
  private t = 0;

  constructor() {
    this.root.addChild(this.hover, this.intent, this.fxRoot);
    this.hover.eventMode = 'none';
    this.intent.eventMode = 'none';
  }

  clear(): void {
    for (const d of this.discoveries) {
      d.ring.destroy();
      d.label.destroy();
    }
    this.discoveries.length = 0;
    this.fxRoot.removeChildren();
    this.hover.clear();
    this.intent.clear();
    this.hoverTile = null;
    this.intentTile = null;
  }

  setHover(tile: { x: number; y: number } | null): void {
    if (
      tile?.x === this.hoverTile?.x &&
      tile?.y === this.hoverTile?.y
    ) {
      return;
    }
    this.hoverTile = tile;
    this.paintHover();
  }

  setIntent(tile: { x: number; y: number } | null): void {
    if (
      tile?.x === this.intentTile?.x &&
      tile?.y === this.intentTile?.y
    ) {
      return;
    }
    this.intentTile = tile;
  }

  /** Soft glow ring + floating name for a first-seen tile type / item. */
  spawnDiscovery(x: number, y: number, label: string): void {
    const s = gridToScreen(x, y);
    const ring = new Graphics();
    const text = new Text({
      text: label.toUpperCase(),
      style: {
        fontFamily: 'Cascadia Code, Consolas, monospace',
        fontSize: 12,
        fill: 0xfff2c4,
        stroke: { color: 0x0b1220, width: 3 },
        fontWeight: '700',
      },
    });
    text.anchor.set(0.5, 1);
    text.x = s.x;
    text.y = s.y - 20;
    this.fxRoot.addChild(ring, text);
    this.discoveries.push({
      life: DISCOVER_LIFE,
      maxLife: DISCOVER_LIFE,
      ring,
      label: text,
      x: s.x,
      y: s.y,
    });
  }

  tick(dtSec: number, man: Man): void {
    this.t += dtSec;
    this.paintIntent(man);
    this.tickDiscoveries(dtSec);
  }

  private paintHover(): void {
    this.hover.clear();
    const tile = this.hoverTile;
    if (!tile) return;
    const { x: cx, y: cy } = gridToScreen(tile.x, tile.y);
    // Feathered soft diamond: concentric fills, no hard stroke.
    const layers = [
      { s: 1.15, a: HOVER_ALPHA * 0.25 },
      { s: 1.0, a: HOVER_ALPHA * 0.55 },
      { s: 0.82, a: HOVER_ALPHA },
      { s: 0.55, a: HOVER_ALPHA * 0.7 },
    ];
    for (const L of layers) {
      this.hover
        .poly(softDiamond(cx, cy, TILE_W * L.s, TILE_H * L.s))
        .fill({ color: 0xffffff, alpha: L.a });
    }
  }

  private paintIntent(man: Man): void {
    this.intent.clear();
    const tile = resolveIntentTile(man) ?? this.intentTile;
    if (!tile) return;
    const { x: cx, y: cy } = gridToScreen(tile.x, tile.y);
    const pulse = 0.35 + 0.25 * Math.sin(this.t * 4);
    // Soft outline: a few nested strokes fading out.
    const rings = [
      { s: 1.05, w: 3, a: pulse * 0.2 },
      { s: 1.0, w: 2, a: pulse * 0.45 },
      { s: 0.94, w: 1.5, a: pulse * 0.35 },
    ];
    for (const r of rings) {
      this.intent.poly(softDiamond(cx, cy, TILE_W * r.s, TILE_H * r.s)).stroke({
        width: r.w,
        color: 0xffe6a8,
        alpha: r.a,
      });
    }
  }

  private tickDiscoveries(dtSec: number): void {
    for (let i = this.discoveries.length - 1; i >= 0; i--) {
      const d = this.discoveries[i]!;
      d.life -= dtSec;
      const u = 1 - Math.max(0, d.life) / d.maxLife;
      // Ease-out: expand + fade.
      const ease = 1 - (1 - u) * (1 - u);
      const scale = 0.7 + ease * 0.9;
      const alpha = 1 - ease;
      d.ring.clear();
      d.ring
        .poly(softDiamond(d.x, d.y, TILE_W * scale, TILE_H * scale))
        .stroke({ width: 2.5, color: 0xfff2c4, alpha: alpha * 0.85 });
      d.ring
        .poly(softDiamond(d.x, d.y, TILE_W * scale * 0.85, TILE_H * scale * 0.85))
        .fill({ color: 0xfff2c4, alpha: alpha * 0.12 });
      d.label.y = d.y - 20 - ease * 28;
      d.label.alpha = alpha;
      if (d.life <= 0) {
        this.fxRoot.removeChild(d.ring, d.label);
        d.ring.destroy();
        d.label.destroy();
        this.discoveries.splice(i, 1);
      }
    }
  }
}

function softDiamond(cx: number, cy: number, w: number, h: number): number[] {
  const hw = w / 2;
  const hh = h / 2;
  return [cx, cy - hh, cx + hw, cy, cx, cy + hh, cx - hw, cy];
}

/** Destination while walking; otherwise the tile of a brief use action. */
export function resolveIntentTile(man: Man): { x: number; y: number } | null {
  if (man.moving) return { x: man.x, y: man.y };
  if (
    man.action === 'drink' ||
    man.action === 'eat' ||
    man.action === 'gather' ||
    man.action === 'craft'
  ) {
    return { x: man.x, y: man.y };
  }
  return null;
}

export function discoveryLabel(type: TileType): string {
  switch (type) {
    case 'tree':
      return 'TREE';
    case 'stone':
      return 'STONE';
    case 'sand':
      return 'SAND';
    case 'freshwater':
      return 'FRESHWATER';
    case 'sea':
      return 'SEA';
    case 'berry':
      return 'BERRY BUSH';
    case 'poisonBerry':
      return 'RED BERRY BUSH';
    case 'stump':
      return 'STUMP';
    case 'burntStump':
      return 'ASH';
    case 'burningTree':
      return 'FIRE';
    case 'campfire':
      return 'CAMPFIRE';
    case 'grass':
      return 'GRASS';
    default:
      return String(type).toUpperCase();
  }
}
