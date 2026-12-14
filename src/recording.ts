import { Container, Graphics, Text } from 'pixi.js';
import { gridToScreen } from './iso';
import type { ManStats } from './man';
import type { GridPos } from './iso';

export const REC_ZOOM = 1.5;
export const REC_ZOOM_DISCOVERY = 2;
export const REC_FOLLOW_LERP = 0.045;
export const REC_BUBBLE_COOLDOWN_MS = 30_000;
export const REC_BUBBLE_LIFE_SEC = 3;

const SPEED_KEYS: Record<string, number> = {
  '1': 1,
  '2': 2,
  '3': 10,
  '4': 50,
  '5': 200,
};

export function readRecFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('rec');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

export function readIntroFlag(): boolean {
  try {
    const v = new URLSearchParams(window.location.search).get('intro');
    return v === '1' || v === 'true';
  } catch {
    return false;
  }
}

export function speedFromKey(key: string): number | null {
  return SPEED_KEYS[key] ?? null;
}

const FONT = 'Cascadia Code, Consolas, monospace';

/**
 * Screen-space recording HUD drawn on the Pixi stage (captured by MediaRecorder).
 * Thought bubbles live in world space above the man.
 */
export class RecordingUi {
  /** Fixed to the viewport — parent under pixi.stage. */
  readonly screenRoot = new Container();
  /** World-space bubbles — parent under worldLayer / floatLayer. */
  readonly worldRoot = new Container();

  private readonly clockText: Text;
  private readonly speedText: Text;
  private readonly thirstFill: Graphics;
  private readonly hungerFill: Graphics;
  private readonly energyFill: Graphics;
  private readonly barW = 52;
  private readonly barH = 5;
  private lastBubbleAt = -Infinity;
  private bubble: Container | null = null;
  private bubbleTimer = 0;
  private active = false;

  constructor() {
    this.screenRoot.eventMode = 'none';
    this.worldRoot.eventMode = 'none';
    this.screenRoot.visible = false;

    this.clockText = new Text({
      text: 'Day 1  06:00',
      style: {
        fontFamily: FONT,
        fontSize: 13,
        fill: 0xf2f5f8,
        stroke: { color: 0x000000, width: 3 },
      },
    });
    this.clockText.alpha = 0.7;
    this.clockText.x = 12;
    this.clockText.y = 10;

    this.speedText = new Text({
      text: '',
      style: {
        fontFamily: FONT,
        fontSize: 11,
        fill: 0xf2f5f8,
        stroke: { color: 0x000000, width: 3 },
      },
    });
    this.speedText.alpha = 0.7;
    this.speedText.visible = false;

    const needs = new Container();
    needs.x = 12;
    needs.y = 30;
    needs.alpha = 0.7;

    this.thirstFill = makeNeedRow(needs, 0, 0x3a9fd4, '~');
    this.hungerFill = makeNeedRow(needs, 1, 0xd4a03a, '*');
    this.energyFill = makeNeedRow(needs, 2, 0xc9a227, '=');

    this.screenRoot.addChild(this.clockText, needs, this.speedText);
  }

  layout(screenW: number): void {
    this.speedText.x = screenW - 12;
    this.speedText.anchor.set(1, 0);
    this.speedText.y = 10;
  }

  setActive(on: boolean): void {
    this.active = on;
    this.screenRoot.visible = on;
    if (!on) {
      this.speedText.visible = false;
      this.clearBubble();
    }
  }

  update(clockLabel: string, stats: ManStats, speed: number): void {
    if (!this.active) return;
    this.clockText.text = clockLabel.replace(/^(Day \d+)\s+/, '$1  ');
    paintBar(this.thirstFill, stats.thirst, this.barW, this.barH, 0x3a9fd4);
    paintBar(this.hungerFill, stats.hunger, this.barW, this.barH, 0xd4a03a);
    paintBar(
      this.energyFill,
      100 - stats.energy,
      this.barW,
      this.barH,
      0xc9a227,
    );

    if (speed > 2) {
      this.speedText.visible = true;
      this.speedText.text = `>> ${formatSpeed(speed)}`;
    } else {
      this.speedText.visible = false;
    }
  }

  /**
   * World-space bubble above the man. `manWorld` is iso screen pos (pre-camera).
   */
  tryBubble(text: string, manWorld: { x: number; y: number }, nowMs: number): boolean {
    if (!this.active) return false;
    if (nowMs - this.lastBubbleAt < REC_BUBBLE_COOLDOWN_MS) return false;
    this.lastBubbleAt = nowMs;
    this.clearBubble();

    const box = new Container();
    const label = new Text({
      text,
      style: {
        fontFamily: FONT,
        fontSize: 11,
        fill: 0x1a1f24,
      },
    });
    label.anchor.set(0.5, 0.5);
    const padX = 8;
    const padY = 5;
    const w = Math.max(24, label.width + padX * 2);
    const h = Math.max(16, label.height + padY * 2);
    const bg = new Graphics();
    bg.roundRect(-w / 2, -h, w, h, 2).fill(0xf4efe4);
    bg.roundRect(-w / 2, -h, w, h, 2).stroke({ width: 2, color: 0x1a1f24 });
    // Tail
    bg.moveTo(-4, 0);
    bg.lineTo(0, 6);
    bg.lineTo(4, 0);
    bg.fill(0xf4efe4);
    bg.moveTo(-4, 0);
    bg.lineTo(0, 6);
    bg.lineTo(4, 0);
    bg.stroke({ width: 2, color: 0x1a1f24 });
    label.y = -h / 2;
    box.addChild(bg, label);
    box.x = manWorld.x;
    box.y = manWorld.y - 36;
    this.worldRoot.addChild(box);
    this.bubble = box;
    this.bubbleTimer = REC_BUBBLE_LIFE_SEC;
    return true;
  }

