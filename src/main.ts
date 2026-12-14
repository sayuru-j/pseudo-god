import { Application, Container, Graphics } from 'pixi.js';
import { Brain } from './brain';
import {
  formatGameClock,
  gridToScreen,
  realMsToGameHours,
  screenToGrid,
  TILE_H,
  TILE_W,
  TILE_WALK_MS,
} from './iso';
import { Man } from './man';
import { Ui } from './ui';
import {
  isBerryTile,
  TILE_COLORS,
  TILE_LABELS,
  World,
  type TileType,
} from './world';
import './style.css';

const SEED = 42;
/** Start just after dawn. */
const START_GAME_HOURS = 6;

async function boot(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) throw new Error('#app missing');

  appRoot.innerHTML = '';
  const canvasHost = document.createElement('div');
  canvasHost.id = 'stage';
  appRoot.appendChild(canvasHost);

  const world = new World(SEED);
  const man = new Man(world.findSpawn());
  const brain = new Brain();

  let paused = false;
  let speed = 1;
  let gameHours = START_GAME_HOURS;
  let diedLogged = false;
  const seenTypes = new Set<TileType>();

  const ui = new Ui(appRoot, SEED, {
    onPauseToggle: () => {
      paused = !paused;
    },
    onSpeedChange: (s) => {
      speed = Math.max(0, s);
    },
  });

  const clock = () => formatGameClock(gameHours);
  world.advanceTime(gameHours);
  logNewTypes(world.revealAround(man.pos), seenTypes, ui, clock());

  const pixi = new Application();
  await pixi.init({
    background: 0x1a1f24,
    resizeTo: canvasHost,
    antialias: true,
  });
  canvasHost.appendChild(pixi.canvas);

  const worldLayer = new Container();
  const tileLayer = new Container();
  const entityLayer = new Container();
  worldLayer.addChild(tileLayer, entityLayer);
  pixi.stage.addChild(worldLayer);

  const mapCentre = gridToScreen(world.size / 2, world.size / 2);
  worldLayer.x = pixi.screen.width / 2 - mapCentre.x;
  worldLayer.y = pixi.screen.height / 2 - mapCentre.y * 0.55;
  worldLayer.scale.set(0.85);

  redrawTiles(tileLayer, world);
  const manGfx = drawMan();
  entityLayer.addChild(manGfx);
  updateManSprite(manGfx, man);

  setupCamera(worldLayer, canvasHost);
  setupHoverLabels(worldLayer, canvasHost, world, man, ui);

  pixi.ticker.add((ticker) => {
    const dt = ticker.deltaMS;
    updateManSprite(manGfx, man);

    if (!man.alive) {
      if (!diedLogged) {
        diedLogged = true;
        const cause =
          man.deathCause === 'hunger' ? 'Died of hunger' : 'Died of thirst';
        ui.logMessage(clock(), cause);
      }
      ui.updateStats(man.stats, 'dead', clock(), false);
      return;
    }

    if (paused || speed === 0) {
      ui.updateStats(man.stats, brain.lastDecision.detail, clock(), true);
      return;
    }

    const simMs = dt * speed;
    const hoursDelta = realMsToGameHours(simMs);
    gameHours += hoursDelta;

    if (world.advanceTime(gameHours)) {
      redrawTiles(tileLayer, world);
    }

    const sleeping = man.action === 'sleep';
    man.advanceNeeds(hoursDelta, sleeping);

    if (!man.alive) {
      ui.updateStats(man.stats, 'dead', clock(), false);
      return;
    }

    // Smooth tile-to-tile walk (no snap).
    if (man.moving) {
      man.advanceMove(simMs / TILE_WALK_MS);
      if (man.moving) {
        ui.updateStats(man.stats, brain.lastDecision.detail, clock(), true);
        return;
      }
      // Arrived on the new tile.
      revealAndLog(world, man, ui, clock(), tileLayer, seenTypes);
    }

    // Decide next action when standing still.
    brain.decide(man, world);
    flushBrainLogs(brain, ui, clock());
    revealAndLog(world, man, ui, clock(), tileLayer, seenTypes);
    if (man.action === 'eat') redrawTiles(tileLayer, world);
    ui.updateStats(man.stats, brain.lastDecision.detail, clock(), man.alive);
  });
}

function flushBrainLogs(brain: Brain, ui: Ui, clockLabel: string): void {
  for (const msg of brain.takePendingLogs()) {
    ui.logMessage(clockLabel, msg);
  }
}

function revealAndLog(
  world: World,
  man: Man,
  ui: Ui,
  clockLabel: string,
  tileLayer: Container,
  seenTypes: Set<TileType>,
): void {
  const discovered = world.revealAround(man.pos);
  logNewTypes(discovered, seenTypes, ui, clockLabel);
  if (discovered.length) redrawTiles(tileLayer, world);
}

function logNewTypes(
  discovered: { x: number; y: number; type: TileType }[],
  seenTypes: Set<TileType>,
  ui: Ui,
  clockLabel: string,
): void {
  for (const d of discovered) {
    if (seenTypes.has(d.type)) continue;
    seenTypes.add(d.type);
    ui.logDiscovery(clockLabel, d.type);
  }
}

