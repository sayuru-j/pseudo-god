import { Application, Container, Graphics, Text } from 'pixi.js';
import { Brain, type FloatingText } from './brain';
import { createCameraController, setupCameraControls } from './camera';
import {
  formatGameClock,
  GAME_MINUTE_HOURS,
  gridToScreen,
  realMsToGameHours,
  screenToGrid,
  TILE_H,
  TILE_W,
  WALK_PER_GAME_MINUTE,
} from './iso';
import { Man } from './man';
import { Minimap } from './minimap';
import { ChunkedTileMap } from './tilesRender';
import { Ui } from './ui';
import {
  DEFAULT_SEED,
  isBerryTile,
  TILE_COLORS,
  TILE_LABELS,
  World,
  type TileType,
} from './world';
import './style.css';

/** Start just after dawn. */
const START_GAME_HOURS = 6;

interface ActiveFloat {
  text: Text;
  life: number;
}

interface Sim {
  world: World;
  man: Man;
  brain: Brain;
  seed: number;
  gameHours: number;
  diedLogged: boolean;
  seenTypes: Set<TileType>;
}

async function boot(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) throw new Error('#app missing');

  appRoot.innerHTML = '';
  const canvasHost = document.createElement('div');
  canvasHost.id = 'stage';
  appRoot.appendChild(canvasHost);

  let paused = false;
  let speed = readFastFlag() ? 10 : 1;

  const initialSeed = readSeedFromUrl() ?? DEFAULT_SEED;
  const sim: Sim = createSim(initialSeed);
  writeSeedToUrl(sim.seed);

  const pixi = new Application();
  await pixi.init({
    // Match sea so any gap beyond the fringe still reads as ocean.
    background: TILE_COLORS.sea,
    resizeTo: canvasHost,
    antialias: true,
  });
  canvasHost.appendChild(pixi.canvas);

  const worldLayer = new Container();
  const tileMap = new ChunkedTileMap();
  const entityLayer = new Container();
  const floatLayer = new Container();
  worldLayer.addChild(tileMap.root, entityLayer, floatLayer);
  pixi.stage.addChild(worldLayer);

  const manGfx = drawMan();
  entityLayer.addChild(manGfx);
  const floats: ActiveFloat[] = [];
  const minimap = new Minimap(appRoot);
  let ui!: Ui;
  const cam = createCameraController((following) => {
    ui.setFollowing(following);
  });
  const DEFAULT_ZOOM = 1.5;
  worldLayer.scale.set(
    Math.max(DEFAULT_ZOOM, cam.minZoomFor(pixi, sim.world.size)),
  );

  const uiCallbacks = {
    onPauseToggle: () => {
      paused = !paused;
    },
    onSpeedChange: (s: number) => {
      speed = Math.max(0, s);
    },
    onFollowToggle: () => {
      if (cam.isFollowing()) {
        cam.setFollow(false);
      } else {
        cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
      }
    },
    onLoadSeed: (seed: number) => {
      loadWorld(seed);
    },
    onNewWorld: (seedFromInput: number | null) => {
      const next = seedFromInput !== null ? seedFromInput : rollRandomSeed();
      loadWorld(next);
    },
  };

  ui = new Ui(appRoot, sim.seed, uiCallbacks);
  const clock = () => formatGameClock(sim.gameHours);

  /** Accumulates fractional game hours; drained in fixed 1-minute steps. */
  let hourAcc = 0;
  /** Safety cap so a single frame can't freeze the tab at extreme speeds. */
  const MAX_STEPS_PER_FRAME = 12_000;
  let minimapAcc = 0;

  const refreshTiles = (dirtyAroundMan: boolean): void => {
    if (dirtyAroundMan) {
      tileMap.markDirtyAround(sim.man.x, sim.man.y, 2);
    }
    tileMap.redrawDirty();
  };

  const loadWorld = (seed: number): void => {
    Object.assign(sim, createSim(seed >>> 0));
    hourAcc = 0;
    writeSeedToUrl(sim.seed);
    ui.setSeed(sim.seed);
    ui.clearLog();
    clearFloats(floats, floatLayer);
    tileMap.rebuild(sim.world);
    revealStart(sim, ui);
    tileMap.markAllDirty();
    tileMap.redrawDirty();
    updateManSprite(manGfx, sim.man);
    worldLayer.scale.set(
      Math.max(DEFAULT_ZOOM, cam.minZoomFor(pixi, sim.world.size)),
    );
    cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
    minimap.draw(sim.world, sim.man);
    pushHud(ui, sim, clock());
  };

  if (readFastFlag()) {
    ui.setSpeedExternal(10, uiCallbacks);
  }

  tileMap.rebuild(sim.world);
  revealStart(sim, ui);
  tileMap.markAllDirty();
  tileMap.redrawDirty();
  updateManSprite(manGfx, sim.man);
  cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
  tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
  minimap.draw(sim.world, sim.man);
  pushHud(ui, sim, clock());

  setupCameraControls(
    worldLayer,
    canvasHost,
    cam,
    () => sim.man,
    pixi,
    () => sim.world.size,
  );
  setupHoverLabels(worldLayer, canvasHost, () => sim, ui);

  pixi.ticker.add((ticker) => {
    const dt = ticker.deltaMS;
    tickFloats(floats, floatLayer, sim.man, dt / 1000);
    cam.tick(sim.man, pixi, worldLayer, sim.world.size);
    tileMap.tickShimmer(dt / 1000, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);

    minimapAcc += dt;
    if (minimapAcc >= 200) {
      minimapAcc = 0;
      minimap.draw(sim.world, sim.man);
    }

    if (!sim.man.alive) {
      if (!sim.diedLogged) {
        sim.diedLogged = true;
        ui.logMessage(clock(), deathMessage(sim));
      }
      updateManSprite(manGfx, sim.man);
      pushHud(ui, sim, clock());
      return;
    }

    if (paused || speed === 0) {
      updateManSprite(manGfx, sim.man);
      pushHud(ui, sim, clock());
      return;
    }

    hourAcc += realMsToGameHours(dt * speed);
    let tilesDirty = false;
    let steps = 0;

    while (
      hourAcc >= GAME_MINUTE_HOURS &&
      steps < MAX_STEPS_PER_FRAME &&
      sim.man.alive
    ) {
      hourAcc -= GAME_MINUTE_HOURS;
      steps += 1;
      if (runGameMinute(sim, ui, clock, floats, floatLayer)) {
        tilesDirty = true;
      }
    }

    if (tilesDirty) refreshTiles(true);
    updateManSprite(manGfx, sim.man);
    pushHud(ui, sim, clock());
  });
}

