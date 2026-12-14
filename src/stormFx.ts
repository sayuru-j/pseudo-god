import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { gameAudio } from './audio';
import { gridToScreen, TILE_H } from './iso';

/**
 * Screen-space storm FX: darken, rain, flash, bolt, camera shake helper.
 */
export class StormFx {
  readonly root = new Container();
  private readonly darken = new Graphics();
  private readonly flash = new Graphics();
  private readonly rainLayer = new Container();
  private readonly bolt = new Graphics();
  private rainDrops: { g: Graphics; spd: number; x: number; y: number }[] = [];
  private flashLife = 0;
  private shakeLife = 0;
  private shakeAmp = 0;
  private rumbleLogged = false;
  private w = 800;
  private h = 600;
  private raining = false;

  constructor() {
    this.root.eventMode = 'none';
    this.root.addChild(this.darken, this.rainLayer, this.flash);
    this.flash.alpha = 0;
  }

  /** World-space bolt parented under the map layer by the caller. */
  get boltGfx(): Graphics {
    return this.bolt;
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.paintDarken();
    this.ensureRain(Math.min(120, Math.floor((w * h) / 12000)));
  }

  setRaining(on: boolean): void {
    if (this.raining === on) return;
    this.raining = on;
    this.rainLayer.visible = on;
    this.darken.visible = on;
    if (on && !this.rumbleLogged) {
      this.rumbleLogged = true;
      gameAudio.playThunder(1.1, 0.22);
    }
    if (!on) this.rumbleLogged = false;
  }

  strikeAt(tileX: number, tileY: number): void {
    const s = gridToScreen(tileX, tileY);
    this.bolt.clear();
    const topY = s.y - TILE_H * 8 - 40;
    const segs = 6 + Math.floor(Math.random() * 3);
    // Visual-only jaggedness (sim strike pos is seeded; bolt art need not be).
    let x = s.x + (Math.random() - 0.5) * 10;
    let y = topY;
    this.bolt.moveTo(x, y);
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const nx = s.x + (Math.random() - 0.5) * 28 * (1 - t);
      const ny = topY + (s.y - 8 - topY) * t;
      this.bolt.lineTo(nx, ny);
      x = nx;
      y = ny;
    }
    this.bolt.stroke({ width: 3, color: 0xffffff, alpha: 0.95 });
    this.bolt.stroke({ width: 8, color: 0xaaccff, alpha: 0.35 });
    this.bolt.alpha = 1;

    this.flashLife = 0.35;
    this.flash.clear();
    this.flash.rect(0, 0, this.w, this.h).fill({ color: 0xffffff, alpha: 1 });
    this.flash.alpha = 0.85;

    this.shakeLife = 0.4;
    this.shakeAmp = 10;
    gameAudio.playThunder(0.35 + Math.random() * 0.55, 0.48);
  }

  /**
   * Animate FX. Returns camera shake offset to apply to worldLayer.
   */
  tick(dtSec: number): { x: number; y: number } {
    if (this.raining) {
      for (const d of this.rainDrops) {
        d.y += d.spd * dtSec;
        d.x -= d.spd * 0.25 * dtSec;
        if (d.y > this.h + 10) {
          d.y = -10 - Math.random() * 40;
          d.x = Math.random() * (this.w + 40) - 20;
        }
        d.g.x = d.x;
        d.g.y = d.y;
      }
    }

    if (this.flashLife > 0) {
      this.flashLife -= dtSec;
      this.flash.alpha = Math.max(0, (this.flashLife / 0.35) * 0.85);
    } else {
      this.flash.alpha = 0;
    }

    if (this.bolt.alpha > 0) {
      this.bolt.alpha = Math.max(0, this.bolt.alpha - dtSec * 2.2);
      if (this.bolt.alpha <= 0) this.bolt.clear();
    }

    if (this.shakeLife > 0) {
      this.shakeLife -= dtSec;
      const t = this.shakeLife / 0.4;
      const a = this.shakeAmp * t;
      return {
        x: (Math.random() - 0.5) * 2 * a,
        y: (Math.random() - 0.5) * 2 * a,
      };
    }
    return { x: 0, y: 0 };
  }

  private paintDarken(): void {
    this.darken.clear();
    this.darken.rect(0, 0, this.w, this.h).fill({ color: 0x0b1220, alpha: 0.3 });
  }

  private ensureRain(count: number): void {
    while (this.rainDrops.length < count) {
      const g = new Graphics();
      g.moveTo(0, 0);
      g.lineTo(-2, 10);
      g.stroke({ width: 1.2, color: 0x9ec9e8, alpha: 0.45 });
      this.rainLayer.addChild(g);
      this.rainDrops.push({
        g,
        spd: 420 + Math.random() * 280,
        x: Math.random() * this.w,
        y: Math.random() * this.h,
      });
    }
    this.rainLayer.visible = this.raining;
  }
}

/** Procedural flame + smoke for a burning tile (world space). */
export class FireProp {
  readonly root = new Container();
  private readonly flame: Sprite;
  private readonly smoke: Graphics[] = [];
  private t = 0;

  constructor(kind: 'tree' | 'campfire') {
    const radius = kind === 'tree' ? 18 : 14;
    this.flame = makeFlameSprite(radius);
    this.flame.y = kind === 'tree' ? -28 : -10;
    this.root.addChild(this.flame);

    for (let i = 0; i < 5; i++) {
      const s = new Graphics();
      this.smoke.push(s);
      this.root.addChild(s);
    }
  }

  tick(dtSec: number): void {
    this.t += dtSec;
    const flicker = 0.85 + 0.15 * Math.sin(this.t * 11 + this.flame.x);
    this.flame.scale.set(0.9 + 0.15 * Math.sin(this.t * 7), flicker);
    this.flame.alpha = 0.75 + 0.2 * Math.sin(this.t * 13);

    for (let i = 0; i < this.smoke.length; i++) {
      const phase = this.t * 0.35 + i * 0.7;
      const u = (phase % 1.6) / 1.6;
      const g = this.smoke[i]!;
      g.clear();
      const x = Math.sin(phase * 3 + i) * (6 + u * 10);
      const y = -20 - u * 90;
      const r = 4 + u * 14;
      const a = (1 - u) * 0.28;
      g.circle(x, y, r).fill({ color: 0x6b7280, alpha: a });
    }
  }
}

function makeFlameSprite(radiusPx: number): Sprite {
  const size = Math.ceil(radiusPx * 2.4);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size / 2;
  const cy = size * 0.65;
  const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, radiusPx);
  grad.addColorStop(0, 'rgba(255, 250, 200, 0.95)');
  grad.addColorStop(0.35, 'rgba(255, 160, 40, 0.85)');
  grad.addColorStop(0.7, 'rgba(220, 60, 10, 0.55)');
  grad.addColorStop(1, 'rgba(120, 20, 0, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(cx, cy - radiusPx * 1.1);
  ctx.quadraticCurveTo(cx + radiusPx, cy, cx, cy + radiusPx * 0.3);
  ctx.quadraticCurveTo(cx - radiusPx, cy, cx, cy - radiusPx * 1.1);
  ctx.fill();
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'linear';
  const spr = new Sprite(tex);
  spr.anchor.set(0.5, 0.7);
  spr.blendMode = 'add';
  return spr;
}