  tickBubble(dtSec: number, manWorld: { x: number; y: number }): void {
    if (!this.bubble) return;
    this.bubbleTimer -= dtSec;
    this.bubble.x = manWorld.x;
    this.bubble.y = manWorld.y - 36;
    if (this.bubbleTimer <= 0) this.clearBubble();
  }

  private clearBubble(): void {
    this.bubble?.destroy({ children: true });
    this.bubble = null;
    this.bubbleTimer = 0;
  }
}

function makeNeedRow(
  parent: Container,
  index: number,
  color: number,
  icon: string,
): Graphics {
  const row = new Container();
  row.y = index * 12;
  const iconText = new Text({
    text: icon,
    style: { fontFamily: FONT, fontSize: 10, fill: 0xf2f5f8 },
  });
  iconText.y = -1;
  const track = new Graphics();
  track.rect(14, 2, 52, 5).fill({ color: 0x000000, alpha: 0.45 });
  track.rect(14, 2, 52, 5).stroke({ width: 1, color: 0xffffff, alpha: 0.25 });
  const fill = new Graphics();
  fill.x = 14;
  fill.y = 2;
  paintBar(fill, 0, 52, 5, color);
  row.addChild(iconText, track, fill);
  parent.addChild(row);
  return fill;
}

function paintBar(
  g: Graphics,
  pct: number,
  w: number,
  h: number,
  color: number,
): void {
  g.clear();
  const fw = Math.max(0, Math.min(100, pct)) / 100 * w;
  if (fw > 0) g.rect(0, 0, fw, h).fill(color);
}

function formatSpeed(speed: number): string {
  return `${speed}×`;
}

export type ThoughtKind =
  | 'discover'
  | 'sick'
  | 'burned'
  | 'recipe'
  | 'thirsty';

/** Map brain/sim events to words he knows. */
export function thoughtFor(
  kind: ThoughtKind,
  knownWords: ReadonlySet<string>,
): string | null {
  switch (kind) {
    case 'discover':
      return '?';
    case 'sick':
      return 'ugh...';
    case 'burned':
      return knownWords.has('hot') || knownWords.has('fire') ? 'HOT!' : null;
    case 'recipe':
      return '!';
    case 'thirsty':
      return knownWords.has('water') ? 'water...?' : null;
    default:
      return null;
  }
}

/** Track which thought kinds are allowed from sim events. */
export class ThoughtDirector {
  private knownWords = new Set<string>(['water', 'hot', 'fire']);
  private pending: ThoughtKind | null = null;

  noteDiscovery(_label: string): void {
    this.pending = 'discover';
  }

  noteSick(): void {
    this.pending = 'sick';
  }

  noteBurned(): void {
    this.knownWords.add('hot');
    this.knownWords.add('fire');
    this.pending = 'burned';
  }

  noteRecipe(): void {
    this.pending = 'recipe';
  }

  noteThirstySearch(): void {
    this.pending = 'thirsty';
  }

  peek(): ThoughtKind | null {
    return this.pending;
  }

  take(): ThoughtKind | null {
    const k = this.pending;
    this.pending = null;
    return k;
  }

  words(): ReadonlySet<string> {
    return this.knownWords;
  }
}

export type IntroPhase =
  | 'idle'
  | 'black'
  | 'text'
  | 'sea'
  | 'island'
  | 'beam'
  | 'man'
  | 'done';

/**
 * Intro cinematic for ?rec=1&intro=1 — all visuals on Pixi (captured).
 */
export class IntroSequence {
  phase: IntroPhase = 'idle';
  private t = 0;
  private readonly overlay: Graphics;
  private readonly title: Text;
  private readonly uiRoot: Container;
  private readonly beam: Graphics;
  private readonly tileRoot: Container;
  private readonly entityRoot: Container;
  private readonly manRoot: Container;
  private readonly spawn: GridPos;
  private revealRadius = 0;
  private screenW = 800;
  private screenH = 600;

