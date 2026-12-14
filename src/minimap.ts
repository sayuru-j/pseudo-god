import { TILE_COLORS, type World } from './world';
import type { Man } from './man';
import { fogBrightness } from './tilesRender';

const SIZE = 150;

/**
 * Bottom-right minimap: every tile at real type;
 * sea always full colour; unknown land/fresh = fog tint.
 */
export class Minimap {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'minimap';
    this.canvas.width = SIZE;
    this.canvas.height = SIZE;
    parent.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('minimap 2d context missing');
    this.ctx = ctx;
  }

  destroy(): void {
    this.canvas.remove();
  }

  draw(world: World, man: Man): void {
    const { ctx, canvas } = this;
    const n = world.size;
    const cell = SIZE / n;

    ctx.fillStyle = `#${TILE_COLORS.sea.toString(16).padStart(6, '0')}`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const view = man.pos;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const type = world.get(x, y);
        const bright = fogBrightness(world, x, y, view.x, view.y);
        const color = scaleRgb(TILE_COLORS[type], bright);
        ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
        ctx.fillRect(x * cell, y * cell, Math.ceil(cell), Math.ceil(cell));
      }
    }

    const p = view;
    ctx.fillStyle = '#ffcc66';
    ctx.beginPath();
    ctx.arc(
      (p.x + 0.5) * cell,
      (p.y + 0.5) * cell,
      Math.max(2, cell * 1.2),
      0,
      Math.PI * 2,
    );
    ctx.fill();
    ctx.strokeStyle = '#1a1f24';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function scaleRgb(color: number, factor: number): number {
  const r = Math.min(255, Math.round(((color >> 16) & 0xff) * factor));
  const g = Math.min(255, Math.round(((color >> 8) & 0xff) * factor));
  const b = Math.min(255, Math.round((color & 0xff) * factor));
  return (r << 16) | (g << 8) | b;
}
