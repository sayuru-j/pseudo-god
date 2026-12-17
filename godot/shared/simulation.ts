import { EditorDocument } from '../../src/editor/editorDocument';
import { createEditorSim } from '../../src/editor/createEditorSim';
import { replyToGod } from '../../src/godChat';
import { queueGodEmpty } from '../../src/godEmpty';
import { queueGodPing } from '../../src/godPing';
import { formatGameClock, type GridPos } from '../../src/iso';
import { RATES } from '../../src/man';
import { applyGameState, captureGameState, hashGameState, parseGameStateJson, type LogEntry } from '../../src/save';
import { applyGodStrike, createSimCore, revealStartCore, runSimUntil, START_GAME_HOURS, stepSimMinute, type SimCore, type SimStepEvent } from '../../src/simCore';
import { EpisodeOne } from '../../src/story/episodeOne';
import { DEFAULT_GENESIS, parseGenesis } from '../../src/story/genesis';
import { parseStoryMap, parseStoryTimeline, seedFromStoryName } from '../../src/story/loadStory';
import { StoryDirector } from '../../src/story/storyDirector';
import { createRng, isBerryTile, type World } from '../../src/world';

const TILE_CODES = ['sea', 'sand', 'grass', 'freshwater', 'stone', 'tree', 'stump', 'berry', 'poisonBerry', 'burningTree', 'burntStump', 'campfire'];
const MANUAL_SEED = 0xec01a7;
const runtime = globalThis as any;
runtime.console ??= { warn() {}, info() {}, log() {} };
runtime.structuredClone ??= (value: unknown) => JSON.parse(JSON.stringify(value));
let sim: SimCore;
let mode = '';
let director: StoryDirector | undefined;
let manual: ManualPlay | undefined;
let editor: EditorDocument | undefined;
let editorMap: Record<string, any> | undefined;
let editorTimeline: unknown[] = [];
let log: LogEntry[] = [];
let events: SimStepEvent[] = [];
let tilesDirty = false;
let dirtyAll = false;
let replayTest: { phase: 'split' | 'resumed' | 'straight'; run: SimCore; splitHash?: string };

function addEvents(batch: SimStepEvent[]) {
  events.push(...batch);
  for (const event of batch) {
    const text = event.message ?? event.text;
    if (!text) continue;
    log.unshift({
      kind: event.kind === 'discovery' || event.kind === 'ash' ? 'discovery' : event.kind === 'say' ? 'msg' : 'event',
      clock: formatGameClock((event.atHour ?? sim.gameHours) + 1e-7),
      text,
    });
  }
  if (log.length > 200) log.length = 200;
}

function start(payload: any) {
  const nextMode = String(payload.mode);
  let next: SimCore;
  let nextDirector: StoryDirector | undefined;
  let genesis;
  let save;
  if (nextMode === 'story') {
    const name = String(payload.id);
    const map = parseStoryMap(payload.map, name);
    next = createSimCore(seedFromStoryName(name), map, { startHours: map.startHours });
    nextDirector = new StoryDirector(parseStoryTimeline(payload.timeline, name, map), map.startHours);
    genesis = payload.genesis ? parseGenesis(payload.genesis) : DEFAULT_GENESIS;
    if (name === 'episode-1') next.episode = new EpisodeOne(next);
  } else if (payload.save) {
    save = parseGameStateJson(payload.save);
    next = applyGameState(save);
  } else {
    next = createSimCore(Number(payload.seed ?? (nextMode === 'manual' ? MANUAL_SEED : 69)));
  }
  sim = next;
  mode = nextMode;
  director = nextDirector;
  manual = nextMode === 'manual' ? new ManualPlay(sim, payload.manual) : undefined;
  log = save?.log ?? [];
  dirtyAll = true;
  if (save) sim.world.updateSight(sim.man.moving ? { x: sim.man.fromX, y: sim.man.fromY } : sim.man.pos);
  else if (sim.episode) sim.world.revealAround(sim.man.pos);
  else addEvents(revealStartCore(sim));
  const opening = director?.onStart(sim);
  if (opening) addEvents(opening.events);
  return { ...result(), genesis, log, speed: save?.speed ?? 1 };
}

