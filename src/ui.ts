import type { ManStats } from './man';
import type { TileType } from './world';
import { TILE_LABELS } from './world';

export type SpeedMode = 0 | 1 | 2 | 4;

export interface UiCallbacks {
  onPauseToggle: () => void;
  onSpeedChange: (speed: SpeedMode) => void;
}

export class Ui {
  readonly root: HTMLElement;
  private thirstFill: HTMLElement;
  private hungerFill: HTMLElement;
  private energyFill: HTMLElement;
  private intelEl: HTMLElement;
  private actionEl: HTMLElement;
  private clockEl: HTMLElement;
  private seedEl: HTMLElement;
  private logEl: HTMLElement;
  private pauseBtn: HTMLButtonElement;
  private speedBtns: HTMLButtonElement[] = [];
  private paused = false;
  private speed: SpeedMode = 1;

  constructor(parent: HTMLElement, seed: number, callbacks: UiCallbacks) {
    this.root = document.createElement('div');
    this.root.id = 'hud';
    this.root.innerHTML = `
      <header class="hud-header">
        <h1>Tales of the Pseudo God</h1>
        <p class="meta">seed <span data-seed></span></p>
        <p class="clock" data-clock>Day 1 00:00</p>
      </header>
      <section class="stats" aria-label="Needs">
        <div class="stat">
          <label>Thirst</label>
          <div class="bar"><div class="fill thirst" data-thirst></div></div>
        </div>
        <div class="stat">
          <label>Hunger</label>
          <div class="bar"><div class="fill hunger" data-hunger></div></div>
        </div>
        <div class="stat">
          <label>Energy</label>
          <div class="bar"><div class="fill energy" data-energy></div></div>
        </div>
        <div class="stat intel">
          <label>Intelligence</label>
          <span data-intel>1</span>
        </div>
        <p class="action" data-action>idle</p>
      </section>
      <section class="controls" aria-label="Simulation controls">
        <button type="button" data-pause>Pause</button>
        <div class="speeds" role="group" aria-label="Speed">
          <button type="button" data-speed="1" class="active">1×</button>
          <button type="button" data-speed="2">2×</button>
          <button type="button" data-speed="4">4×</button>
        </div>
      </section>
      <section class="log-panel" aria-label="Discovery log">
        <h2>Discoveries</h2>
        <ul data-log></ul>
      </section>
    `;

    parent.appendChild(this.root);

    this.thirstFill = this.root.querySelector('[data-thirst]')!;
    this.hungerFill = this.root.querySelector('[data-hunger]')!;
    this.energyFill = this.root.querySelector('[data-energy]')!;
    this.intelEl = this.root.querySelector('[data-intel]')!;
    this.actionEl = this.root.querySelector('[data-action]')!;
    this.clockEl = this.root.querySelector('[data-clock]')!;
    this.seedEl = this.root.querySelector('[data-seed]')!;
    this.logEl = this.root.querySelector('[data-log]')!;
    this.pauseBtn = this.root.querySelector('[data-pause]')!;

    this.seedEl.textContent = String(seed);

    this.pauseBtn.addEventListener('click', () => {
      this.paused = !this.paused;
      this.pauseBtn.textContent = this.paused ? 'Resume' : 'Pause';
      this.pauseBtn.classList.toggle('active', this.paused);
      callbacks.onPauseToggle();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((btn) => {
      this.speedBtns.push(btn);
      btn.addEventListener('click', () => {
        const s = Number(btn.dataset.speed) as SpeedMode;
        this.speed = s;
        this.speedBtns.forEach((b) => b.classList.toggle('active', b === btn));
        callbacks.onSpeedChange(s);
      });
    });
  }

  updateStats(
    stats: ManStats,
    action: string,
    clockLabel: string,
    alive: boolean,
  ): void {
    this.thirstFill.style.width = `${stats.thirst}%`;
    this.hungerFill.style.width = `${stats.hunger}%`;
    this.energyFill.style.width = `${stats.energy}%`;
    this.intelEl.textContent = String(stats.intelligence);
    this.clockEl.textContent = clockLabel;
    this.actionEl.textContent = alive ? action : 'DEAD';
    this.actionEl.classList.toggle('dead', !alive);
  }

  /** Log first sighting of a tile type. */
  logDiscovery(clockLabel: string, type: TileType): void {
    const li = document.createElement('li');
    li.textContent = `${clockLabel}: Discovered ${TILE_LABELS[type].toUpperCase()}`;
    this.prependLog(li);
  }

  logMessage(clockLabel: string, message: string): void {
    const li = document.createElement('li');
    li.className = 'msg';
    li.textContent = `${clockLabel}: ${message}`;
    this.prependLog(li);
  }

  private prependLog(li: HTMLElement): void {
    this.logEl.prepend(li);
    while (this.logEl.children.length > 200) {
      this.logEl.lastElementChild?.remove();
    }
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get currentSpeed(): SpeedMode {
    return this.speed;
  }
}