  constructor(opts: {
    /** Screen-space parent (pixi.stage). */
    uiParent: Container;
    tileRoot: Container;
    entityRoot: Container;
    manRoot: Container;
    spawn: GridPos;
    boltParent: Container;
  }) {
    this.tileRoot = opts.tileRoot;
    this.entityRoot = opts.entityRoot;
    this.manRoot = opts.manRoot;
    this.spawn = opts.spawn;

    this.uiRoot = new Container();
    this.uiRoot.eventMode = 'none';
    opts.uiParent.addChild(this.uiRoot);

    this.overlay = new Graphics();
    this.title = new Text({
      text: '',
      style: {
        fontFamily: 'Segoe UI, Trebuchet MS, sans-serif',
        fontSize: 22,
        fill: 0xffffff,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: 520,
      },
    });
    this.title.anchor.set(0.5);
    this.title.alpha = 0;
    this.uiRoot.addChild(this.overlay, this.title);

    this.beam = new Graphics();
    opts.boltParent.addChild(this.beam);
    this.beam.alpha = 0;
  }

  resize(w: number, h: number): void {
    this.screenW = w;
    this.screenH = h;
    this.title.x = w / 2;
    this.title.y = h / 2;
    this.title.style.wordWrapWidth = Math.min(520, w - 48);
    this.paintOverlay(this.overlay.alpha > 0 ? this.overlay.alpha : 1);
  }

  start(): void {
    this.phase = 'black';
    this.t = 0;
    this.title.text = '';
    this.title.alpha = 0;
    this.paintOverlay(1);
    this.uiRoot.visible = true;
    this.tileRoot.alpha = 0;
    this.entityRoot.alpha = 0;
    this.manRoot.alpha = 0;
    this.beam.alpha = 0;
    this.revealRadius = 0;
  }

  get active(): boolean {
    return this.phase !== 'idle' && this.phase !== 'done';
  }

  tick(dtSec: number): void {
    if (!this.active) return;
    this.t += dtSec;

    if (this.phase === 'black') {
      this.paintOverlay(1);
      if (this.t >= 3) {
        this.phase = 'text';
        this.t = 0;
        this.title.text = 'Before everything... there was nothing.';
        this.title.alpha = 0;
      }
      return;
    }

    if (this.phase === 'text') {
      this.paintOverlay(1);
      if (this.t < 1) this.title.alpha = this.t;
      else if (this.t < 2.5) this.title.alpha = 1;
      else this.title.alpha = Math.max(0, 1 - (this.t - 2.5));
      if (this.t >= 3.5) {
        this.phase = 'sea';
        this.t = 0;
        this.title.text = '';
        this.title.alpha = 0;
      }
      return;
    }

    if (this.phase === 'sea') {
      const a = Math.max(0, 1 - this.t / 1.2);
      this.paintOverlay(a);
      if (this.t >= 1.2) {
        this.paintOverlay(0);
        this.uiRoot.visible = false;
        this.phase = 'island';
        this.t = 0;
        this.tileRoot.alpha = 1;
        this.entityRoot.alpha = 1;
        this.manRoot.alpha = 0;
        this.applyIslandReveal(0);
      }
      return;
    }

    if (this.phase === 'island') {
      const u = Math.min(1, this.t / 4);
      const ease = 1 - (1 - u) * (1 - u);
      this.revealRadius = ease * 90;
      this.applyIslandReveal(this.revealRadius);
      if (this.t >= 4) {
        this.applyIslandReveal(999);
        this.phase = 'beam';
        this.t = 0;
        this.paintBeam();
      }
      return;
    }

    if (this.phase === 'beam') {
      this.paintBeam();
      this.beam.alpha = Math.min(1, this.t / 0.6) * 0.85;
      if (this.t >= 1.2) {
        this.phase = 'man';
        this.t = 0;
        this.manRoot.alpha = 0;
      }
      return;
    }

    if (this.phase === 'man') {
      this.manRoot.alpha = Math.min(1, this.t / 0.8);
      this.beam.alpha = Math.max(0, 0.85 * (1 - (this.t - 0.4) / 1.2));
      if (this.t >= 1.6) {
        this.manRoot.alpha = 1;
        this.beam.alpha = 0;
        this.beam.clear();
        this.phase = 'done';
        this.uiRoot.visible = false;
      }
    }
  }

  onIslandReveal: ((radius: number) => void) | null = null;

  private applyIslandReveal(radius: number): void {
    this.onIslandReveal?.(radius);
  }

  private paintOverlay(alpha: number): void {
    this.overlay.clear();
    if (alpha <= 0) {
      this.overlay.alpha = 0;
      return;
    }
    this.overlay.alpha = 1;
    this.overlay
      .rect(0, 0, this.screenW, this.screenH)
      .fill({ color: 0x000000, alpha });
  }

  private paintBeam(): void {
    const s = gridToScreen(this.spawn.x, this.spawn.y);
    this.beam.clear();
    const h = 220;
    this.beam
      .rect(s.x - 6, s.y - h, 12, h)
      .fill({ color: 0xfff6c8, alpha: 0.35 });
    this.beam
      .rect(s.x - 2, s.y - h, 4, h)
      .fill({ color: 0xffffff, alpha: 0.7 });
  }

  destroy(): void {
    this.uiRoot.destroy({ children: true });
    this.beam.destroy();
  }
}