function step(count: number, stopForDialogue: boolean) {
  let stepped = 0;
  let thought: { text: string; life: number } | undefined;
  while (stepped < count && sim.man.alive && !sim.episode?.ended) {
    const advance = stepSimMinute(sim);
    const story = director?.afterSimMinute(sim);
    tilesDirty ||= advance.tilesDirty || !!story?.tilesDirty;
    addEvents(advance.events);
    if (story) addEvents(story.events);
    for (const message of sim.brain.takePendingFloats()) {
      if (message.text.startsWith("...")) thought = message;
    }
    stepped++;
    if (stopForDialogue && events.some(event => event.kind === 'say')) break;
  }
  return { ...result(), stepped, thought };
}

function grid(world: World, geometry: boolean) {
  const tiles = world.tiles.map((row, y) => row.map((tile, x) => {
    const code = TILE_CODES.indexOf(tile);
    return String.fromCharCode(65 + code + (isBerryTile(tile) && !world.hasBerries[y]![x] ? 12 : 0));
  }).join(''));
  if (!geometry) return { tiles };
  return {
    tiles,
    size: world.size,
    heights: world.height,
    hMin: world.landHMin,
    hMax: world.landHMax,
    custom: world.isCustomMap,
    rocks: world.rocks,
    spawn: world.spawn,
  };
}

function result() {
  const { man, world, episode, gameHours } = sim;
  const point = manual?.position ?? (man.moving ? { x: man.x, y: man.y } : man.renderPos());
  return {
    state: {
      hours: gameHours, clock: formatGameClock(gameHours + 1e-7), seed: sim.seed,
      x: point.x, y: point.y, tileX: man.x, tileY: man.y,
      fromX: man.fromX, fromY: man.fromY, moving: man.moving,
      yaw: manual?.yaw, sprint: manual?.sprinting, sick: man.isSick,
      action: man.action, alive: man.alive, deathCause: man.deathCause,
      energy: man.energy, hunger: man.hunger, thirst: man.thirst,
      intelligence: man.intelligence, torch: man.torchExpiresAt > gameHours,
      warmth: episode?.warmth, health: episode?.health, ended: episode?.ended ?? false,
      quiet: episode?.quiet ?? false, rain: sim.weather.isStorming(gameHours),
      visible: world.getVisibleTiles(), inventory: manual?.inventory ?? man.inventory,
      pick: manual?.berry, drink: manual?.water, busy: manual?.hold ?? 0,
      detail: sim.brain.lastDecision.detail, distance: manual?.distance,
      recipes: [...man.foundRecipes],
    },
    events,
    grid: dirtyAll || tilesDirty ? grid(world, dirtyAll) : undefined,
  };
}

function editorResult() {
  const document = editor!;
  const map = { ...document.toJson(), startAt: editorMap?.startAt ?? 'Day 1 10:00' };
  sim = createEditorSim(document.toStoryMap());
  mode = 'editor';
  manual = undefined;
  dirtyAll = true;
  return { ...result(), map, timeline: editorTimeline, undo: document.canUndo(), redo: document.canRedo() };
}