/**
 * One fixed in-game minute: needs, walk, decide.
 * Returns true if tiles should redraw.
 */
function runGameMinute(
  sim: Sim,
  ui: Ui,
  clock: () => string,
  floats: ActiveFloat[],
  floatLayer: Container,
): boolean {
  let tilesDirty = false;
  const beforeAction = sim.man.action;

  sim.gameHours += GAME_MINUTE_HOURS;
  if (sim.world.advanceTime(sim.gameHours)) tilesDirty = true;

  sim.man.tickCalendar(sim.gameHours);
  sim.brain.tickCraftDay(sim.man.calendarDay);

  const sleeping = sim.man.action === 'sleep';
  sim.man.advanceNeeds(GAME_MINUTE_HOURS, sleeping);
  sim.brain.noteIdleTime(sim.man, GAME_MINUTE_HOURS);

  if (!sim.man.alive) {
    flushBrainLogs(sim.brain, ui, clock());
    return tilesDirty;
  }

  if (sim.man.moving) {
    sim.man.advanceMove(WALK_PER_GAME_MINUTE * sim.man.walkSpeedFactor);
    if (sim.man.moving) {
      return tilesDirty;
    }
    if (revealAndLog(sim, ui, clock())) tilesDirty = true;
  }

  sim.brain.decide(sim.man, sim.world);
  flushBrainLogs(sim.brain, ui, clock());
  spawnFloats(sim.brain.takePendingFloats(), floats, floatLayer, sim.man);
  if (revealAndLog(sim, ui, clock())) tilesDirty = true;

  if (
    sim.man.action === 'eat' ||
    sim.man.action === 'gather' ||
    beforeAction === 'gather'
  ) {
    tilesDirty = true;
  }

  return tilesDirty;
}