function redrawTiles(layer: Container, world: World): void {
  layer.removeChildren().forEach((c) => c.destroy());

  const order: { x: number; y: number; type: TileType; known: boolean }[] = [];
  for (let y = 0; y < world.size; y++) {
    for (let x = 0; x < world.size; x++) {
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
    const { x: sx, y: sy } = gridToScreen(t.x, t.y);
    const g = new Graphics();

    if (!t.known) {
      g.poly(diamondPoints(sx, sy)).fill({ color: 0x2a3138, alpha: 1 });
      g.poly(diamondPoints(sx, sy)).stroke({ width: 1, color: 0x000000, alpha: 0.25 });
      layer.addChild(g);
      continue;
    }

    const color = TILE_COLORS[t.type];
    g.poly(diamondPoints(sx, sy)).fill({ color });
    g.poly(diamondPoints(sx, sy)).stroke({ width: 1, color: 0x000000, alpha: 0.18 });

    if (t.type === 'tree') {
      g.rect(sx - 2, sy - 4, 4, 10).fill({ color: 0x5c3a21 });
      g.circle(sx, sy - 12, 8).fill({ color: 0x1e4d2b });
    } else if (t.type === 'stone') {
      g.ellipse(sx, sy - 2, 10, 5).fill({ color: 0x6e6e6e });
    } else if (t.type === 'water') {
      g.poly(diamondPoints(sx, sy, TILE_W * 0.65, TILE_H * 0.65)).fill({
        color: 0x5eb0d4,
        alpha: 0.4,
      });
    } else if (isBerryTile(t.type)) {
      drawBush(g, sx, sy, t.type, world.hasBerries[t.y]![t.x]!);
    }

    layer.addChild(g);
  }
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

function drawMan(): Graphics {
  const g = new Graphics();
  g.roundRect(-6, -18, 12, 16, 3).fill({ color: 0xc45c26 });
  g.circle(0, -24, 6).fill({ color: 0xe8b89a });
  g.circle(-2, -25, 1.2).fill({ color: 0x222222 });
  g.circle(2, -25, 1.2).fill({ color: 0x222222 });
  return g;
}

function updateManSprite(gfx: Graphics, man: Man): void {
  const p = man.renderPos();
  const s = gridToScreen(p.x, p.y);
  gfx.x = s.x;
  gfx.y = s.y;
  gfx.zIndex = Math.floor(p.x + p.y);
  gfx.alpha = man.alive ? 1 : 0.4;
  gfx.rotation = man.action === 'sleep' ? 0.45 : 0;
  if (man.action === 'drink') gfx.tint = 0x88ccff;
  else if (man.action === 'eat') gfx.tint = 0xb8e986;
  else gfx.tint = 0xffffff;
}

function setupCamera(worldLayer: Container, host: HTMLElement): void {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    host.setPointerCapture(e.pointerId);
  });
  host.addEventListener('pointerup', () => {
    dragging = false;
  });
  host.addEventListener('pointercancel', () => {
    dragging = false;
  });
  host.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    worldLayer.x += e.clientX - lastX;
    worldLayer.y += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  host.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      const prev = worldLayer.scale.x;
      const next = Math.min(2.5, Math.max(0.35, prev * factor));
      const rect = host.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const wx = (mx - worldLayer.x) / prev;
      const wy = (my - worldLayer.y) / prev;
      worldLayer.scale.set(next);
      worldLayer.x = mx - wx * next;
      worldLayer.y = my - wy * next;
    },
    { passive: false },
  );
}

function setupHoverLabels(
  worldLayer: Container,
  host: HTMLElement,
  world: World,
  man: Man,
  ui: Ui,
): void {
  const update = (e: PointerEvent): void => {
    const label = pickHoverLabel(worldLayer, host, world, man, e.clientX, e.clientY);
    ui.setHoverLabel(label, e.clientX, e.clientY);
  };

  host.addEventListener('pointermove', update);
  host.addEventListener('pointerleave', () => ui.setHoverLabel(null));
}

function pickHoverLabel(
  worldLayer: Container,
  host: HTMLElement,
  world: World,
  man: Man,
  clientX: number,
  clientY: number,
): string | null {
  const rect = host.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const scale = worldLayer.scale.x;
  const worldX = (sx - worldLayer.x) / scale;
  const worldY = (sy - worldLayer.y) / scale;

  // Prefer the man when the cursor is near his sprite.
  const manPos = man.renderPos();
  const manScreen = gridToScreen(manPos.x, manPos.y);
  const manDx = worldX - manScreen.x;
  const manDy = worldY - (manScreen.y - 12);
  if (manDx * manDx + manDy * manDy < 18 * 18) {
    return man.alive ? 'The man' : 'The man (dead)';
  }

  const tile = pickTileAt(world, worldX, worldY);
  if (!tile) return null;

  if (world.known[tile.y]![tile.x] === null) return 'Unknown';
  const type = world.get(tile.x, tile.y);
  let label = titleCase(TILE_LABELS[type]);
  if (isBerryTile(type) && !world.hasBerries[tile.y]![tile.x]) {
    label += ' (empty)';
  }
  return label;
}

function pickTileAt(
  world: World,
  worldX: number,
  worldY: number,
): { x: number; y: number } | null {
  const g = screenToGrid(worldX, worldY);
  const candidates = [
    { x: Math.floor(g.x), y: Math.floor(g.y) },
    { x: Math.ceil(g.x), y: Math.floor(g.y) },
    { x: Math.floor(g.x), y: Math.ceil(g.y) },
    { x: Math.ceil(g.x), y: Math.ceil(g.y) },
    { x: Math.round(g.x), y: Math.round(g.y) },
  ];

  let best: { x: number; y: number } | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    if (!world.inBounds(c.x, c.y)) continue;
    const center = gridToScreen(c.x, c.y);
    const dx = Math.abs(worldX - center.x) / (TILE_W / 2);
    const dy = Math.abs(worldY - center.y) / (TILE_H / 2);
    const score = dx + dy;
    if (score <= 1.02 && score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function titleCase(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

boot().catch((err) => {
  console.error(err);
  document.body.textContent = String(err);
});