function dispatch(action: string, payload: any) {
  events = [];
  tilesDirty = false;
  dirtyAll = false;
  switch (action) {
    case 'start': return start(payload);
    case 'step': return step(Math.max(0, Math.min(720, Math.floor(payload.count))), payload.dialogue !== false);
    case 'manual': manual!.tick(payload); return result();
    case 'interact': manual!.interact(payload.kind, payload.index); return result();
    case 'snapshot': dirtyAll = true; return { ...result(), log };
    case 'save': return {
      save: captureGameState(sim, payload.speed ?? 1, log),
      mode,
      manual: manual?.capture(),
    };
    case 'ping': return { ok: !!queueGodPing(sim.pendingGodPings, sim.world, sim.man, payload.x, payload.y, sim.gameHours) };
    case 'empty': return { ok: !!queueGodEmpty(sim.pendingGodEmpties, sim.man, sim.gameHours) };
    case 'strike': {
      const strike = applyGodStrike(sim, payload);
      tilesDirty = strike.tilesDirty;
      addEvents(strike.events);
      return result();
    }
    case 'chat': return { reply: replyToGod(payload.text, {
      ...sim.man.stats, alive: sim.man.alive, action: sim.man.action,
      isSick: sim.man.isSick, isConfused: sim.brain.isConfused,
      decisionDetail: sim.brain.lastDecision.detail, inventoryCount: sim.man.inventory.length,
    }) };
    case 'selftest.begin': {
      const first = createSimCore(69);
      revealStartCore(first);
      replayTest = { phase: 'split', run: first };
      return {};
    }
    case 'selftest.step': return stepReplayTest();
    case 'editor.open': {
      const document = payload.map ? EditorDocument.fromJson(payload.map) : EditorDocument.createBlank(payload.size);
      if (payload.map) parseStoryTimeline(payload.timeline ?? [], 'editor', parseStoryMap(payload.map, 'editor'));
      editor = document;
      editorMap = payload.map;
      editorTimeline = payload.timeline ?? [];
      return editorResult();
    }
    case 'editor.snapshot': return editorResult();
    case 'editor.paint': {
      const document = editor!;
      if (payload.begin) document.beginStroke();
      const changed = payload.tool === 'start' ? document.setStart(payload.x, payload.y)
        : payload.tool === 'fill' ? document.fillAt(payload.x, payload.y, payload.tile)
        : document.paintAt(payload.x, payload.y, payload.tool === 'eraser' ? 'sea' : payload.tile, payload.brush);
      return { changed };
    }
    case 'editor.discard': editor!.discardStroke(); return {};
    case 'editor.undo': editor!.undo(); return editorResult();
    case 'editor.redo': editor!.redo(); return editorResult();
    case 'editor.validate': {
      const map = { ...editor!.toJson(), startAt: payload.startAt };
      parseStoryTimeline(payload.timeline, 'editor', parseStoryMap(map, 'editor'));
      editorTimeline = payload.timeline;
      editorMap = map;
      return { map, timeline: editorTimeline };
    }
    default: throw new Error(`Unknown simulation action '${action}'`);
  }
}

// Match the browser's five-day save/load check. Bound each invocation so the
// Godot process can pump events and report progress between simulation batches.
function stepReplayTest() {
  const { phase, run } = replayTest;
  const target = START_GAME_HOURS + 24 * (phase === 'split' ? 3 : 5);
  runSimUntil(run, Math.min(target, run.gameHours + 2));
  const clock = formatGameClock(run.gameHours + 1e-7);
  if (run.man.alive && run.gameHours + 1e-9 < target) return { phase, clock };
  const state = captureGameState(run, 1, []);
  if (phase === 'split') {
    replayTest = { phase: 'resumed', run: applyGameState(state) };
  } else if (phase === 'resumed') {
    const straight = createSimCore(69);
    revealStartCore(straight);
    replayTest = { phase: 'straight', run: straight, splitHash: hashGameState(state) };
  } else {
    const hash = hashGameState(state);
    const pass = replayTest.splitHash === hash;
    const message = pass ? `SELFTEST PASS seed=69 hash=${hash}`
      : `SELFTEST FAIL seed=69 split=${replayTest.splitHash} straight=${hash}`;
    return { done: true, pass, message };
  }
  return { phase: replayTest.phase, clock };
}

// Manual Play shares the procedural island and collision grid with the AI modes.
// Its continuous movement, survival rates, bush stock and action holds are from Empty Play.
class ManualPlay {
  position: GridPos;
  yaw = Math.PI / 4;
  sprinting = false;
  hold = 0;
  distance = 0;
  berry: GridPos | null = null;
  water: GridPos | null = null;
  inventory: { id: string; count: number }[] = [];
  private stock = new Map<string, number>();
  private target: GridPos | null = null;
  private pendingItem = '';
  private minute = -1;
  private sightKey = '';