function createSim(seed: number): Sim {
  const world = new World(seed);
  const man = new Man(world.findSpawn());
  const brain = new Brain(world.seed);
  const sim: Sim = {
    world,
    man,
    brain,
    seed: world.seed,
    gameHours: START_GAME_HOURS,
    diedLogged: false,
    seenTypes: new Set(),
  };
  world.advanceTime(sim.gameHours);
  return sim;
}

function pushHud(ui: Ui, sim: Sim, clockLabel: string): void {
  ui.updateStats(
    sim.man.stats,
    sim.man.alive ? sim.brain.lastDecision.detail : 'dead',
    clockLabel,
    sim.man.alive,
    sim.man.inventory,
    sim.man.foundRecipes.size,
  );
}

/** `?fast=1` → 10× speed for recipe testing. */
function readFastFlag(): boolean {
  const raw = new URLSearchParams(window.location.search).get('fast');
  return raw === '1' || raw === 'true';
}

/** URL seed for shareable worlds — `?seed=69`. */
function readSeedFromUrl(): number | null {
  const raw = new URLSearchParams(window.location.search).get('seed');
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n >>> 0;
}

function writeSeedToUrl(seed: number): void {
  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(seed >>> 0));
  history.replaceState(null, '', url.toString());
}

/** Random seed for New World when the input is empty (not used in worldgen). */
function rollRandomSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]!;
}

function revealStart(sim: Sim, ui: Ui): void {
  logNewTypes(
    sim.world.revealAround(sim.man.pos),
    sim.seenTypes,
    ui,
    formatGameClock(sim.gameHours),
    sim.man,
  );
}

function flushBrainLogs(brain: Brain, ui: Ui, clockLabel: string): void {
  for (const msg of brain.takePendingLogs()) {
    ui.logMessage(clockLabel, msg);
  }
}

/** Reveal fog; returns true if anything new was seen (tiles need redraw). */
function revealAndLog(sim: Sim, ui: Ui, clockLabel: string): boolean {
  const discovered = sim.world.revealAround(sim.man.pos);
  logNewTypes(discovered, sim.seenTypes, ui, clockLabel, sim.man);
  return discovered.length > 0;
}

function logNewTypes(
  discovered: { x: number; y: number; type: TileType }[],
  seenTypes: Set<TileType>,
  ui: Ui,
  clockLabel: string,
  man?: Man,
): void {
  for (const d of discovered) {
    if (seenTypes.has(d.type)) continue;
    seenTypes.add(d.type);
    man?.gainIntelligence();
    ui.logDiscovery(clockLabel, d.type);
  }
}

function spawnFloats(
  pending: FloatingText[],
  floats: ActiveFloat[],
  layer: Container,
  man: Man,
): void {
  const p = man.renderPos();
  const s = gridToScreen(p.x, p.y);
  for (const f of pending) {
    const text = new Text({
      text: f.text,
      style: {
        fontFamily: 'Cascadia Code, Consolas, monospace',
        fontSize: 11,
        fill: 0xffe6a8,
        stroke: { color: 0x1a1f24, width: 3 },
      },
    });
    text.anchor.set(0.5, 1);
    text.x = s.x;
    text.y = s.y - 36;
    layer.addChild(text);
    floats.push({ text, life: f.life });
  }
}

