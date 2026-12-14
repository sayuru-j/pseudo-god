import { Container, Graphics } from 'pixi.js';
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

/** Minimal recording HUD + speed badge + thought bubbles. */
export class RecordingUi {
  readonly root: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly thirstFill: HTMLElement;
  private readonly hungerFill: HTMLElement;
  private readonly energyFill: HTMLElement;
  private readonly speedBadge: HTMLElement;
  private lastBubbleAt = -Infinity;
  private bubbleEl: HTMLElement | null = null;
  private bubbleTimer = 0;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'rec-hud';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="rec-clock" data-rec-clock>Day 1  06:00</div>
      <div class="rec-needs" aria-hidden="true">
        <div class="rec-need" title="Thirst">
          <span class="rec-icon thirst">💧</span>
          <div class="rec-bar"><div class="rec-fill thirst" data-rec-thirst></div></div>
        </div>
        <div class="rec-need" title="Hunger">
          <span class="rec-icon hunger">🍖</span>
          <div class="rec-bar"><div class="rec-fill hunger" data-rec-hunger></div></div>
        </div>
        <div class="rec-need" title="Tiredness">
          <span class="rec-icon energy">⚡</span>
          <div class="rec-bar"><div class="rec-fill energy" data-rec-energy></div></div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.speedBadge = document.createElement('div');
    this.speedBadge.id = 'rec-speed';
    this.speedBadge.hidden = true;
    parent.appendChild(this.speedBadge);

    this.clockEl = this.root.querySelector('[data-rec-clock]')!;
    this.thirstFill = this.root.querySelector('[data-rec-thirst]')!;
    this.hungerFill = this.root.querySelector('[data-rec-hunger]')!;
    this.energyFill = this.root.querySelector('[data-rec-energy]')!;
  }

  setActive(on: boolean): void {
    this.root.hidden = !on;
    if (!on) {
      this.speedBadge.hidden = true;
      this.clearBubble();
    }
  }

  update(clockLabel: string, stats: ManStats, speed: number): void {
    // "Day X  HH:MM" — tighten double space if formatGameClock uses single.
    this.clockEl.textContent = clockLabel.replace(
      /^(Day \d+)\s+/,
      '$1  ',
    );
    // All bars fill as the need gets worse.
    this.thirstFill.style.width = `${stats.thirst}%`;
    this.hungerFill.style.width = `${stats.hunger}%`;
    this.energyFill.style.width = `${100 - stats.energy}%`;

    if (speed > 2) {
      this.speedBadge.hidden = false;
      this.speedBadge.textContent = `▶▶ ${formatSpeed(speed)}`;
    } else {
      this.speedBadge.hidden = true;
    }
  }

  /**
   * Show a thought bubble above the man (screen space). Rate-limited.
   * Returns true if shown.
   */
  tryBubble(
    text: string,
    manScreen: { x: number; y: number },
    nowMs: number,
  ): boolean {
    if (nowMs - this.lastBubbleAt < REC_BUBBLE_COOLDOWN_MS) return false;
    this.lastBubbleAt = nowMs;
    this.clearBubble();
    const el = document.createElement('div');
    el.className = 'rec-bubble';
    el.textContent = text;
    document.getElementById('app')?.appendChild(el);
    this.bubbleEl = el;
    this.bubbleTimer = REC_BUBBLE_LIFE_SEC;
    this.positionBubble(manScreen);
    return true;
  }

  tickBubble(dtSec: number, manScreen: { x: number; y: number }): void {
    if (!this.bubbleEl) return;
    this.bubbleTimer -= dtSec;
    this.positionBubble(manScreen);
    if (this.bubbleTimer <= 0) this.clearBubble();
  }

  private positionBubble(manScreen: { x: number; y: number }): void {
    if (!this.bubbleEl) return;
    const stage = document.getElementById('stage');
    const rect = stage?.getBoundingClientRect();
    const ox = rect?.left ?? 0;
    const oy = rect?.top ?? 0;
    this.bubbleEl.style.transform = `translate(${ox + manScreen.x}px, ${oy + manScreen.y - 48}px) translate(-50%, -100%)`;
  }

  private clearBubble(): void {
    this.bubbleEl?.remove();
    this.bubbleEl = null;
    this.bubbleTimer = 0;
  }
}

function formatSpeed(speed: number): string {
  if (Number.isInteger(speed)) return `${speed}×`;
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
      // Seeking water — only if he has the word.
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

  /** Peek without clearing. */
  peek(): ThoughtKind | null {
    return this.pending;
  }

  /** Consume one pending thought, if any. */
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
 * Intro cinematic for ?rec=1&intro=1.
 * Call tick(dt) every frame; when phase === 'done', start the sim.
 */
export class IntroSequence {
  phase: IntroPhase = 'idle';
  private t = 0;
  private readonly overlay: HTMLElement;
  private readonly title: HTMLElement;
  private readonly beam: Graphics;
  private readonly tileRoot: Container;
  private readonly entityRoot: Container;
  private readonly manRoot: Container;
  private readonly spawn: GridPos;
  private revealRadius = 0;

  constructor(opts: {
    appRoot: HTMLElement;
    worldLayer?: Container;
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

    this.overlay = document.createElement('div');
    this.overlay.id = 'rec-intro';
    this.overlay.innerHTML = `<p class="rec-intro-text"></p>`;
    opts.appRoot.appendChild(this.overlay);
    this.title = this.overlay.querySelector('.rec-intro-text')!;

    this.beam = new Graphics();
    opts.boltParent.addChild(this.beam);
    this.beam.alpha = 0;
  }

  start(): void {
    this.phase = 'black';
    this.t = 0;
    this.overlay.className = 'black';
    this.title.textContent = '';
    this.title.style.opacity = '0';
    this.tileRoot.alpha = 0;
    this.entityRoot.alpha = 0;
    this.manRoot.alpha = 0;
    this.beam.alpha = 0;
    this.revealRadius = 0;
  }

  /** Returns true while intro is still running. */
  get active(): boolean {
    return this.phase !== 'idle' && this.phase !== 'done';
  }

  tick(dtSec: number): void {
    if (!this.active) return;
    this.t += dtSec;

    if (this.phase === 'black') {
      this.overlay.className = 'black';
      if (this.t >= 3) {
        this.phase = 'text';
        this.t = 0;
        this.title.textContent = 'Before everything... there was nothing.';
        this.title.style.opacity = '0';
      }
      return;
    }

    if (this.phase === 'text') {
      // Fade text in 0–1s, hold, fade out 2.5–3.5s
      if (this.t < 1) this.title.style.opacity = String(this.t);
      else if (this.t < 2.5) this.title.style.opacity = '1';
      else this.title.style.opacity = String(Math.max(0, 1 - (this.t - 2.5)));
      if (this.t >= 3.5) {
        this.phase = 'sea';
        this.t = 0;
        this.title.textContent = '';
        this.overlay.className = 'fade';
      }
      return;
    }

    if (this.phase === 'sea') {
      // Overlay fades → sea backdrop visible; island still hidden.
      const a = Math.max(0, 1 - this.t / 1.2);
      this.overlay.style.opacity = String(a);
      if (this.t >= 1.2) {
        this.overlay.style.opacity = '0';
        this.overlay.className = 'hidden';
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
      // Ease out radius growth.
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
        this.overlay.remove();
      }
    }
  }

  /** Optional hook set by main to drive tile pop-in. */
  onIslandReveal: ((radius: number) => void) | null = null;

  private applyIslandReveal(radius: number): void {
    this.onIslandReveal?.(radius);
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
    this.overlay.remove();
    this.beam.destroy();
  }
}