  constructor(private session: SimCore, saved?: any) {
    const { man, world } = session;
    this.position = saved?.position ?? man.pos;
    if (!saved) man.energy = 100;
    this.inventory = saved?.inventory ?? [];
    this.yaw = saved?.yaw ?? this.yaw;
    this.hold = saved?.hold ?? 0;
    this.distance = saved?.distance ?? 0;
    this.target = saved?.target ?? null;
    this.pendingItem = saved?.pendingItem ?? '';
    const rng = createRng(world.seed ^ 0xb01d);
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        if (isBerryTile(world.get(x, y))) this.stock.set(`${x},${y}`, 5 * (1 + Math.floor(rng() * 5)));
      }
    }
    if (saved?.stock) this.stock = new Map(saved.stock);
    this.updateSight();
    this.findResources();
  }

  capture() {
    return {
      position: this.position, yaw: this.yaw, inventory: this.inventory, stock: [...this.stock],
      hold: this.hold, distance: this.distance, target: this.target, pendingItem: this.pendingItem,
    };
  }

  tick(input: any) {
    const dt = Math.max(0, Math.min(30, Number(input.dt) || 0));
    const { man, world, weather } = this.session;
    if (!man.alive) return;
    const { x, y } = this.position;
    const dx = Number(input.x) || 0;
    const dy = Number(input.y) || 0;
    const length = Math.hypot(dx, dy);
    const moving = this.hold <= 0 && length > 1e-4;
    this.sprinting = moving && input.sprint && !man.isSick;
    if (moving) {
      const speed = this.sprinting ? 0.7 * 1.85 * 1.5 : 0.7 * (man.isSick ? RATES.sickWalkFactor : 1);
      const edge = (value: number) => Math.max(0.55, Math.min(world.size - 1.55, value));
      const nx = edge(x + dx / length * speed * dt);
      const ny = edge(y + dy / length * speed * dt);
      const ix = Math.round(x), iy = Math.round(y), tx = Math.round(nx), ty = Math.round(ny);
      if (world.isWalkable(tx, ty)) this.position = { x: nx, y: ny };
      else if (world.isWalkable(tx, iy)) this.position.x = nx;
      else if (world.isWalkable(ix, ty)) this.position.y = ny;
      this.yaw = Math.atan2(dx, dy);
      this.distance += Math.hypot(this.position.x - x, this.position.y - y);
    }
    this.session.gameHours += dt / 60;
    const hours = this.session.gameHours;
    const sleeping = man.action === 'sleep';
    const thirstRate = this.sprinting ? 4 : moving ? 2 : 1;
    const hungerRate = this.sprinting ? 3 : moving ? 1.5 : 1;
    const energyRate = sleeping ? 1 / 8 : -(this.sprinting ? 8 : moving ? 3 : 1) / 16;
    man.thirst = Math.min(100, man.thirst + 100 * dt / 1440 * thirstRate);
    man.hunger = Math.min(100, man.hunger + 100 * dt / 2880 * hungerRate);
    man.energy = Math.max(0, Math.min(100, man.energy + 100 * dt / 60 * energyRate - (man.isSick && !sleeping ? 20 * dt / 60 : 0)));
    man.sickRemainingHours = Math.max(0, man.sickRemainingHours - dt / 60);
    if (this.hold > 0) {
      this.hold = Math.max(0, this.hold - dt);
      if (this.hold === 0) this.finishAction();
    } else man.action = moving ? 'walk' : 'idle';
    man.x = man.fromX = Math.round(this.position.x);
    man.y = man.fromY = Math.round(this.position.y);
    man.moveT = moving ? 0.5 : 1;
    const minute = Math.floor(hours * 60);
    if (minute !== this.minute) {
      this.minute = minute;
      tilesDirty = world.advanceTime(hours, weather.isStorming(hours)) || tilesDirty;
      for (const strike of weather.tick(hours, world)) {
        const outcome = applyGodStrike(this.session, strike.pos);
        tilesDirty ||= outcome.tilesDirty;
        addEvents(outcome.events);
      }
    }
    if (man.thirst >= 100 || man.hunger >= 100 || man.energy <= 0 || !man.alive) {
      man.deathCause ??= man.thirst >= 100 ? 'thirst' : man.hunger >= 100 ? 'hunger' : 'energy';
      man.alive = false;
      man.action = 'dead';
      this.hold = 0;
    }
    this.updateSight();
    this.findResources();
  }

  private updateSight() {
    const { man, world, gameHours } = this.session;
    const hour = gameHours % 24;
    const radius = hour >= 6 && hour <= 18 ? 6 : 2.5;
    const key = `${man.x},${man.y},${radius}`;
    if (key === this.sightKey) return;
    this.sightKey = key;
    world.updateSight(man.pos, radius);
    for (const { x, y } of world.getVisibleTiles()) {
      const tile = world.get(x, y);
      if (this.session.seenTypes.has(tile)) continue;
      this.session.seenTypes.add(tile);
      if (tile === 'grass') continue;
      const label = tile.replace(/([A-Z])/g, ' $1').toUpperCase();
      addEvents([{ kind: 'discovery', type: tile, x, y, label, message: `Discovered ${label}` }]);
    }
  }

  private findResources() {
    this.berry = this.water = null;
    const world = this.session.world;
    let berryDistance = 1.35001, waterDistance = 1.35001;
    const { x, y } = this.position;
    for (let cy = Math.floor(y - 1.35); cy <= Math.ceil(y + 1.35); cy++) {
      for (let cx = Math.floor(x - 1.35); cx <= Math.ceil(x + 1.35); cx++) {
        if (!world.isVisible(cx, cy)) continue;
        const distance = Math.hypot(cx - x, cy - y);
        const tile = world.get(cx, cy);
        if (distance < berryDistance && isBerryTile(tile) && world.hasBerries[cy]![cx]) {
          berryDistance = distance;
          this.berry = { x: cx, y: cy };
        }
        if (distance < waterDistance && tile === 'freshwater') {
          waterDistance = distance;
          this.water = { x: cx, y: cy };
        }
      }
    }
  }

  interact(kind: string, index: number) {
    const { man, world } = this.session;
    if (!man.alive) return;
    if (kind === 'sleep' && man.action === 'sleep') { this.finishAction(); return; }
    if (this.hold > 0) return;
    const item = this.inventory[index];
    if (kind === 'drop' && item) { this.inventory.splice(index, 1); return; }
    if (kind === 'eat' && item) {
      this.pendingItem = item.id;
      if (--item.count === 0) this.inventory.splice(index, 1);
      man.action = 'eat';
      this.hold = 2;
    } else if (kind === 'sleep') {
      man.action = 'sleep';
      this.hold = 480;
    } else if (kind === 'drink' && this.water) {
      this.target = this.water;
      man.action = 'drink';
      this.hold = 2;
    } else if (kind === 'pick' && this.berry) {
      const id = world.get(this.berry.x, this.berry.y) === 'poisonBerry' ? 'red-berry' : 'berry';
      if (this.inventory.length >= 5 && !this.inventory.some(entry => entry.id === id)) return;
      this.target = this.berry;
      man.action = 'gather';
      this.hold = 2;
    }
    if (this.target) this.yaw = Math.atan2(this.target.x - this.position.x, this.target.y - this.position.y);
    if (this.hold) this.sprinting = false;
  }

  private finishAction() {
    const { man, world } = this.session;
    if (man.action === 'drink') man.thirst = 0;
    if (man.action === 'eat') {
      if (this.pendingItem === 'red-berry') {
        man.eatPoisonBerry();
        addEvents([{ kind: 'log', message: 'That berry was bad.' }]);
      } else man.eatBerry();
    }
    if (man.action === 'gather' && this.target) {
      const { x, y } = this.target;
      const key = `${x},${y}`;
      const left = (this.stock.get(key) || 5) - 5;
      const id = world.get(x, y) === 'poisonBerry' ? 'red-berry' : 'berry';
      const stack = this.inventory.find(entry => entry.id === id);
      if (stack) stack.count += 5;
      else this.inventory.push({ id, count: 5 });
      if (left > 0) this.stock.set(key, left);
      else { this.stock.delete(key); tilesDirty = world.pickBerries(x, y) || tilesDirty; }
    }
    this.hold = 0;
    this.pendingItem = '';
    this.target = null;
    man.action = 'idle';
  }
}

runtime.dispatchSimulation = (action: string, json: string) => JSON.stringify(dispatch(action, JSON.parse(json)));