function tickFloats(
  floats: ActiveFloat[],
  layer: Container,
  man: Man,
  dtSec: number,
): void {
  const p = man.renderPos();
  const s = gridToScreen(p.x, p.y);
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i]!;
    f.life -= dtSec;
    f.text.y -= 18 * dtSec;
    f.text.alpha = Math.max(0, Math.min(1, f.life));
    // Drift slightly above current man position horizontally.
    f.text.x = s.x;
    if (f.life <= 0) {
      layer.removeChild(f.text);
      f.text.destroy();
      floats.splice(i, 1);
    }
  }
}

function clearFloats(floats: ActiveFloat[], layer: Container): void {
  for (const f of floats) {
    layer.removeChild(f.text);
    f.text.destroy();
  }
  floats.length = 0;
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
  if (!man.alive) gfx.tint = 0xffffff;
  else if (man.isSick) gfx.tint = 0x3dcc6a; // green while sick
  else if (man.action === 'drink') gfx.tint = 0x88ccff;
  else if (man.action === 'eat') gfx.tint = 0xb8e986;
  else if (man.action === 'craft') gfx.tint = 0xffd27a;
  else if (man.action === 'gather') gfx.tint = 0xd4c4a8;
  else gfx.tint = 0xffffff;
}

function setupHoverLabels(
  worldLayer: Container,
  host: HTMLElement,
  getSim: () => Sim,
  ui: Ui,
): void {
  const update = (e: PointerEvent): void => {
    const label = pickHoverLabel(
      worldLayer,
      host,
      getSim(),
      e.clientX,
      e.clientY,
    );
    ui.setHoverLabel(label, e.clientX, e.clientY);
  };

  host.addEventListener('pointermove', update);
  host.addEventListener('pointerleave', () => ui.setHoverLabel(null));
}

function pickHoverLabel(
  worldLayer: Container,
  host: HTMLElement,
  sim: Sim,
  clientX: number,
  clientY: number,
): string | null {
  const { world, man } = sim;
  const rect = host.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  const scale = worldLayer.scale.x;
  const worldX = (sx - worldLayer.x) / scale;
  const worldY = (sy - worldLayer.y) / scale;

  const manPos = man.renderPos();
  const manScreen = gridToScreen(manPos.x, manPos.y);
  const manDx = worldX - manScreen.x;
  const manDy = worldY - (manScreen.y - 12);
  if (manDx * manDx + manDy * manDy < 18 * 18) {
    return man.alive ? 'The man' : 'The man (dead)';
  }

  const tile = pickTileAt(world, worldX, worldY);
  if (!tile) {
    // Outside the finite map — endless sea.
    return 'Sea';
  }

  if (!world.inBounds(tile.x, tile.y)) return 'Sea';

  const type = world.get(tile.x, tile.y);
  // Water is always visible, so always label it.
  if (type === 'sea') return 'Sea';
  if (type === 'freshwater') return 'Freshwater';
  if (world.known[tile.y]![tile.x] === null) return 'Unknown';
  let label = titleCase(TILE_LABELS[type]);
  if (isBerryTile(type) && !world.hasBerries[tile.y]![tile.x]) {
    label += ' (empty)';
  }
  return label;
}

function deathMessage(sim: Sim): string {
  const m = sim.man;
  const needs = `thirst ${m.thirst.toFixed(0)}, hunger ${m.hunger.toFixed(0)}, energy ${m.energy.toFixed(0)}`;
  if (m.deathCause === 'hunger') return `Died of hunger (${needs})`;
  if (m.deathCause === 'energy') return `Died of exhaustion (${needs})`;
  if (m.knowsSeaIsSalty && !sim.world.knowsFreshwater()) {
    return `Died of thirst (only sea water found; ${needs})`;
  }
  return `Died of thirst (${needs})`;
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
