import * as THREE from 'three/webgpu';
import { color, mix, positionGeometry, positionLocal, texture, uv, vec3 } from 'three/tsl';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { REAL_SECONDS_PER_GAME_HOUR, TILE_METERS } from '../iso';
import { INVENTORY_SIZE, Man, RATES, type ManStats } from '../man';
import { ITEM_LABELS, type ItemId } from '../recipes';
import { createFindingIcon } from '../ui/findingIcons';
import { START_GAME_HOURS } from '../simCore';
import { setStatMeter, statMeterMarkup } from '../statMeter';
import type { TileType } from '../world';
import {
  isBerryTile,
  isWaterTile,
  ROCK_VARIANT_COUNT,
  SIGHT_RADIUS,
  World,
} from '../world';
import { createRng } from '../worldgen';
import { ManController } from './manController';
import { RUN_TILES_PER_SEC, WALK_TILES_PER_SEC } from './manDisplayLoco';

/** Fixed seed for Play's island. */
const PLAY_ISLAND_SEED = 0xec01a7;
/** Empty Play logical sight radius at full day (tiles). */
const EMPTY_PLAY_SIGHT_DAY = SIGHT_RADIUS;
/** Empty Play logical sight radius at full night (tiles). */
const EMPTY_PLAY_SIGHT_NIGHT = 2.5;
/** How close (tiles) the man must be to show Pick. */
const EMPTY_PLAY_PICK_RANGE = 1.35;
/** Real-time pick hold in empty Play (clip is paced to fit). */
const EMPTY_PLAY_PICK_DURATION_S = 2;
/** Real-time eat hold in empty Play (clip is paced to fit). */
const EMPTY_PLAY_EAT_DURATION_S = 2;
/** Real-time drink hold in empty Play (clip is paced to fit). */
const EMPTY_PLAY_DRINK_DURATION_S = 2;
/**
 * Default sleep length in empty Play (real seconds).
 * Game clock is 1 min real = 1 hour; 8h sleep → 8 real minutes.
 */
const EMPTY_PLAY_SLEEP_DURATION_S = 8 * 60;
/** Real seconds advanced by the clock Skip control. */
const EMPTY_PLAY_SKIP_S = 30;
/** Empty Play energy meter (0..{@link EMPTY_PLAY_ENERGY_MAX}). */
const EMPTY_PLAY_ENERGY_MAX = 100;
/**
 * Adventure-aligned energy (1 real min = 1 game hour):
 * awake drain 100 / 16h, sleep refill 100 / 8h.
 */
const EMPTY_PLAY_ENERGY_AWAKE_PER_S =
  EMPTY_PLAY_ENERGY_MAX / 16 / REAL_SECONDS_PER_GAME_HOUR;
const EMPTY_PLAY_ENERGY_SLEEP_PER_S =
  EMPTY_PLAY_ENERGY_MAX / 8 / REAL_SECONDS_PER_GAME_HOUR;
/** Metabolic multipliers on awake drain. */
const EMPTY_PLAY_ENERGY_WALK_MULT = 3;
const EMPTY_PLAY_ENERGY_RUN_MULT = 8;
/**
 * Thirst is a deficit meter (0 = quenched, 100 = desperate).
 * Adventure-aligned: 0→100 over 24 game hours at idle (a full day without water).
 */
const EMPTY_PLAY_THIRST_MAX = 100;
const EMPTY_PLAY_THIRST_PER_S =
  EMPTY_PLAY_THIRST_MAX / 24 / REAL_SECONDS_PER_GAME_HOUR;
/** Milder sweat than energy — active day gets thirsty, not empty in minutes. */
const EMPTY_PLAY_THIRST_WALK_MULT = 2;
const EMPTY_PLAY_THIRST_RUN_MULT = 4;
/**
 * Hunger is a deficit meter (0 = full, 100 = starving).
 * Adventure-aligned: 0→100 over 48 game hours at idle (~2 days without food).
 */
const EMPTY_PLAY_HUNGER_MAX = 100;
const EMPTY_PLAY_HUNGER_PER_S =
  EMPTY_PLAY_HUNGER_MAX / 48 / REAL_SECONDS_PER_GAME_HOUR;
/** Activity burns a little appetite (milder than thirst sweat). */
const EMPTY_PLAY_HUNGER_WALK_MULT = 1.5;
const EMPTY_PLAY_HUNGER_RUN_MULT = 3;
/** Blue berry Eat relief (Adventure berryHungerRelief). */
const EMPTY_PLAY_BERRY_HUNGER_RELIEF = 30;
/** Red berry Eat hits (Adventure poisonEnergyDrain / poisonThirstHit). */
const EMPTY_PLAY_POISON_ENERGY_DRAIN = 35;
const EMPTY_PLAY_POISON_THIRST_HIT = 25;
/** Poison sickness length (Adventure sickDurationHours → real seconds). */
const EMPTY_PLAY_SICK_DURATION_S = RATES.sickDurationHours * REAL_SECONDS_PER_GAME_HOUR;
/** How long the sick icon stays above the man before docking to stats. */
const EMPTY_PLAY_SICK_ICON_OVERHEAD_S = 5;
/** Extra awake energy drain while sick: 20% of max per game hour. */
const EMPTY_PLAY_SICK_ENERGY_DRAIN_PER_S =
  (EMPTY_PLAY_ENERGY_MAX * 0.2) / REAL_SECONDS_PER_GAME_HOUR;
/** Walk speed factor while sick (Adventure sickWalkFactor). */
const EMPTY_PLAY_SICK_WALK_FACTOR = 0.45;
/** Pale yellowish multiply tint while sick. */
const EMPTY_PLAY_SICK_SKIN = 0xc5d4a0;
/** Random dialogue toasts when a red berry is eaten. */
const EMPTY_PLAY_POISON_TOASTS = [
  'That berry was bad',
  'My stomach turns',
  'Bitter… wrong',
  "I shouldn't have eaten that",
  'Ugh — poison',
] as const;
/** How close (tiles) to freshwater to show Drink. */
const EMPTY_PLAY_DRINK_RANGE = 1.35;
/** Empty Play pack size (Adventure uses INVENTORY_SIZE = 6). */
const EMPTY_PLAY_INVENTORY_SIZE = 5;
/** Berries taken per Pick (also the inventory stack unit). */
const EMPTY_PLAY_PICK_YIELD = 5;
/** Bush stock is always a multiple of {@link EMPTY_PLAY_PICK_YIELD}. */
const EMPTY_PLAY_BUSH_STOCK = [5, 10, 15, 20, 25] as const;

type EmptyPlayInvEntry = {
  id: 'berry' | 'red-berry';
  label: string;
  /** Berry count (multiples of {@link EMPTY_PLAY_PICK_YIELD}). */
  count: number;
};

type EmptyPlayDiscoveryHandlers = {
  onReset: () => void;
  onDiscovery: (type: TileType, gameHours: number) => void;
};

type StoryPlayControls = {
  getSpeed: () => number;
  setSpeed: (speed: number) => void;
  isPaused: () => boolean;
  setPaused: (paused: boolean) => void;
  onExit: () => void;
  onRestart: () => void;
};

/** Idle seconds before the empty-Play distance bout resets. */
const EMPTY_PLAY_DIST_RESET_S = 2;
/** Max completed bouts kept in the empty-Play distance log. */
const EMPTY_PLAY_DIST_LOG_MAX = 24;

/** `?debugCollision=1` — red ground squares on blocked (tree/rock) tiles. */
function debugCollisionEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugCollision') === '1';
  } catch {
    return false;
  }
}

/** `?debugSight=1` — yellow = currently visible, grey = explored but not visible. */
function debugSightEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugSight') === '1';
  } catch {
    return false;
  }
}

/** `?debugLoco=1` — once per second: ground speed, clip, native speed, timeScale, foot slip. */
function debugLocoEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugLoco') === '1';
  } catch {
    return false;
  }
}

/** `?debugPing=1` — cyan markers on god-pinged spring tiles. */
function debugPingEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugPing') === '1';
  } catch {
    return false;
  }
}
import { gameAudio, type ManVoiceKind } from '../audio';
import { loadPlaySettings, savePlaySettings } from '../playSettings';
import {
  cancelDialogueSpeech,
  speakDialogue,
  unlockDialogueSpeech,
} from '../speech';
import { Camera3D } from './camera3d';
import { Environment, type EnvQuality, type EnvSyncExtras } from './env';
import { MeshDefaultMaterial } from './env/meshDefaultMaterial';
import { ManOutline } from './manOutline';
import { Palette, PaletteHex } from './palette';
import type { FittedWorldMesh } from './env/worldAssets';

const MAX_MAN_SPEED = 8;
const SCARE_HOLD_SEC = 3.8;
const SCARE_LIGHTNING_RADIUS = 14;
const SCARE_FIRE_RADIUS = 7;
/** Idle ↔ walk / walk ↔ idle cross-fade (seconds). */
const LOCO_FADE = 0.2;
/** Procedural rock geo bake count — must match `ROCK_VARIANT_COUNT` in world.ts. */
const ROCK_GEO_SEED = 0x70c5;

/**
 * Props still drawn as simple instanced meshes. Trees, bushes and burning
 * trees are owned by `Environment`.
 */
const PROP_KINDS = ['stone', 'stump', 'burntStump', 'campfire'] as const;

type PropKind = (typeof PROP_KINDS)[number];
type ManAnimKey =
  | 'idle'
  | 'look'
  | 'walk'
  | 'sickWalk'
  | 'run'
  | 'drink'
  | 'eat'
  | 'sleep'
  | 'wakeLook'
  | 'wakeStand'
  | 'feelCold'
  | 'alertLook'
  | 'pick'
  | 'die';

/** Story / dialogue-authored clip names → mixer keys. */
const STORY_ANIM_KEYS: ReadonlySet<string> = new Set([
  'idle',
  'look',
  'sleep',
  'wakeLook',
  'wakeStand',
  'feelCold',
  'alertLook',
  'walk',
  'sickWalk',
  'run',
  'drink',
  'eat',
  'pick',
  'die',
]);

const MAN_LEGACY_URL = '/models/man.glb';

/** Pack under `public/models/man/` — mesh from idle, clips from each file. */
const MAN_PACK: { key: ManAnimKey; url: string; prefer: RegExp }[] = [
  { key: 'idle', url: '/models/man/man_idle.glb', prefer: /idle/i },
  { key: 'walk', url: '/models/man/man_walking.glb', prefer: /walk/i },
  {
    key: 'sickWalk',
    url: '/models/man/man_sick_walk.glb',
    prefer: /sick|shaky|elderly|walk/i,
  },
  { key: 'run', url: '/models/man/man_running.glb', prefer: /run/i },
  { key: 'drink', url: '/models/man/man_drinking.glb', prefer: /drink/i },
  { key: 'eat', url: '/models/man/man_eating.glb', prefer: /eat|drink/i },
  { key: 'sleep', url: '/models/man/man_sleeping.glb', prefer: /sleep/i },
  {
    key: 'wakeLook',
    url: '/models/man/man_wake_up_and_look.glb',
    prefer: /wake|look|get.?up/i,
  },
  {
    key: 'wakeStand',
    url: '/models/man/man_wake_up_and_stand.glb',
    prefer: /wake|stand|get.?up/i,
  },
  {
    key: 'feelCold',
    url: '/models/man/man_feeling_cold.glb',
    prefer: /cold|shiver|idle/i,
  },
  {
    key: 'alertLook',
    url: '/models/man/man_alert_look.glb',
    prefer: /alert|look|search|scan/i,
  },
  { key: 'pick', url: '/models/man/man_picking.glb', prefer: /collect|pick|gather/i },
  { key: 'die', url: '/models/man/man_dying.glb', prefer: /dead|die|dying/i },
];

const LOCO_KEYS: ReadonlySet<ManAnimKey> = new Set(['walk', 'sickWalk', 'run']);

const MOVEMENT_VOICE_TIMING = {
  walk: { first: 0.45, repeat: 4.5 },
  run: { first: 0.18, repeat: 2.65 },
};
type MovementVoice = keyof typeof MOVEMENT_VOICE_TIMING;
/** Temp: silence walk / run effort VO. Flip to true to restore. */
const ENABLE_MAN_MOVEMENT_VOICE = false;

/** Map stationary clips to their action sounds. */
function manVoiceForAnim(key: ManAnimKey): ManVoiceKind | null {
  switch (key) {
    case 'idle':
      return 'idle';
    case 'drink':
      return 'drink';
    case 'eat':
      return 'eat';
    case 'pick':
      return 'pick';
    case 'sleep':
      return 'sleep';
    case 'die':
      return 'die';
    default:
      return null;
  }
}

/**
 * Native stance-foot ground speed (world units / second) at mixer timeScale 1.
 *
 * Measured from the GLB at the fitted playback scale — `fitManHeight(model, 1.65)`
 * then `manGroup.scale` 1.3, hips XZ pinned the same way as playback (1 tile = 1 unit).
 * Over one cycle the toe within 3.5 cm of its lowest point travels backward along
 * local Z; native speed is that travel divided by the stance duration (the body
 * speed that keeps the contact toe planted).
 *   walk clip "Walking" (1.033 s) → 1.77 u/s. A constant 1.80 u/s plants best
 *     (left-toe net slip 1.7 cm; right toe ~3 cm where the cycle wrap splits it).
 *   run clip "Running" (0.633 s) → 5.79 u/s. A constant 5.90 u/s plants best
 *     (net slip under 1 cm per stance).
 * Playback uses the measured mean (1.77 / 5.79). groundSpeed is already real
 * distance per real second, so it must not be divided by simSpeed again.
 */
const WALK_CLIP_NATIVE_SPEED = 1.77;
const RUN_CLIP_NATIVE_SPEED = 5.79;
/** Extra walk-clip playback rate at any ground speed (1 = plant-matched, 2 = twice as fast). */
const WALK_ANIM_PLAYBACK = 2;
/** Extra run-clip playback rate (1 = plant-matched). */
const RUN_ANIM_PLAYBACK = 3;
/** 50× walk needs ~20 (0.7×50/1.77). Headroom covers cadence jitter. */
const LOCO_TIMESCALE_MIN = 0.25;
const LOCO_TIMESCALE_MAX = 28;
/** Seconds. Light EMA so a noisy groundSpeed sample does not flicker the gait. */
const LOCO_TIMESCALE_TAU = 0.12;
/** Toe this close to the terrain (world units) counts as a stance plant. */
const STANCE_TOE_LIFT = 0.07;

const PROP_COLOR_HEX: Record<PropKind, string> = {
  stone: Palette.rock,
  stump: Palette.trunk,
  burntStump: Palette.burntTrunk,
  campfire: Palette.fire,
};

/** Max rock footprint width (metres). */
const ROCK_MAX_WIDTH = 1.6;
/** Sink props into the ground (metres). */
const PROP_SINK_MIN = 0.03;
const PROP_SINK_MAX = 0.05;
/** Flat stepping-stone discs sit shallower so they read as path pavers. */
const FLAT_ROCK_SINK_MIN = 0.01;
const FLAT_ROCK_SINK_MAX = 0.02;
/** Max terrain-align tilt (radians ≈ 15°). */
const PROP_MAX_TILT = (15 * Math.PI) / 180;

const PROP_HEIGHT: Record<PropKind, number> = {
  stone: 0.48,
  stump: 0.32,
  burntStump: 0.32,
  campfire: 0.5,
};

/**
 * Low-poly rock with a broad, flat base. Fitted variants retain the dimensions
 * of the source assets so their visible footprint still matches placement.
 */
function createRockGeometry(
  variant: number,
  size?: THREE.Vector3,
  flat = variant % 3 === 0,
): THREE.BufferGeometry {
  const rng = createRng((ROCK_GEO_SEED ^ Math.imul(variant + 1, 0x9e3779b1)) >>> 0);
  const radius = flat ? 0.42 + rng() * 0.18 : 0.28 + rng() * 0.14;
  const dimensions = size ?? new THREE.Vector3(radius * 2, radius * (flat ? 0.45 : 1.25), radius * 1.65);
  const hull: THREE.Vector3[] = [];
  const sides = flat ? 7 : 6;
  for (let i = 0; i < sides; i++) {
    const angle = (i + rng() * 0.3) * Math.PI * 2 / sides;
    const rim = 0.84 + rng() * 0.23;
    const x = Math.cos(angle) * rim;
    const z = Math.sin(angle) * rim;
    hull.push(
      new THREE.Vector3(x * 0.83, 0, z * 0.83),
      new THREE.Vector3(x, 0.34 + rng() * 0.24, z),
      new THREE.Vector3(x * 0.59 + 0.08, 0.8 + rng() * 0.2, z * 0.59 - 0.05),
    );
  }
  const geo = new ConvexGeometry(hull);
  geo.computeBoundingBox();
  const bounds = geo.boundingBox!;
  const centre = bounds.getCenter(new THREE.Vector3());
  const extent = bounds.getSize(new THREE.Vector3());
  geo.translate(-centre.x, -bounds.min.y, -centre.z);
  geo.scale(dimensions.x / extent.x, dimensions.y / extent.y, dimensions.z / extent.z);
  geo.computeBoundingBox();
  if (flat) geo.name = 'rock-flat';
  return geo;
}

export interface RenderStats {
  fps: number;
  calls: number;
  triangles: number;
  zoom: number;
}

/** Man stand-in colours from the scene palette. */
const MAN_SHIRT = PaletteHex.manShirt;
const MAN_SKIN = PaletteHex.manSkin;
const MAN_HAIR = PaletteHex.manHair;

interface LowPolyLimbs {
  person: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
}

/**
 * Perspective view of the live world (WebGPU, WebGL2 fallback).
 * Reads tiles, heights, and the man. Does not change sim rules.
 */
export class Renderer3D {
  /** baseRatio max (1 = closest). Kept for API compat with __R3D.maxZoom. */
  readonly maxZoom = 1;

  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene = new THREE.Scene();
  private readonly cam: Camera3D;
  private readonly env: Environment;
  private readonly amb: THREE.AmbientLight;
  private readonly dummy = new THREE.Object3D();
  private readonly manFocus = new THREE.Vector3();
  private ready = false;

  private readonly propRoot = new THREE.Group();
  private readonly manGroup = new THREE.Group();
  private readonly storyTorch = new THREE.Group();
  private readonly manOutline: ManOutline;
  /** Story map editor start-tile marker (hidden outside the editor). */
  private readonly editorStartRoot = new THREE.Group();
  private editorStartMesh: THREE.Mesh | null = null;
  /** Numbered ping markers for the Story map editor timeline. */
  private readonly editorPingRoot = new THREE.Group();
  private readonly editorPingMeshes: THREE.Mesh[] = [];
  /** Menu Play: direct control on a procedural island. */
  private emptyPlay = false;
  private storyPlay: StoryPlayControls | null = null;
  private storyInventoryKey: string | null = null;
  private storySick = false;
  private storySickOverheadUntil = 0;
  /** World to restore when leaving empty Play. */
  private emptyPlayPrevWorld: World | null = null;
  /** Playable man for empty Play (not the Adventure sim man). */
  private emptyPlayMan: Man | null = null;
  /** Continuous position in tile-centred coordinates. */
  private emptyPlayTileX = 0;
  private emptyPlayTileY = 0;
  private emptyPlayYaw = Math.PI / 4;
  /** WASD stick in camera space: x = strafe (−A / +D), z = forward (+W / −S). */
  private emptyPlayInputX = 0;
  private emptyPlayInputZ = 0;
  private emptyPlaySprint = false;
  /** Right-click move target in continuous tile coords (null = none). */
  private emptyPlayMoveTarget: { x: number; y: number; sprint: boolean } | null =
    null;
  private readonly emptyPlayFwd = new THREE.Vector3();
  private readonly emptyPlayRight = new THREE.Vector3();
  private readonly emptyPlayUp = new THREE.Vector3(0, 1, 0);
  private readonly emptyPlayDir = new THREE.Vector3();
  /** Distance / duration bout for the top-right debug overlay. */
  /** Absolute game hours for empty Play (drives clock + day cycle). */
  private emptyPlayGameHours = START_GAME_HOURS;
  /** When true (Esc exit panel), freeze Empty Play clock / needs / movement. */
  private emptyPlayTimePaused = false;
  private readonly emptyPlaySeenTypes = new Set<TileType>();
  private emptyPlayDiscoveryHandlers: EmptyPlayDiscoveryHandlers | null = null;
  private emptyPlayClockEl: HTMLDivElement | null = null;
  private emptyPlayClockFaceEl: HTMLDivElement | null = null;
  private emptyPlayClockSkipEl: HTMLButtonElement | null = null;
  private emptyPlayClockDayEl: HTMLSpanElement | null = null;
  private emptyPlayClockTimeEl: HTMLSpanElement | null = null;
  /** View-panel freeze state to restore when leaving empty Play. */
  private emptyPlayDayRestore: {
    frozen: boolean;
    manualProgress: number | null;
  } | null = null;
  /** Empty Play needs (energy + thirst). */
  private emptyPlayEnergy = EMPTY_PLAY_ENERGY_MAX;
  /** Deficit: 0 quenched → {@link EMPTY_PLAY_THIRST_MAX} desperate. */
  private emptyPlayThirst = 0;
  /** Deficit: 0 full → {@link EMPTY_PLAY_HUNGER_MAX} starving. */
  private emptyPlayHunger = 0;
  private emptyPlayStatsEl: HTMLDivElement | null = null;
  private playStatMeters: Record<'energy' | 'thirst' | 'hunger' | 'sickness' | 'warmth' | 'health', HTMLElement> | null = null;
  /** Sleep remain clock under the needs bars (hidden when awake). */
  private emptyPlaySleepRemainEl: HTMLDivElement | null = null;
  private emptyPlayDeathEl: HTMLDivElement | null = null;
  private emptyPlayDeathMsgEl: HTMLParagraphElement | null = null;
  /** Berry kind being eaten (effects apply when the eat clip finishes). */
  private emptyPlayPendingEat: EmptyPlayInvEntry['id'] | null = null;
  /** Remaining real seconds of poison sickness (0 = healthy). */
  private emptyPlaySickRemainS = 0;
  /** >0: sick icon follows the man; then docks beside Energy. */
  private emptyPlaySickIconOverheadS = 0;
  private emptyPlaySickIconEl: HTMLDivElement | null = null;
  private emptyPlayToastEl: HTMLDivElement | null = null;
  private emptyPlayToastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Keep `#play-toast` glued to the man's head while visible. */
  private emptyPlayToastFollow = false;
  /** Man materials whose `.color` we tint while sick. */
  private readonly manTintMats: { mat: { color: THREE.Color }; base: THREE.Color }[] =
    [];
  private emptyPlayDistTiles = 0;
  private emptyPlayDistMoveS = 0;
  private emptyPlayDistIdleS = 0;
  private emptyPlayDistTrackX = 0;
  private emptyPlayDistTrackY = 0;
  private emptyPlayDistEl: HTMLDivElement | null = null;
  private emptyPlayDistLiveEl: HTMLDivElement | null = null;
  private emptyPlayDistLogToggle: HTMLButtonElement | null = null;
  private emptyPlayDistLogEl: HTMLDivElement | null = null;
  private emptyPlayDistLogOpen = false;
  private readonly emptyPlayDistLog: {
    tiles: number;
    meters: number;
    secs: number;
  }[] = [];
  /** Nearest berry bush in pick range (tile coords), or null. */
  private emptyPlayNearBerry: { x: number; y: number } | null = null;
  /** Nearest freshwater tile in drink range, or null. */
  private emptyPlayNearWater: { x: number; y: number } | null = null;
  /** Bush to harvest when the pick clip finishes. */
  private emptyPlayPendingEmpty: { x: number; y: number } | null = null;
  /** Remaining real seconds of pick/eat/drink/sleep pose (0 = free to move). */
  private emptyPlayAnimRemainS = 0;
  private emptyPlayAnimKind: 'pick' | 'eat' | 'drink' | 'sleep' | null = null;
  private emptyPlayDrinkBtn: HTMLButtonElement | null = null;
  private emptyPlayDrinkLabel: HTMLSpanElement | null = null;
  /** Total sleep length for the active nap (progress UI). */
  private emptyPlaySleepTotalS = 0;
  private emptyPlayActionEl: HTMLDivElement | null = null;
  private emptyPlayPickBtn: HTMLButtonElement | null = null;
  private emptyPlayPickLabel: HTMLSpanElement | null = null;
  private emptyPlayDefaultEl: HTMLDivElement | null = null;
  private emptyPlaySleepBtn: HTMLButtonElement | null = null;
  private emptyPlaySleepLabel: HTMLSpanElement | null = null;
  /** Play-only pack (max {@link EMPTY_PLAY_INVENTORY_SIZE} stacks). */
  private readonly emptyPlayInventory: EmptyPlayInvEntry[] = [];
  /** Remaining berries on each bush (`"x,y"` → 5..25). */
  private readonly emptyPlayBushStock = new Map<string, number>();
  private emptyPlayInvOpen = false;
  private emptyPlayInvRoot: HTMLDivElement | null = null;
  private emptyPlayInvToggle: HTMLButtonElement | null = null;
  private emptyPlayInvCount: HTMLSpanElement | null = null;
  private emptyPlayInvPanel: HTMLElement | null = null;
  private emptyPlayInvSlots: HTMLUListElement | null = null;
  /** God-mode chat open (from inventory icon). */
  private onGodChatOpen: (() => void) | null = null;
  private onGodWeatherBind: ((btn: HTMLButtonElement) => void) | null = null;
  private emptyPlayCornerEl: HTMLDivElement | null = null;
  private emptyPlayMuteBtn: HTMLButtonElement | null = null;
  private emptyPlaySettingsBtn: HTMLButtonElement | null = null;
  private emptyPlaySettingsPanel: HTMLElement | null = null;
  private emptyPlaySettingsOpen = false;
  private emptyPlayShowDevTools = loadPlaySettings().showDevTools;
  private emptyPlaySettingsDocClose: ((e: PointerEvent) => void) | null = null;
  /** Optional HUD sync when the Play mute button toggles. */
  private onMuteChange: ((muted: boolean) => void) | null = null;
  /** Graphics prefs for the in-game Settings panel (persisted by run.ts). */
  private graphicsHandlers: {
    get: () => {
      qualityHigh: boolean;
      shadows: boolean;
      fog: boolean;
      bloom: boolean;
    };
    set: (patch: {
      qualityHigh?: boolean;
      shadows?: boolean;
      fog?: boolean;
      bloom?: boolean;
    }) => void;
  } | null = null;

  private readonly propMeshes: THREE.InstancedMesh[] = [];
  private readonly propGeometry = new Map<PropKind, THREE.BufferGeometry>();
  private readonly propMaterial = new Map<PropKind, MeshDefaultMaterial>();
  /** Procedural rock variants (used when no stone GLB overrides the mesh). */
  private readonly stoneGeometries: THREE.BufferGeometry[] = [];
  private readonly stoneMaterials: MeshDefaultMaterial[] = [];
  private rockContact: {
    geometry: THREE.PlaneGeometry;
    material: THREE.MeshBasicNodeMaterial;
  } | null = null;
  private useProceduralRocks = true;
  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly _propUp = new THREE.Vector3(0, 1, 0);
  private readonly _propNormal = new THREE.Vector3();
  private readonly _propTilt = new THREE.Quaternion();
  private readonly _propYaw = new THREE.Quaternion();

  private world: World | null = null;
  private quality: EnvQuality;
  private viewRadius = 30;
  private clipMode: 'none' | 'multi' = 'none';
  private animKey: ManAnimKey | null = null;
  /** Story / dialogue override — wins over sim `man.action` while set. */
  private forcedAnimKey: ManAnimKey | null = null;
  /** When true, skip `the_man` SFX for the current forced clip (intro sleep). */
  private suppressManVoice = false;
  /** Drop the first idle `mmm` (wake/stand settles without a vocal). */
  private skipNextIdleVoice = true;
  private limbs: LowPolyLimbs | null = null;
  private walkPhase = 0;
  private walkBlend = 0;
  private readonly manMaterials: THREE.Material[] = [];
  private mixer: THREE.AnimationMixer | null = null;
  private readonly manActions = new Map<ManAnimKey, THREE.AnimationAction>();

  /** Sole owner of manGroup position / yaw (Phase 3 loco + terrain feet). */
  private readonly manCtrl: ManController;
  private displayReady = false;
  /** Accumulator for once-per-second anim diagnostics while moving. */
  private animLogAcc = 0;
  private movementVoice: MovementVoice | null = null;
  private movementVoiceWait = 0;
  /** Smoothed locomotion mixer.timeScale (groundSpeed / clip native speed). */
  private locoTimeScale = 1;
  /** False until the first real step of a walk/run bout, so we snap instead of gliding in. */
  private locoSnapped = false;
  private readonly debugLoco = debugLocoEnabled();
  private debugLocoAcc = 0;
  /** World-unit drift of the last finished stance (0.02 ≈ 2 cm). */
  private lastFootSlip = 0;
  private slipReady = false;
  private readonly toeBones: (THREE.Object3D | null)[] = [null, null];
  private readonly toeWorld = [new THREE.Vector3(), new THREE.Vector3()];
  private stancePlant: { side: number; x: number; z: number; slip: number } | null = null;
  private scareUntil = 0;
  private readonly scareAt = new THREE.Vector2();
  private simSpeed = 1;
  private readonly collisionDebugRoot = new THREE.Group();
  private readonly debugCollision = debugCollisionEnabled();
  private readonly sightDebugRoot = new THREE.Group();
  private readonly debugSight = debugSightEnabled();
  private sightDebugKey = '';
  private readonly pingDebugRoot = new THREE.Group();
  private readonly debugPing = debugPingEnabled();
  private pingDebugKey = '';

  private readonly _dofFocus = new THREE.Vector3();
  private readonly _thoughtProj = new THREE.Vector3();
  private readonly prevFeet = new THREE.Vector3();
  private readonly manVel = new THREE.Vector3();
  private readonly rawVel = new THREE.Vector3();
  private hasPrevFeet = false;
  /** Terrain-mesh pick (avoids y=0 plane offset on heightfields). */
  private readonly pickRaycaster = new THREE.Raycaster();
  private readonly pickNdc = new THREE.Vector2();

  private fps = 0;
  private winTime = 0;
  private winFrames = 0;
  private calls = 0;
  private tris = 0;
  private statsAcc = 0;
  private backendLabel = '…';
  /** Only created in dev builds (`import.meta.env.DEV`). */
  private readonly statsEl: HTMLElement | null = null;
  private readonly resizeObserver: ResizeObserver;
  private readonly host: HTMLElement;
  private readonly detachPointer: () => void;

  get camera(): THREE.PerspectiveCamera {
    return this.cam.camera;
  }

  /** Live WebGPU/WebGL canvas — used for cinematic photo capture. */
  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  constructor(host: HTMLElement, quality: EnvQuality = 'high') {
    this.host = host;
    this.quality = quality;
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    // WebGPU when available, WebGL2 backend otherwise (automatic).
    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Match source renderer: no extra tone map; sRGB output.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(PaletteHex.fog, 1);

    this.cam = new Camera3D({ qualityHigh: quality === 'high' });

    // MeshDefaultMaterial ignores AmbientLight (custom outputNode). This fill
    // only lights the man's Meshy / Lambert materials so he never goes black.
    this.amb = new THREE.AmbientLight(PaletteHex.sun, 0.55);
    this.scene.add(this.amb);

    this.env = new Environment({
      scene: this.scene,
      camera: this.cam.camera,
      renderer: this.renderer,
      quality,
      viewRadius: this.viewRadius,
    });

    this.buildPlaceholders();

    // Scale once at construction — ManController never rewrites it.
    this.manGroup.scale.setScalar(1.3);
    this.manCtrl = new ManController(this.manGroup);
    this.storyTorch.visible = false;
    this.storyTorch.position.set(-0.26, 0.91, 0.13);
    const torchHandle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.018, 0.49, 7),
      new THREE.MeshStandardMaterial({ color: 0x573522 }),
    );
    const torchFlame = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffb452 }),
    );
    torchFlame.scale.y = 1.9;
    torchFlame.position.y = 0.28;
    const torchLight = new THREE.PointLight(0xffa657, 12, 8, 2);
    torchLight.position.y = 0.30;
    this.storyTorch.add(torchHandle, torchFlame, torchLight);
    this.manGroup.add(this.storyTorch);
    this.ownedGeos.push(torchHandle.geometry, torchFlame.geometry);
    this.manMaterials.push(torchHandle.material, torchFlame.material);
    this.manOutline = new ManOutline(this.manGroup, () => this.env.ctx.lighting.colorUniform.rgb);
    this.mountLowPolyPerson();

    this.collisionDebugRoot.visible = false;
    this.sightDebugRoot.visible = false;
    this.pingDebugRoot.visible = false;
    this.editorStartRoot.visible = false;
    this.editorPingRoot.visible = false;
    this.scene.add(
      this.propRoot,
      this.manGroup,
      this.collisionDebugRoot,
      this.sightDebugRoot,
      this.pingDebugRoot,
      this.editorStartRoot,
      this.editorPingRoot,
    );
    this.manGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData['manOutlineGhost']) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });

    if (new URLSearchParams(window.location.search).get('debugPerf') === '1') {
      const statsEl = document.createElement('div');
      statsEl.id = 'r3d-stats';
      statsEl.style.cssText = [
        'position:fixed',
        'top:12px',
        'right:12px',
        'z-index:30',
        'padding:6px 8px',
        'font:13px/1.35 ui-monospace,Consolas,monospace',
        `color:${Palette.foam}`,
        `background:color-mix(in srgb, ${Palette.burntChar} 55%, transparent)`,
        'border-radius:6px',
        'pointer-events:none',
        'white-space:pre',
      ].join(';');
      host.ownerDocument.body.appendChild(statsEl);
      this.statsEl = statsEl;
    }
    host.addEventListener('wheel', this.onWheel, { passive: false });
    this.detachPointer = this.cam.attachPointer(host);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    this.updateViewRadius();
  }

  /** Keep the UI Follow button in sync when pan / F toggles follow. */
  setOnMuteChange(cb: ((muted: boolean) => void) | null): void {
    this.onMuteChange = cb;
  }

  setGraphicsHandlers(
    handlers: {
      get: () => {
        qualityHigh: boolean;
        shadows: boolean;
        fog: boolean;
        bloom: boolean;
      };
      set: (patch: {
        qualityHigh?: boolean;
        shadows?: boolean;
        fog?: boolean;
        bloom?: boolean;
      }) => void;
    } | null,
  ): void {
    this.graphicsHandlers = handlers;
  }

  /** Keep the Play mute button in sync (e.g. after pressing M). */
  syncPlayMuteButton(): void {
    this.updateEmptyPlayMuteUi();
    this.syncEmptyPlaySettingsUi();
  }

  setOnFollowChange(cb: (following: boolean) => void): void {
    this.cam.setOnFollowChange(cb);
  }

  isFollowing(): boolean {
    return this.cam.isFollowing();
  }

  /** Enable follow (snaps next sync) or free-look. */
  setFollow(on: boolean): void {
    this.cam.setFollow(on);
  }

  /** Show/hide the man (and outline ghosts) for menu backdrop. */
  setManVisible(on: boolean): void {
    if (this.emptyPlay) return;
    this.manGroup.visible = on;
    this.manOutline.setEnabled(on);
  }

  setStoryPlay(controls: StoryPlayControls | null): void {
    if (this.storyPlay) this.removePlayHud();
    this.storyPlay = controls;
    this.storyInventoryKey = null;
    this.storySick = false;
    this.storySickOverheadUntil = 0;
    if (!controls) return;

    this.framePlayCamera();
    this.ensurePlayHud();
  }

  syncStoryPlayHud(man: Man, gameHours: number, deathMessage?: string, episode?: { warmth: number; health: number }): void {
    if (!this.storyPlay) return;
    this.updatePlayClockUi(gameHours);
    const sickness = man.alive ? man.sickRemainingHours / RATES.sickDurationHours : 0;
    this.updatePlayStatsUi(man, 0, sickness);
    const meters = this.playStatMeters;
    if (meters) {
      for (const stat of ['warmth', 'health'] as const) {
        meters[stat].parentElement!.hidden = !episode;
        if (episode) setStatMeter(meters[stat], episode[stat]);
      }
      meters.thirst.classList.toggle('story-thirst-critical', Boolean(episode && man.thirst >= 90));
    }
    const inventoryKey = man.inventory.join(',');
    if (inventoryKey !== this.storyInventoryKey) {
      this.storyInventoryKey = inventoryKey;
      this.updatePlayInventoryUi(man.inventory);
    }
    if (deathMessage) this.ensureEmptyPlayDeathUi(deathMessage, this.storyPlay.onRestart);
    else if (this.emptyPlayDeathEl) this.removeEmptyPlayDeathUi();
  }

  setStoryBagOpen(open: boolean): void {
    if (!this.storyPlay) return;
    this.emptyPlayInvOpen = open;
    this.syncPlayInventoryVisibility();
  }

  showStoryPoisonToast(): void {
    this.showEmptyPlayToast('That berry was bad');
  }

  /**
   * Story / character line over the man (no TTS — clips via DialoguePlayer).
   * Pass `text: null` to start the anim only (dialogue delayed by
   * `wait_until_dialogue_says`).
   */
  presentDialogue(
    text: string | null,
    anim?: string,
    animForMs?: number,
    animLoop?: boolean,
  ): void {
    if (anim) {
      const loop =
        animLoop !== undefined
          ? animLoop
          : animForMs !== undefined && animForMs > 0;
      this.setForcedManAnim(anim, { loop });
    }
    if (text != null && text.trim()) {
      this.showEmptyPlayToast(text, { tts: false, holdMs: 0, follow: true });
    }
  }

  clearDialogue(): void {
    if (this.emptyPlayToastTimer !== null) {
      clearTimeout(this.emptyPlayToastTimer);
      this.emptyPlayToastTimer = null;
    }
    this.emptyPlayToastFollow = false;
    this.emptyPlayToastEl?.classList.remove('is-visible');
  }

  /**
   * Force a mixer clip (story intro, etc.). Pass null to return to sim-driven anim.
   * Unknown names are ignored. `loop: true` repeats for authored `animFor` beats.
   * `silent: true` skips man SFX for this forced clip (opening sleep only).
   * `immediate: true` applies the pose even while the mixer clock is frozen.
   */
  setForcedManAnim(
    key: string | null,
    opts?: { loop?: boolean; silent?: boolean; immediate?: boolean },
  ): void {
    if (key == null) {
      this.forcedAnimKey = null;
      this.suppressManVoice = false;
      return;
    }
    if (!STORY_ANIM_KEYS.has(key)) {
      console.warn('[render3d] unknown forced anim', key);
      return;
    }
    const anim = key as ManAnimKey;
    const action = this.manActions.get(anim);
    if (!action) {
      console.warn('[render3d] forced anim not loaded', key);
      return;
    }
    this.forcedAnimKey = anim;
    this.suppressManVoice = opts?.silent === true;
    if (opts?.loop === true) {
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;
    } else if (opts?.loop === false) {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    } else if (anim === 'wakeLook' || anim === 'wakeStand') {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    // Same key again (next line) — restart so the loop beat is fresh.
    if (opts?.immediate && this.mixer) {
      this.mixer.stopAllAction();
      action.reset().setEffectiveWeight(1).play();
      this.animKey = anim;
      this.mixer.update(0);
    } else if (this.animKey === anim) {
      action.reset().setEffectiveWeight(1).play();
    } else {
      // Force applyManAnim to crossfade on the next frame.
      this.animKey = null;
    }
  }

  private framePlayCamera(): void {
    this.setOverview(false, true);
    this.cam.setOrbit(false);
    this.cam.setFollow(false);
    this.cam.setFollow(true);
    this.cam.setFraming({
      baseRatio: 0.54,
      phi: Math.PI * 0.31,
      theta: Math.PI * 0.25,
      immediate: true,
    });
    this.cam.setPanningEnabled(false);
    this.updateViewRadius();
  }

  private ensurePlayHud(): void {
    this.ensureEmptyPlayClockUi();
    this.ensureEmptyPlayStatsUi();
    this.ensureEmptyPlaySickIconUi();
    this.ensureEmptyPlayInventoryUi();
    this.ensureEmptyPlayCornerUi();
  }

  private removePlayHud(): void {
    this.setManSickTint(false);
    this.removeEmptyPlayClockUi();
    this.removeEmptyPlayStatsUi();
    this.removeEmptyPlaySickIconUi();
    this.removeEmptyPlayToastUi();
    this.removeEmptyPlayDeathUi();
    this.removeEmptyPlayInventoryUi();
    this.removeEmptyPlayCornerUi();
  }

  setEmptyPlayDiscoveryHandlers(handlers: EmptyPlayDiscoveryHandlers): void {
    this.emptyPlayDiscoveryHandlers = handlers;
  }

  /** Wire the play-inventory chat icon (god mode Speak-to-him dock). */
  setGodChatOpenHandler(handler: (() => void) | null): void {
    this.onGodChatOpen = handler;
    this.ensurePlayInvChatButton();
  }

  /** Wire the play-inventory weather icon (god weather popover). */
  setGodWeatherBindHandler(
    handler: ((btn: HTMLButtonElement) => void) | null,
  ): void {
    this.onGodWeatherBind = handler;
    this.ensurePlayInvWeatherButton();
  }

  private ensurePlayInvChatButton(): void {
    if (!this.onGodChatOpen || !this.emptyPlayInvRoot) return;
    const toolbar = this.emptyPlayInvRoot.querySelector('.play-inv-toolbar');
    if (!toolbar || toolbar.querySelector('[data-god-chat-open]')) return;
    const chatBtn = document.createElement('button');
    chatBtn.type = 'button';
    chatBtn.className = 'play-inv-toggle god-chat-inv-btn';
    chatBtn.title = 'Speak to him';
    chatBtn.setAttribute('aria-label', 'Speak to him');
    chatBtn.setAttribute('aria-controls', 'god-chat-dock');
    chatBtn.setAttribute('aria-expanded', 'false');
    chatBtn.dataset.godChatOpen = '';
    chatBtn.innerHTML =
      '<img class="play-inv-icon" src="/ui/god_chat_icon.png" alt="" draggable="false" />';
    chatBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onGodChatOpen?.();
    });
    toolbar.appendChild(chatBtn);
  }

  private ensurePlayInvWeatherButton(): void {
    if (!this.onGodWeatherBind || !this.emptyPlayInvRoot) return;
    const toolbar = this.emptyPlayInvRoot.querySelector('.play-inv-toolbar');
    if (!toolbar || toolbar.querySelector('[data-god-weather-toggle]')) return;
    const weatherBtn = document.createElement('button');
    weatherBtn.type = 'button';
    weatherBtn.className = 'play-inv-toggle god-weather-inv-btn';
    weatherBtn.title = 'Weather (Auto)';
    weatherBtn.setAttribute('aria-label', 'Weather');
    weatherBtn.setAttribute('aria-expanded', 'false');
    weatherBtn.dataset.godWeatherToggle = '';
    weatherBtn.innerHTML =
      '<img class="play-inv-icon" data-god-weather-icon src="/ui/weather_auto.png" alt="" draggable="false" />';
    toolbar.appendChild(weatherBtn);
    this.onGodWeatherBind(weatherBtn);
  }

  /** Swap in the Play island and hand movement control to the player. */
  setEmptyPlay(on: boolean): void {
    if (this.emptyPlay === on) return;
    this.emptyPlay = on;
    if (on) {
      this.emptyPlaySeenTypes.clear();
      this.emptyPlayDiscoveryHandlers?.onReset();
      this.emptyPlayPrevWorld = this.world;
      const world = this.createPlayWorld();
      this.setWorld(world);

      this.emptyPlayTileX = world.spawn.x;
      this.emptyPlayTileY = world.spawn.y;
      this.emptyPlayYaw = Math.PI / 4;
      this.emptyPlayInputX = 0;
      this.emptyPlayInputZ = 0;
      this.emptyPlaySprint = false;
      this.emptyPlayMoveTarget = null;
      this.emptyPlayMan = new Man(world.spawn);
      this.manCtrl.setPose(
        this.emptyPlayTileX,
        this.emptyPlayTileY,
        this.emptyPlayYaw,
        (x, z) => this.env.sampleSurfaceY(x, z),
      );
      this.manGroup.visible = true;
      this.manOutline.setEnabled(true);

      this.framePlayCamera();
      this.emptyPlayGameHours = START_GAME_HOURS;
      this.emptyPlayTimePaused = false;
      this.emptyPlayDistTiles = 0;
      this.emptyPlayDistMoveS = 0;
      this.emptyPlayDistIdleS = 0;
      this.emptyPlayDistTrackX = this.emptyPlayTileX;
      this.emptyPlayDistTrackY = this.emptyPlayTileY;
      this.emptyPlayNearBerry = null;
      this.emptyPlayNearWater = null;
      this.emptyPlayPendingEmpty = null;
      this.emptyPlayAnimRemainS = 0;
      this.emptyPlayAnimKind = null;
      this.emptyPlaySleepTotalS = 0;
      this.emptyPlayInventory.length = 0;
      this.emptyPlayInvOpen = false;
      this.emptyPlayEnergy = EMPTY_PLAY_ENERGY_MAX;
      this.emptyPlayThirst = 0;
      this.emptyPlayHunger = 0;
      this.emptyPlayPendingEat = null;
      this.emptyPlaySickRemainS = 0;
      this.emptyPlaySickIconOverheadS = 0;
      this.setManSickTint(false);
      this.bindEmptyPlayDayCycle();
      this.ensurePlayHud();
      this.updatePlayClockUi();
      this.updateEmptyPlayStatsUi();
      this.updateEmptyPlaySickIconUi();
      this.applyEmptyPlayDevToolsVisibility();
      this.ensureEmptyPlayActionUi();
      this.updateEmptyPlayActionUi();
      this.ensureEmptyPlayDefaultActionsUi();
      this.updateEmptyPlayDefaultActionsUi();
      this.updatePlayInventoryUi();
      // Logical FoW only (no visual veil) — reveal spawn neighbourhood.
      this.tickEmptyPlaySight(world);
    } else {
      this.emptyPlayTimePaused = false;
      this.emptyPlayMan = null;
      this.emptyPlayInputX = 0;
      this.emptyPlayInputZ = 0;
      this.emptyPlayMoveTarget = null;
      this.emptyPlayNearBerry = null;
      this.emptyPlayNearWater = null;
      this.emptyPlayPendingEmpty = null;
      this.emptyPlayPendingEat = null;
      this.emptyPlayAnimRemainS = 0;
      this.emptyPlayAnimKind = null;
      this.emptyPlaySleepTotalS = 0;
      this.emptyPlaySickRemainS = 0;
      this.emptyPlaySickIconOverheadS = 0;
      this.emptyPlayInventory.length = 0;
      this.emptyPlayBushStock.clear();
      this.emptyPlayInvOpen = false;
      this.emptyPlayEnergy = EMPTY_PLAY_ENERGY_MAX;
      this.emptyPlayThirst = 0;
      this.emptyPlayHunger = 0;
      this.restoreEmptyPlayDayCycle();
      this.removePlayHud();
      this.removeEmptyPlayDistOverlay();
      this.removeEmptyPlayActionUi();
      this.removeEmptyPlayDefaultActionsUi();
      const prev = this.emptyPlayPrevWorld;
      this.emptyPlayPrevWorld = null;
      if (prev) this.setWorld(prev);
      this.renderer.setClearColor(PaletteHex.fog, 1);
    }
  }

  /**
   * Empty Play owns the day cycle: clear View-panel freeze so the sun
   * follows {@link emptyPlayGameHours}.
   */
  private bindEmptyPlayDayCycle(): void {
    const cycles = this.env.dayCycles;
    if (!cycles) return;
    if (!this.emptyPlayDayRestore) {
      this.emptyPlayDayRestore = {
        frozen: cycles.frozen,
        manualProgress: cycles.manualProgress,
      };
    }
    cycles.setManualProgress(null);
    cycles.setFrozen(false);
    cycles.setGameHours(this.emptyPlayGameHours);
  }

  /** Put View-panel freeze / preset back after leaving empty Play. */
  private restoreEmptyPlayDayCycle(): void {
    const saved = this.emptyPlayDayRestore;
    this.emptyPlayDayRestore = null;
    const cycles = this.env.dayCycles;
    if (!saved || !cycles) return;
    if (saved.manualProgress !== null) {
      cycles.setManualProgress(saved.manualProgress);
      cycles.setFrozen(saved.frozen);
    } else {
      cycles.setFrozen(saved.frozen);
    }
  }

  /** Camera-space stick for empty Play: x = strafe (−1..1), z = forward (−1..1). */
  setEmptyPlayMoveInput(x: number, z: number, sprint = false): void {
    this.emptyPlayInputX = Math.max(-1, Math.min(1, x));
    this.emptyPlayInputZ = Math.max(-1, Math.min(1, z));
    this.emptyPlaySprint = sprint;
    // WASD takes over: cancel click-to-move.
    if (Math.abs(x) > 1e-4 || Math.abs(z) > 1e-4) {
      this.emptyPlayMoveTarget = null;
    }
  }

  /**
   * Right-click move-to (tile centre). Double-click sets sprint.
   * Clears when arrived or cancelled by WASD.
   */
  setEmptyPlayMoveTarget(
    tileX: number,
    tileY: number,
    sprint = false,
  ): boolean {
    if (!this.emptyPlay || !this.world) return false;
    const x = Math.round(tileX);
    const y = Math.round(tileY);
    if (!this.world.inBounds(x, y) || !this.world.isWalkable(x, y)) return false;
    this.emptyPlayMoveTarget = { x, y, sprint };
    return true;
  }

  clearEmptyPlayMoveTarget(): void {
    this.emptyPlayMoveTarget = null;
  }

  private createPlayWorld(): World {
    const world = new World(PLAY_ISLAND_SEED);
    this.emptyPlayBushStock.clear();
    const rng = createRng(world.seed ^ 0xb01d);
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        if (!isBerryTile(world.get(x, y))) continue;
        const stock = EMPTY_PLAY_BUSH_STOCK[Math.floor(rng() * EMPTY_PLAY_BUSH_STOCK.length)]!;
        this.emptyPlayBushStock.set(this.emptyPlayBushKey(x, y), stock);
      }
    }
    return world;
  }

  /**
   * Logical sight only: update LOS/FoW knowledge for empty Play.
   * Day→night radius shrinks; no visual fog overlay (perf + aesthetics).
   */
  private tickEmptyPlaySight(world: World): void {
    const night = this.env.dayCycles?.nightness ?? 0;
    const radius =
      EMPTY_PLAY_SIGHT_DAY * (1 - night) + EMPTY_PLAY_SIGHT_NIGHT * night;
    const pos = {
      x: Math.round(this.emptyPlayTileX),
      y: Math.round(this.emptyPlayTileY),
    };
    if (world.updateSight(pos, radius)) {
      for (const { type } of world.revealAround(pos, radius)) {
        if (this.emptyPlaySeenTypes.has(type)) continue;
        this.emptyPlaySeenTypes.add(type);
        this.emptyPlayDiscoveryHandlers?.onDiscovery(type, this.emptyPlayGameHours);
      }
    }
  }

  private emptyPlayBushKey(x: number, y: number): string {
    return `${x},${y}`;
  }

  private emptyPlayBushRemaining(x: number, y: number): number {
    return this.emptyPlayBushStock.get(this.emptyPlayBushKey(x, y)) ?? 0;
  }

  /** True if pack can take another Pick yield of this berry kind. */
  private emptyPlayCanStow(id: EmptyPlayInvEntry['id']): boolean {
    if (this.emptyPlayInventory.some((e) => e.id === id)) return true;
    return this.emptyPlayInventory.length < EMPTY_PLAY_INVENTORY_SIZE;
  }

  /** Add {@link EMPTY_PLAY_PICK_YIELD} berries (one inventory unit / stack bump). */
  private emptyPlayAddBerryYield(id: EmptyPlayInvEntry['id'], label: string): void {
    const existing = this.emptyPlayInventory.find((e) => e.id === id);
    if (existing) {
      existing.count += EMPTY_PLAY_PICK_YIELD;
      return;
    }
    if (this.emptyPlayInventory.length >= EMPTY_PLAY_INVENTORY_SIZE) return;
    this.emptyPlayInventory.push({
      id,
      label,
      count: EMPTY_PLAY_PICK_YIELD,
    });
  }

  private emptyPlayConsumeBerryYield(index: number): boolean {
    const entry = this.emptyPlayInventory[index];
    if (!entry || entry.count < EMPTY_PLAY_PICK_YIELD) return false;
    entry.count -= EMPTY_PLAY_PICK_YIELD;
    if (entry.count <= 0) this.emptyPlayInventory.splice(index, 1);
    return true;
  }

  /** Day index matching Adventure {@link formatGameClock} (Day 1 at 00:00). */
  private formatEmptyPlayDay(gameHours: number): string {
    const totalMinutes = Math.floor(gameHours * 60);
    const day = Math.floor(totalMinutes / (24 * 60)) + 1;
    return `Day ${day}`;
  }

  /** Top-center 24h clock (HH:MM). */
  private formatEmptyPlayClock(gameHours: number): string {
    const totalMinutes = Math.floor(gameHours * 60);
    const minutesInDay = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
    const hh = Math.floor(minutesInDay / 60);
    const mm = minutesInDay % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  private ensureEmptyPlayClockUi(): void {
    if (this.emptyPlayClockEl) return;
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-clock';

    const face = document.createElement('div');
    face.className = 'play-clock-face';
    const day = document.createElement('span');
    day.className = 'play-clock-day';
    const time = document.createElement('span');
    time.className = 'play-clock-time';
    face.append(day, time);
    el.appendChild(face);

    if (this.emptyPlay) {
      const skip = document.createElement('button');
      skip.type = 'button';
      skip.className = 'play-clock-skip';
      skip.title = 'Skip 30 seconds (30 game minutes)';
      skip.setAttribute('aria-label', 'Skip 30 seconds');
      skip.innerHTML =
        '<img class="play-clock-skip-icon" src="/ui/skip.png" alt="" draggable="false" />';
      skip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.skipEmptyPlayTime();
      });
      el.appendChild(skip);
      this.emptyPlayClockSkipEl = skip;
      requestAnimationFrame(() => this.syncEmptyPlayClockSkipSize());
      void document.fonts?.ready.then(() => this.syncEmptyPlayClockSkipSize());
    }

    parent.appendChild(el);
    this.emptyPlayClockEl = el;
    this.emptyPlayClockFaceEl = face;
    this.emptyPlayClockDayEl = day;
    this.emptyPlayClockTimeEl = time;
  }

  private removeEmptyPlayClockUi(): void {
    this.emptyPlayClockEl?.remove();
    this.emptyPlayClockEl = null;
    this.emptyPlayClockFaceEl = null;
    this.emptyPlayClockSkipEl = null;
    this.emptyPlayClockDayEl = null;
    this.emptyPlayClockTimeEl = null;
  }

  /** Make skip a square whose side matches the Day/time face (capped on narrow screens). */
  private syncEmptyPlayClockSkipSize(): void {
    const face = this.emptyPlayClockFaceEl;
    const skip = this.emptyPlayClockSkipEl;
    if (!face || !skip) return;
    const faceH = Math.max(1, Math.round(face.getBoundingClientRect().height));
    const narrow = typeof window !== 'undefined' && window.innerWidth <= 720;
    const h = narrow ? Math.min(faceH, 34) : faceH;
    skip.style.width = `${h}px`;
    skip.style.height = `${h}px`;
  }

  private updatePlayClockUi(gameHours = this.emptyPlayGameHours): void {
    const dayEl = this.emptyPlayClockDayEl;
    const timeEl = this.emptyPlayClockTimeEl;
    if (dayEl) dayEl.textContent = this.formatEmptyPlayDay(gameHours);
    if (timeEl) timeEl.textContent = this.formatEmptyPlayClock(gameHours);
    this.syncEmptyPlayClockSkipSize();
  }

  private ensureEmptyPlayStatsUi(): void {
    if (this.emptyPlayStatsEl) return;
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-stats';
    el.className = 'stat-panel';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Needs');
    el.innerHTML = `
      ${statMeterMarkup('energy', 100)}
      ${statMeterMarkup('thirst')}
      ${statMeterMarkup('hunger')}
      ${statMeterMarkup('warmth')}
      ${statMeterMarkup('health', 100)}
      ${statMeterMarkup('sickness')}
      <div class="play-sleep-remain" aria-live="polite" hidden></div>
    `;

    parent.appendChild(el);
    this.emptyPlayStatsEl = el;
    this.playStatMeters = {
      energy: el.querySelector('[data-stat-meter="energy"]')!,
      thirst: el.querySelector('[data-stat-meter="thirst"]')!,
      hunger: el.querySelector('[data-stat-meter="hunger"]')!,
      warmth: el.querySelector('[data-stat-meter="warmth"]')!,
      health: el.querySelector('[data-stat-meter="health"]')!,
      sickness: el.querySelector('[data-stat-meter="sickness"]')!,
    };
    this.emptyPlaySleepRemainEl = el.querySelector('.play-sleep-remain');
  }

  private removeEmptyPlayStatsUi(): void {
    this.emptyPlayStatsEl?.remove();
    this.emptyPlayStatsEl = null;
    this.playStatMeters = null;
    this.emptyPlaySleepRemainEl = null;
  }

  private updateEmptyPlayStatsUi(): void {
    this.updatePlayStatsUi(
      {
        energy: this.emptyPlayEnergy,
        thirst: this.emptyPlayThirst,
        hunger: this.emptyPlayHunger,
      },
      this.emptyPlayAnimKind === 'sleep' ? this.emptyPlayAnimRemainS : 0,
      this.emptyPlaySickRemainS / EMPTY_PLAY_SICK_DURATION_S,
    );
  }

  private updatePlayStatsUi(
    needs: Pick<ManStats, 'energy' | 'thirst' | 'hunger'>,
    sleepRemain: number,
    sickness: number,
  ): void {
    const meters = this.playStatMeters;
    if (meters) {
      setStatMeter(meters.energy, needs.energy, EMPTY_PLAY_ENERGY_MAX);
      setStatMeter(meters.thirst, needs.thirst, EMPTY_PLAY_THIRST_MAX);
      setStatMeter(meters.hunger, needs.hunger, EMPTY_PLAY_HUNGER_MAX);
      setStatMeter(meters.sickness, sickness, 1);
      meters.sickness.parentElement!.hidden = sickness <= 0;
    }
    const sleepEl = this.emptyPlaySleepRemainEl;
    if (sleepEl) {
      const sleeping = sleepRemain > 0;
      sleepEl.hidden = !sleeping;
      if (sleeping) {
        const clock = this.formatEmptyPlaySleepRemain(sleepRemain);
        sleepEl.textContent = `Sleep ${clock}`;
      } else {
        sleepEl.textContent = '';
      }
    }
  }

  /**
   * Tick energy for empty Play.
   * Sleep refills; awake drains at 1× (idle) / walk mult / run mult.
   */
  private tickEmptyPlayEnergy(
    dt: number,
    mode: 'sleep' | 'idle' | 'walk' | 'run',
  ): void {
    if (!this.emptyPlayMan?.alive || dt <= 0) return;
    let delta = 0;
    if (mode === 'sleep') {
      delta = EMPTY_PLAY_ENERGY_SLEEP_PER_S * dt;
    } else {
      const mult =
        mode === 'run'
          ? EMPTY_PLAY_ENERGY_RUN_MULT
          : mode === 'walk'
            ? EMPTY_PLAY_ENERGY_WALK_MULT
            : 1;
      delta = -EMPTY_PLAY_ENERGY_AWAKE_PER_S * mult * dt;
    }
    this.emptyPlayEnergy = Math.min(
      EMPTY_PLAY_ENERGY_MAX,
      Math.max(0, this.emptyPlayEnergy + delta),
    );
  }

  /**
   * Tick thirst (deficit). Rises while awake *and* asleep; walk/run sweat harder.
   */
  private tickEmptyPlayThirst(
    dt: number,
    mode: 'idle' | 'walk' | 'run',
  ): void {
    const man = this.emptyPlayMan;
    if (!man?.alive || dt <= 0) return;
    const mult =
      mode === 'run'
        ? EMPTY_PLAY_THIRST_RUN_MULT
        : mode === 'walk'
          ? EMPTY_PLAY_THIRST_WALK_MULT
          : 1;
    this.emptyPlayThirst = Math.min(
      EMPTY_PLAY_THIRST_MAX,
      Math.max(0, this.emptyPlayThirst + EMPTY_PLAY_THIRST_PER_S * mult * dt),
    );
    if (this.emptyPlayThirst >= EMPTY_PLAY_THIRST_MAX) {
      this.killEmptyPlay('thirst');
    }
  }

  /**
   * Tick hunger (deficit). Rises while awake *and* asleep; activity burns a bit more.
   */
  private tickEmptyPlayHunger(
    dt: number,
    mode: 'idle' | 'walk' | 'run',
  ): void {
    const man = this.emptyPlayMan;
    if (!man?.alive || dt <= 0) return;
    const mult =
      mode === 'run'
        ? EMPTY_PLAY_HUNGER_RUN_MULT
        : mode === 'walk'
          ? EMPTY_PLAY_HUNGER_WALK_MULT
          : 1;
    this.emptyPlayHunger = Math.min(
      EMPTY_PLAY_HUNGER_MAX,
      Math.max(0, this.emptyPlayHunger + EMPTY_PLAY_HUNGER_PER_S * mult * dt),
    );
    if (this.emptyPlayHunger >= EMPTY_PLAY_HUNGER_MAX) {
      this.killEmptyPlay('hunger');
    }
  }

  /** Needs death — play die clip and lock controls. */
  private killEmptyPlay(cause: 'thirst' | 'hunger'): void {
    const man = this.emptyPlayMan;
    if (!man || !man.alive) return;
    this.emptyPlayAnimKind = null;
    this.emptyPlayAnimRemainS = 0;
    this.emptyPlaySleepTotalS = 0;
    this.emptyPlayPendingEmpty = null;
    this.emptyPlayPendingEat = null;
    this.clearEmptyPlaySick();
    if (cause === 'thirst') this.emptyPlayThirst = EMPTY_PLAY_THIRST_MAX;
    if (cause === 'hunger') this.emptyPlayHunger = EMPTY_PLAY_HUNGER_MAX;
    man.alive = false;
    man.action = 'dead';
    man.deathCause = cause;
    man.moveT = 1;
    this.animKey = null;
    const die = this.manActions.get('die');
    if (die) {
      die.reset();
      die.timeScale = 1;
      die.setEffectiveWeight(1);
      die.play();
    }
    const message =
      cause === 'hunger'
        ? 'Died of hunger'
        : cause === 'thirst'
          ? 'Died of thirst'
          : 'Died';
    this.ensureEmptyPlayDeathUi(message);
    this.updateEmptyPlayStatsUi();
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  private ensureEmptyPlayDeathUi(message: string, onRestart?: () => void): void {
    if (this.emptyPlayDeathEl && this.emptyPlayDeathMsgEl) {
      if (this.emptyPlayDeathMsgEl.textContent !== message) {
        this.emptyPlayDeathMsgEl.textContent = message;
      }
      return;
    }
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-death';
    const msg = document.createElement('p');
    msg.className = 'play-death-msg';
    msg.textContent = message;
    const respawn = document.createElement('button');
    respawn.type = 'button';
    respawn.className = 'play-death-respawn';
    respawn.textContent = onRestart ? 'Restart' : 'Respawn';
    respawn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (onRestart) onRestart();
      else this.respawnEmptyPlay();
    });
    el.append(msg, respawn);
    parent.appendChild(el);
    this.emptyPlayDeathEl = el;
    this.emptyPlayDeathMsgEl = msg;
  }

  private removeEmptyPlayDeathUi(): void {
    this.emptyPlayDeathEl?.remove();
    this.emptyPlayDeathEl = null;
    this.emptyPlayDeathMsgEl = null;
  }

  /** Restart Play with a fresh island, needs, inventory, and clock. */
  private respawnEmptyPlay(): void {
    if (!this.emptyPlay) return;
    this.setEmptyPlay(false);
    this.setEmptyPlay(true);
  }

  private emptyPlayIsSick(): boolean {
    return this.emptyPlaySickRemainS > 0;
  }

  /** Begin / refresh poison sickness after eating a red berry. */
  private startEmptyPlaySick(opts?: { announce?: boolean }): void {
    const alreadySick = this.emptyPlaySickRemainS > 0;
    this.emptyPlaySickRemainS = EMPTY_PLAY_SICK_DURATION_S;
    // Re-poison only refreshes the timer; don't replay the overhead icon.
    if (!alreadySick) {
      this.emptyPlaySickIconOverheadS = EMPTY_PLAY_SICK_ICON_OVERHEAD_S;
    }
    this.setManSickTint(true);
    // Announce on the eat click (user gesture) so Web Speech is allowed in Chromium.
    if (opts?.announce !== false) {
      this.showEmptyPlayToast(
        EMPTY_PLAY_POISON_TOASTS[
          Math.floor(Math.random() * EMPTY_PLAY_POISON_TOASTS.length)
        ]!,
      );
    }
    this.updateEmptyPlaySickIconUi();
  }

  private clearEmptyPlaySick(): void {
    if (this.emptyPlaySickRemainS <= 0 && this.emptyPlaySickIconOverheadS <= 0) {
      return;
    }
    this.emptyPlaySickRemainS = 0;
    this.emptyPlaySickIconOverheadS = 0;
    this.setManSickTint(false);
    this.updateEmptyPlaySickIconUi();
  }

  /**
   * Tick sickness: timer always; extra energy drain while awake (not sleeping).
   */
  private tickEmptyPlaySick(dt: number, sleeping: boolean): void {
    if (!this.emptyPlayMan?.alive || this.emptyPlaySickRemainS <= 0 || dt <= 0) {
      return;
    }
    this.emptyPlaySickRemainS = Math.max(0, this.emptyPlaySickRemainS - dt);
    if (this.emptyPlaySickIconOverheadS > 0) {
      this.emptyPlaySickIconOverheadS = Math.max(
        0,
        this.emptyPlaySickIconOverheadS - dt,
      );
    }
    if (!sleeping) {
      this.emptyPlayEnergy = Math.max(
        0,
        this.emptyPlayEnergy - EMPTY_PLAY_SICK_ENERGY_DRAIN_PER_S * dt,
      );
    }
    if (this.emptyPlaySickRemainS <= 0) {
      this.emptyPlaySickIconOverheadS = 0;
      this.setManSickTint(false);
    }
    this.updateEmptyPlaySickIconUi();
  }

  private ensureEmptyPlaySickIconUi(): void {
    if (this.emptyPlaySickIconEl) return;
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-sick-icon';
    el.hidden = true;
    el.title = 'The character is sick';
    el.setAttribute('aria-label', 'The character is sick');
    el.innerHTML =
      '<img class="play-sick-icon-img" src="/ui/sickness.png" alt="" draggable="false" />';
    parent.appendChild(el);
    this.emptyPlaySickIconEl = el;
  }

  private removeEmptyPlaySickIconUi(): void {
    this.emptyPlaySickIconEl?.remove();
    this.emptyPlaySickIconEl = null;
  }

  private updateEmptyPlaySickIconUi(
    sick = this.emptyPlayMan?.alive === true && this.emptyPlaySickRemainS > 0,
    overhead = this.emptyPlaySickIconOverheadS > 0,
  ): void {
    const el = this.emptyPlaySickIconEl;
    if (!el) return;
    el.hidden = !sick;
    if (!sick) {
      el.classList.remove('is-docked', 'is-overhead');
      el.style.left = '';
      el.style.top = '';
      return;
    }

    el.classList.toggle('is-overhead', overhead);
    el.classList.toggle('is-docked', !overhead);

    if (overhead) {
      const screen = this.getManThoughtScreen();
      if (!screen) {
        // Fall back to stats dock until the man is on-screen.
        el.classList.remove('is-overhead');
        el.classList.add('is-docked');
        this.positionEmptyPlaySickIconDocked(el);
        return;
      }
      const parent = el.offsetParent as HTMLElement | null;
      const prect = parent?.getBoundingClientRect();
      el.style.left = `${screen.x - (prect?.left ?? 0)}px`;
      el.style.top = `${screen.y - (prect?.top ?? 0)}px`;
      return;
    }

    this.positionEmptyPlaySickIconDocked(el);
  }

  /** Place sick icon just under the Energy / needs panel. */
  private positionEmptyPlaySickIconDocked(el: HTMLDivElement): void {
    const stats = this.emptyPlayStatsEl;
    const parent = el.offsetParent as HTMLElement | null;
    const prect = parent?.getBoundingClientRect();
    if (stats && prect) {
      const srect = stats.getBoundingClientRect();
      el.style.left = `${srect.left - prect.left}px`;
      el.style.top = `${srect.bottom - prect.top + 8}px`;
      return;
    }
    el.style.left = '12px';
    el.style.top = '7.5rem';
  }

  private showEmptyPlayToast(
    text: string,
    opts?: { tts?: boolean; holdMs?: number; follow?: boolean },
  ): void {
    const parent = this.host.parentElement ?? this.host;
    if (!this.emptyPlayToastEl) {
      const el = document.createElement('div');
      el.id = 'play-toast';
      parent.appendChild(el);
      this.emptyPlayToastEl = el;
    }
    const el = this.emptyPlayToastEl;
    el.textContent = `“${text}”`;
    this.emptyPlayToastFollow = opts?.follow !== false;
    el.classList.remove('is-visible');
    this.positionPlayToastAtHead();
    // Force a frame so the fade-in transition always runs.
    requestAnimationFrame(() => {
      el.classList.add('is-visible');
      this.positionPlayToastAtHead();
    });
    if (this.emptyPlayToastTimer !== null) clearTimeout(this.emptyPlayToastTimer);
    const holdMs = opts?.holdMs;
    if (holdMs === 0) {
      this.emptyPlayToastTimer = null;
    } else {
      this.emptyPlayToastTimer = setTimeout(() => {
        el.classList.remove('is-visible');
        this.emptyPlayToastFollow = false;
        this.emptyPlayToastTimer = null;
      }, holdMs ?? 3600);
    }
    if (opts?.tts !== false) speakDialogue(text);
  }

  /** Pin toast to the man's head in parent-local coords (call after camera update). */
  private positionPlayToastAtHead(): void {
    const el = this.emptyPlayToastEl;
    if (!el) return;
    const parent = el.offsetParent as HTMLElement | null;
    const screen = this.getManThoughtScreen();
    if (!screen || !parent) {
      el.style.left = '';
      el.style.top = '';
      el.style.bottom = '';
      el.classList.remove('is-anchored');
      return;
    }
    const prect = parent.getBoundingClientRect();
    el.style.left = `${screen.x - prect.left}px`;
    el.style.top = `${screen.y - prect.top}px`;
    el.style.bottom = 'auto';
    el.classList.add('is-anchored');
  }

  /** Keep a following toast locked to the head after cam/man move. */
  private updatePlayToastFollow(): void {
    if (!this.emptyPlayToastFollow) return;
    const el = this.emptyPlayToastEl;
    if (!el || !el.classList.contains('is-visible')) return;
    this.positionPlayToastAtHead();
  }

  private removeEmptyPlayToastUi(): void {
    if (this.emptyPlayToastTimer !== null) {
      clearTimeout(this.emptyPlayToastTimer);
      this.emptyPlayToastTimer = null;
    }
    this.emptyPlayToastFollow = false;
    cancelDialogueSpeech();
    this.emptyPlayToastEl?.remove();
    this.emptyPlayToastEl = null;
  }

  /** Register materials whose albedo color we can multiply for sick tint. */
  private registerManTintMaterial(mat: THREE.Material): void {
    if (!('color' in mat)) return;
    const colored = mat as THREE.Material & { color: THREE.Color };
    if (this.manTintMats.some((e) => e.mat === colored)) return;
    this.manTintMats.push({ mat: colored, base: colored.color.clone() });
  }

  private clearManTintMats(): void {
    this.manTintMats.length = 0;
  }

  private setManSickTint(on: boolean): void {
    const sick = new THREE.Color(EMPTY_PLAY_SICK_SKIN);
    for (const entry of this.manTintMats) {
      if (on) entry.mat.color.copy(entry.base).lerp(sick, 0.7);
      else entry.mat.color.copy(entry.base);
    }
  }

  /** Jump the Play clock (and any timed poses) forward by {@link EMPTY_PLAY_SKIP_S}. */
  private skipEmptyPlayTime(realSeconds = EMPTY_PLAY_SKIP_S): void {
    if (this.emptyPlayTimePaused || realSeconds <= 0) return;
    this.emptyPlayGameHours += realSeconds / REAL_SECONDS_PER_GAME_HOUR;
    const alive = this.emptyPlayMan?.alive !== false;
    const sleeping =
      alive &&
      this.emptyPlayAnimKind === 'sleep' &&
      this.emptyPlayAnimRemainS > 0;
    if (alive) {
      this.tickEmptyPlayEnergy(realSeconds, sleeping ? 'sleep' : 'idle');
      this.tickEmptyPlayThirst(realSeconds, 'idle');
      this.tickEmptyPlayHunger(realSeconds, 'idle');
      this.tickEmptyPlaySick(realSeconds, sleeping);
    }
    if (alive && this.emptyPlayAnimRemainS > 0) {
      this.emptyPlayAnimRemainS = Math.max(0, this.emptyPlayAnimRemainS - realSeconds);
      if (this.emptyPlayAnimRemainS <= 0) {
        const kind = this.emptyPlayAnimKind;
        this.emptyPlayAnimKind = null;
        if (kind === 'sleep') this.wakeEmptyPlaySleep();
        else if (kind === 'pick') this.finishEmptyPlayPick();
        else if (kind === 'drink') this.finishEmptyPlayDrink();
        else if (kind === 'eat') this.finishEmptyPlayEat();
        else if (this.emptyPlayMan) {
          this.emptyPlayMan.action = 'idle';
        }
      }
    }
    this.updatePlayClockUi();
    this.updateEmptyPlayStatsUi();
    this.updateEmptyPlayDefaultActionsUi();
    this.updateEmptyPlayActionUi();
    this.bindEmptyPlayDayCycle();
    if (this.world) this.tickEmptyPlaySight(this.world);
  }

  private ensureEmptyPlayDistOverlay(): void {
    if (this.emptyPlayDistEl) return;
    const root = this.host.parentElement ?? this.host;
    const parent = root.querySelector('#play-sidebar') ?? root;
    const el = document.createElement('div');
    el.id = 'play-dist-debug';

    const live = document.createElement('div');
    live.className = 'play-dist-live';
    live.setAttribute('aria-live', 'polite');
    el.appendChild(live);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'play-dist-log-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.emptyPlayDistLogOpen = !this.emptyPlayDistLogOpen;
      this.syncEmptyPlayDistLogUi();
    });
    el.appendChild(toggle);

    const log = document.createElement('div');
    log.className = 'play-dist-log';
    log.hidden = true;
    el.appendChild(log);

    parent.appendChild(el);
    this.emptyPlayDistEl = el;
    this.emptyPlayDistLiveEl = live;
    this.emptyPlayDistLogToggle = toggle;
    this.emptyPlayDistLogEl = log;
    this.emptyPlayDistLogOpen = false;
    this.emptyPlayDistLog.length = 0;
    this.syncEmptyPlayDistLogUi();
  }

  private removeEmptyPlayDistOverlay(): void {
    this.emptyPlayDistEl?.remove();
    this.emptyPlayDistEl = null;
    this.emptyPlayDistLiveEl = null;
    this.emptyPlayDistLogToggle = null;
    this.emptyPlayDistLogEl = null;
    this.emptyPlayDistLogOpen = false;
    this.emptyPlayDistLog.length = 0;
    this.emptyPlayDistTiles = 0;
    this.emptyPlayDistMoveS = 0;
    this.emptyPlayDistIdleS = 0;
  }

  private pushEmptyPlayDistLogEntry(): void {
    if (!this.emptyPlayShowDevTools) return;
    if (this.emptyPlayDistTiles < 1e-3 && this.emptyPlayDistMoveS < 1e-3) return;
    this.emptyPlayDistLog.unshift({
      tiles: this.emptyPlayDistTiles,
      meters: this.emptyPlayDistTiles * TILE_METERS,
      secs: this.emptyPlayDistMoveS,
    });
    if (this.emptyPlayDistLog.length > EMPTY_PLAY_DIST_LOG_MAX) {
      this.emptyPlayDistLog.length = EMPTY_PLAY_DIST_LOG_MAX;
    }
    this.syncEmptyPlayDistLogUi();
  }

  private syncEmptyPlayDistLogUi(): void {
    const toggle = this.emptyPlayDistLogToggle;
    const log = this.emptyPlayDistLogEl;
    if (!toggle || !log) return;
    const n = this.emptyPlayDistLog.length;
    const open = this.emptyPlayDistLogOpen;
    toggle.textContent = `${open ? '▾' : '▸'} Log (${n})`;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    log.hidden = !open;
    if (!open) return;
    if (n === 0) {
      log.textContent = 'No bouts yet';
      return;
    }
    log.textContent = this.emptyPlayDistLog
      .map(
        (e, i) =>
          `${i + 1}. ${e.tiles.toFixed(2)} t · ${e.meters.toFixed(2)} m · ${e.secs.toFixed(2)} s`,
      )
      .join('\n');
  }

  private updateEmptyPlayDistOverlay(): void {
    if (!this.emptyPlayShowDevTools) return;
    const live = this.emptyPlayDistLiveEl;
    if (!live) return;
    const tiles = this.emptyPlayDistTiles;
    const meters = tiles * TILE_METERS;
    const secs = this.emptyPlayDistMoveS;
    const fps = this.getStats().fps;
    live.textContent =
      `${fps > 0 ? fps.toFixed(0) : '—'} fps · ${this.backendLabel}\n` +
      `Distance travelled\n` +
      `${tiles.toFixed(2)} tiles · ${meters.toFixed(2)} m\n` +
      `Duration ${secs.toFixed(2)} s`;
  }

  private applyEmptyPlayDevToolsVisibility(): void {
    if (!this.emptyPlay) {
      this.removeEmptyPlayDistOverlay();
      return;
    }
    if (this.emptyPlayShowDevTools) {
      this.ensureEmptyPlayDistOverlay();
      this.updateEmptyPlayDistOverlay();
      return;
    }
    this.removeEmptyPlayDistOverlay();
  }

  private setEmptyPlayShowDevTools(on: boolean): void {
    this.emptyPlayShowDevTools = on;
    savePlaySettings({ showDevTools: on });
    this.applyEmptyPlayDevToolsVisibility();
    this.syncEmptyPlaySettingsUi();
  }

  /** Apply Show dev tools from the main-menu Options panel. */
  setShowDevTools(on: boolean): void {
    this.setEmptyPlayShowDevTools(on);
  }

  private ensureEmptyPlayActionUi(): void {
    if (this.emptyPlayActionEl) return;
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-action-bar';
    el.hidden = true;

    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'play-action-btn';
    const pickMark = document.createElement('span');
    pickMark.className = 'play-action-mark';
    pickMark.setAttribute('aria-hidden', 'true');
    const pickLabel = document.createElement('span');
    pickLabel.className = 'play-action-label';
    pickLabel.textContent = 'Pick';
    const pickLoader = document.createElement('span');
    pickLoader.className = 'play-action-loader';
    pickLoader.setAttribute('aria-hidden', 'true');
    pickBtn.append(pickMark, pickLabel, pickLoader);
    pickBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.triggerEmptyPlayPick();
    });

    const drinkBtn = document.createElement('button');
    drinkBtn.type = 'button';
    drinkBtn.className = 'play-action-btn';
    const drinkMark = document.createElement('span');
    drinkMark.className = 'play-action-mark';
    drinkMark.setAttribute('aria-hidden', 'true');
    const drinkLabel = document.createElement('span');
    drinkLabel.className = 'play-action-label';
    drinkLabel.textContent = 'Drink';
    const drinkLoader = document.createElement('span');
    drinkLoader.className = 'play-action-loader';
    drinkLoader.setAttribute('aria-hidden', 'true');
    drinkBtn.append(drinkMark, drinkLabel, drinkLoader);
    drinkBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.triggerEmptyPlayDrink();
    });

    el.append(pickBtn, drinkBtn);
    parent.appendChild(el);
    this.emptyPlayActionEl = el;
    this.emptyPlayPickBtn = pickBtn;
    this.emptyPlayPickLabel = pickLabel;
    this.emptyPlayDrinkBtn = drinkBtn;
    this.emptyPlayDrinkLabel = drinkLabel;
  }

  private removeEmptyPlayActionUi(): void {
    this.emptyPlayActionEl?.remove();
    this.emptyPlayActionEl = null;
    this.emptyPlayPickBtn = null;
    this.emptyPlayPickLabel = null;
    this.emptyPlayDrinkBtn = null;
    this.emptyPlayDrinkLabel = null;
  }

  private emptyPlayIsBusy(): boolean {
    if (this.emptyPlayMan && !this.emptyPlayMan.alive) return true;
    if (this.emptyPlayAnimKind === 'sleep') return true;
    return this.emptyPlayAnimRemainS > 0;
  }

  private updateEmptyPlayActionUi(): void {
    const el = this.emptyPlayActionEl;
    const pickBtn = this.emptyPlayPickBtn;
    const pickLabel = this.emptyPlayPickLabel;
    const drinkBtn = this.emptyPlayDrinkBtn;
    const drinkLabel = this.emptyPlayDrinkLabel;
    if (!el || !pickBtn || !pickLabel || !drinkBtn || !drinkLabel) return;
    const picking = this.emptyPlayAnimKind === 'pick' && this.emptyPlayAnimRemainS > 0;
    const drinking =
      this.emptyPlayAnimKind === 'drink' && this.emptyPlayAnimRemainS > 0;
    const busy = this.emptyPlayIsBusy();
    const nearBerry = this.emptyPlayNearBerry !== null;
    const nearWater = this.emptyPlayNearWater !== null;
    const world = this.world;
    const near = this.emptyPlayNearBerry;
    const stowId: EmptyPlayInvEntry['id'] | null =
      near && world
        ? world.get(near.x, near.y) === 'poisonBerry'
          ? 'red-berry'
          : 'berry'
        : null;
    const packFull = stowId ? !this.emptyPlayCanStow(stowId) : false;
    // Stay visible while an action loader runs in place.
    el.hidden = !nearBerry && !nearWater && !picking && !drinking;

    pickBtn.hidden = !nearBerry && !picking;
    pickBtn.disabled = busy || !nearBerry || packFull;
    pickBtn.classList.toggle('is-picking', picking);
    pickBtn.setAttribute('aria-busy', picking ? 'true' : 'false');
    pickLabel.textContent = picking ? 'Picking' : 'Pick';
    pickBtn.title = packFull && !busy ? 'Inventory full' : '';

    drinkBtn.hidden = !nearWater && !drinking;
    drinkBtn.disabled = busy || !nearWater;
    drinkBtn.classList.toggle('is-picking', drinking);
    drinkBtn.setAttribute('aria-busy', drinking ? 'true' : 'false');
    drinkLabel.textContent = drinking ? 'Drinking' : 'Drink';
    drinkBtn.title = 'Drink freshwater';
  }

  /** Format remaining sleep as m:ss (shown under needs bars). */
  private formatEmptyPlaySleepRemain(remainS: number): string {
    const sec = Math.max(0, Math.ceil(remainS));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  /** Always-on actions on the right (Sleep). */
  private ensureEmptyPlayDefaultActionsUi(): void {
    if (this.emptyPlayDefaultEl) return;
    const parent = this.host.parentElement ?? this.host;
    const el = document.createElement('div');
    el.id = 'play-default-actions';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'play-action-btn play-default-btn';
    const mark = document.createElement('span');
    mark.className = 'play-default-mark';
    mark.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'play-action-label';
    label.textContent = 'Sleep';
    const loader = document.createElement('span');
    loader.className = 'play-action-loader';
    loader.setAttribute('aria-hidden', 'true');
    btn.append(mark, label, loader);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleEmptyPlaySleep();
    });
    el.appendChild(btn);

    parent.appendChild(el);
    this.emptyPlayDefaultEl = el;
    this.emptyPlaySleepBtn = btn;
    this.emptyPlaySleepLabel = label;
  }

  private removeEmptyPlayDefaultActionsUi(): void {
    this.emptyPlayDefaultEl?.remove();
    this.emptyPlayDefaultEl = null;
    this.emptyPlaySleepBtn = null;
    this.emptyPlaySleepLabel = null;
  }

  private updateEmptyPlayDefaultActionsUi(): void {
    const btn = this.emptyPlaySleepBtn;
    const label = this.emptyPlaySleepLabel;
    if (!btn || !label) return;
    const dead = this.emptyPlayMan !== null && !this.emptyPlayMan.alive;
    const sleeping =
      this.emptyPlayAnimKind === 'sleep' && this.emptyPlayAnimRemainS > 0;
    const busyOther =
      this.emptyPlayAnimRemainS > 0 && this.emptyPlayAnimKind !== 'sleep';
    const total = this.emptyPlaySleepTotalS;
    const remain = this.emptyPlayAnimRemainS;
    const remainFrac =
      sleeping && total > 0 ? Math.min(1, Math.max(0, remain / total)) : 0;
    btn.disabled = dead || busyOther;
    btn.classList.toggle('is-sleeping', sleeping);
    btn.classList.toggle('is-picking', sleeping);
    btn.setAttribute('aria-busy', sleeping ? 'true' : 'false');
    btn.style.setProperty('--sleep-remain', remainFrac.toFixed(4));
    if (sleeping) {
      label.textContent = 'Wake';
      btn.title = 'Wake early';
    } else {
      label.textContent = 'Sleep';
      btn.title = 'Sleep for 8 hours (8 min)';
      btn.style.removeProperty('--sleep-remain');
    }
  }

  /** End sleep pose and return to idle (timer done or Wake click). */
  private wakeEmptyPlaySleep(): void {
    const man = this.emptyPlayMan;
    this.emptyPlayAnimKind = null;
    this.emptyPlayAnimRemainS = 0;
    this.emptyPlaySleepTotalS = 0;
    if (man) man.action = 'idle';
    const sleep = this.manActions.get('sleep');
    if (sleep) {
      sleep.timeScale = 1;
      sleep.fadeOut(0.25);
    }
    this.animKey = null;
    this.updateEmptyPlayDefaultActionsUi();
    this.updateEmptyPlayActionUi();
  }

  /** Toggle sleep / wake. Default nap is {@link EMPTY_PLAY_SLEEP_DURATION_S}. */
  private toggleEmptyPlaySleep(): void {
    const man = this.emptyPlayMan;
    if (!man || !man.alive) return;
    if (this.emptyPlayAnimKind === 'sleep') {
      this.wakeEmptyPlaySleep();
      return;
    }
    if (this.emptyPlayAnimRemainS > 0) return;

    this.emptyPlayAnimKind = 'sleep';
    this.emptyPlaySleepTotalS = EMPTY_PLAY_SLEEP_DURATION_S;
    this.emptyPlayAnimRemainS = EMPTY_PLAY_SLEEP_DURATION_S;
    this.emptyPlayPendingEmpty = null;
    man.action = 'sleep';
    man.moveT = 1;
    this.animKey = null;
    this.updateEmptyPlayDefaultActionsUi();
    this.updateEmptyPlayActionUi();
  }

  private ensureEmptyPlayInventoryUi(): void {
    if (this.emptyPlayInvRoot) return;
    const parent = this.host.parentElement ?? this.host;

    const root = document.createElement('div');
    root.id = 'play-inventory';

    const toolbar = document.createElement('div');
    toolbar.className = 'play-inv-toolbar';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'play-inv-toggle';
    toggle.title = 'Inventory';
    toggle.setAttribute('aria-label', 'Inventory');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', 'play-inv-panel');
    toggle.innerHTML =
      '<img class="play-inv-icon" src="/ui/bag_pack.png" alt="" draggable="false" />' +
      '<span class="play-inv-count">0</span>';
    toggle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.emptyPlayInvOpen = !this.emptyPlayInvOpen;
      this.syncPlayInventoryVisibility();
    });
    toolbar.appendChild(toggle);

    const panel = document.createElement('section');
    panel.id = 'play-inv-panel';
    panel.className = 'play-inv-panel inventory-frame';
    panel.setAttribute('aria-labelledby', 'play-inv-heading');
    panel.hidden = true;

    const header = document.createElement('div');
    header.className = 'play-inv-header';
    const heading = document.createElement('h2');
    heading.id = 'play-inv-heading';
    heading.className = 'play-inv-heading';
    heading.textContent = 'Inventory';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'play-inv-close';
    close.setAttribute('aria-label', 'Close inventory');
    close.addEventListener('click', () => {
      this.emptyPlayInvOpen = false;
      this.syncPlayInventoryVisibility();
      toggle.focus();
    });
    header.append(heading, close);

    const slots = document.createElement('ul');
    slots.className = 'play-inv-slots';
    slots.setAttribute('role', 'list');
    panel.append(header, slots);

    root.append(toolbar, panel);
    parent.appendChild(root);
    this.emptyPlayInvRoot = root;
    this.emptyPlayInvToggle = toggle;
    this.emptyPlayInvCount = toggle.querySelector('.play-inv-count');
    this.emptyPlayInvPanel = panel;
    this.emptyPlayInvSlots = slots;
    this.ensurePlayInvChatButton();
    this.ensurePlayInvWeatherButton();
  }

  private ensureEmptyPlayCornerUi(): void {
    if (this.emptyPlayCornerEl) return;
    const parent = this.host.parentElement ?? this.host;
    const corner = document.createElement('div');
    corner.id = 'play-corner';

    const settingsWrap = document.createElement('div');
    settingsWrap.className = 'play-settings-wrap';

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.id = 'play-settings';
    settingsBtn.className = 'play-corner-btn';
    settingsBtn.title = 'Settings';
    settingsBtn.setAttribute('aria-label', 'Settings');
    settingsBtn.setAttribute('aria-expanded', 'false');
    settingsBtn.setAttribute('aria-controls', 'play-settings-panel');
    settingsBtn.innerHTML =
      '<img class="play-settings-icon" src="/ui/settings.png" alt="" draggable="false" />';
    settingsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.emptyPlaySettingsOpen = !this.emptyPlaySettingsOpen;
      this.syncEmptyPlaySettingsUi();
    });

    const panel = document.createElement('nav');
    panel.id = 'play-settings-panel';
    panel.className = 'play-settings-panel';
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Settings');
    panel.innerHTML = `
      <p class="play-settings-heading">Settings</p>
      <label class="play-settings-row">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-mute />
        <span class="play-settings-label">Mute audio</span>
      </label>
      <label class="play-settings-row">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-devtools />
        <span class="play-settings-label">Show dev tools</span>
      </label>
      <p class="play-settings-heading play-settings-subhead">Graphics</p>
      <label class="play-settings-row is-quality">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-quality />
        <span class="play-settings-label">Quality</span>
      </label>
      <label class="play-settings-row">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-shadows />
        <span class="play-settings-label">Shadows</span>
      </label>
      <label class="play-settings-row">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-fog />
        <span class="play-settings-label">Fog</span>
      </label>
      <label class="play-settings-row">
        <span class="play-settings-mark" aria-hidden="true"></span>
        <input type="checkbox" data-play-settings-bloom />
        <span class="play-settings-label">Bloom</span>
      </label>
    `;
    const muteCheck = panel.querySelector(
      '[data-play-settings-mute]',
    ) as HTMLInputElement;
    const devCheck = panel.querySelector(
      '[data-play-settings-devtools]',
    ) as HTMLInputElement;
    const qualityCheck = panel.querySelector(
      '[data-play-settings-quality]',
    ) as HTMLInputElement;
    const shadowsCheck = panel.querySelector(
      '[data-play-settings-shadows]',
    ) as HTMLInputElement;
    const fogCheck = panel.querySelector(
      '[data-play-settings-fog]',
    ) as HTMLInputElement;
    const bloomCheck = panel.querySelector(
      '[data-play-settings-bloom]',
    ) as HTMLInputElement;
    muteCheck.checked = gameAudio.muted;
    muteCheck.addEventListener('change', () => {
      void gameAudio.unlock();
      unlockDialogueSpeech();
      gameAudio.setMuted(muteCheck.checked);
      this.updateEmptyPlayMuteUi();
      this.onMuteChange?.(muteCheck.checked);
      if (!muteCheck.checked) void gameAudio.playAudioOnCue();
    });
    devCheck.checked = this.emptyPlayShowDevTools;
    devCheck.addEventListener('change', () => {
      this.setEmptyPlayShowDevTools(devCheck.checked);
    });
    const storyPlay = this.storyPlay;
    if (storyPlay) {
      devCheck.closest('label')?.remove();
      panel.insertAdjacentHTML('beforeend', `
        <p class="play-settings-heading play-settings-subhead">Simulation</p>
        <label class="play-settings-row">
          <span class="play-settings-mark" aria-hidden="true"></span>
          <input type="checkbox" data-story-paused />
          <span>Pause</span>
        </label>
        <label class="play-settings-row">
          <select data-story-speed>
            <option value="1">1×</option>
            <option value="2">2×</option>
            <option value="4">4×</option>
            <option value="10">10×</option>
            <option value="50">50×</option>
            <option value="200">200×</option>
          </select>
          <span>Speed</span>
        </label>
        <button type="button" class="play-settings-row play-settings-exit">
          <span class="play-settings-mark" aria-hidden="true"></span>
          <span>Exit</span>
        </button>
      `);
      const paused = panel.querySelector<HTMLInputElement>('[data-story-paused]')!;
      const speed = panel.querySelector<HTMLSelectElement>('[data-story-speed]')!;
      paused.addEventListener('change', () => storyPlay.setPaused(paused.checked));
      speed.addEventListener('change', () => storyPlay.setSpeed(Number(speed.value)));
      panel.querySelector('.play-settings-exit')!.addEventListener('click', storyPlay.onExit);
    }
    const emitGraphics = (): void => {
      this.graphicsHandlers?.set({
        qualityHigh: qualityCheck.checked,
        shadows: shadowsCheck.checked,
        fog: fogCheck.checked,
        bloom: bloomCheck.checked,
      });
    };
    qualityCheck.addEventListener('change', emitGraphics);
    shadowsCheck.addEventListener('change', emitGraphics);
    fogCheck.addEventListener('change', emitGraphics);
    bloomCheck.addEventListener('change', emitGraphics);

    settingsWrap.append(settingsBtn, panel);

    const mute = document.createElement('button');
    mute.type = 'button';
    mute.id = 'play-mute';
    mute.className = 'play-corner-btn play-mute-btn';
    mute.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void gameAudio.unlock();
      unlockDialogueSpeech();
      const muted = gameAudio.toggleMute();
      this.updateEmptyPlayMuteUi();
      this.syncEmptyPlaySettingsUi();
      this.onMuteChange?.(muted);
      if (!muted) void gameAudio.playAudioOnCue();
    });

    corner.append(settingsWrap, mute);
    parent.appendChild(corner);
    this.emptyPlayCornerEl = corner;
    this.emptyPlaySettingsBtn = settingsBtn;
    this.emptyPlaySettingsPanel = panel;
    this.emptyPlayMuteBtn = mute;
    this.updateEmptyPlayMuteUi();
    this.syncEmptyPlaySettingsUi();

    if (!this.emptyPlaySettingsDocClose) {
      this.emptyPlaySettingsDocClose = (e: PointerEvent) => {
        if (!this.emptyPlaySettingsOpen) return;
        const t = e.target as Node | null;
        if (settingsWrap.contains(t)) return;
        this.emptyPlaySettingsOpen = false;
        this.syncEmptyPlaySettingsUi();
      };
      document.addEventListener('pointerdown', this.emptyPlaySettingsDocClose);
    }
  }

  private removeEmptyPlayCornerUi(): void {
    if (this.emptyPlaySettingsDocClose) {
      document.removeEventListener('pointerdown', this.emptyPlaySettingsDocClose);
      this.emptyPlaySettingsDocClose = null;
    }
    const app = this.host.closest('#app') ?? this.host.parentElement;
    app?.classList.remove('app-settings');
    this.emptyPlayCornerEl?.remove();
    this.emptyPlayCornerEl = null;
    this.emptyPlayMuteBtn = null;
    this.emptyPlaySettingsBtn = null;
    this.emptyPlaySettingsPanel = null;
    this.emptyPlaySettingsOpen = false;
  }

  private syncEmptyPlaySettingsUi(): void {
    const btn = this.emptyPlaySettingsBtn;
    const panel = this.emptyPlaySettingsPanel;
    if (!btn || !panel) return;
    const open = this.emptyPlaySettingsOpen;
    btn.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    panel.hidden = !open;
    // Hide the rest of the Play HUD while Settings is open (same idea as Esc).
    const app = this.host.closest('#app') ?? this.host.parentElement;
    app?.classList.toggle('app-settings', open);
    const muteCheck = panel.querySelector(
      '[data-play-settings-mute]',
    ) as HTMLInputElement | null;
    const devCheck = panel.querySelector(
      '[data-play-settings-devtools]',
    ) as HTMLInputElement | null;
    if (muteCheck) muteCheck.checked = gameAudio.muted;
    if (devCheck) devCheck.checked = this.emptyPlayShowDevTools;
    this.syncStoryControls();
    const g = this.graphicsHandlers?.get();
    if (g) {
      const qualityCheck = panel.querySelector(
        '[data-play-settings-quality]',
      ) as HTMLInputElement | null;
      const shadowsCheck = panel.querySelector(
        '[data-play-settings-shadows]',
      ) as HTMLInputElement | null;
      const fogCheck = panel.querySelector(
        '[data-play-settings-fog]',
      ) as HTMLInputElement | null;
      const bloomCheck = panel.querySelector(
        '[data-play-settings-bloom]',
      ) as HTMLInputElement | null;
      if (qualityCheck) qualityCheck.checked = g.qualityHigh;
      if (shadowsCheck) shadowsCheck.checked = g.shadows;
      if (fogCheck) fogCheck.checked = g.fog;
      if (bloomCheck) bloomCheck.checked = g.bloom;
    }
  }

  syncStoryControls(): void {
    const panel = this.emptyPlaySettingsPanel;
    if (!panel || !this.storyPlay) return;
    panel.querySelector<HTMLInputElement>('[data-story-paused]')!.checked =
      this.storyPlay.isPaused();
    const speed = this.storyPlay.getSpeed();
    const speeds = panel.querySelector<HTMLSelectElement>('[data-story-speed]')!;
    speeds.querySelector('[data-story-custom-speed]')?.remove();
    speeds.value = String(speed);
    if (speeds.selectedIndex === -1) {
      const option = new Option(`${speed}×`, String(speed), false, true);
      option.dataset.storyCustomSpeed = '';
      speeds.add(option);
    }
  }

  private removeEmptyPlayInventoryUi(): void {
    this.emptyPlayInvRoot?.remove();
    this.emptyPlayInvRoot = null;
    this.emptyPlayInvToggle = null;
    this.emptyPlayInvCount = null;
    this.emptyPlayInvPanel = null;
    this.emptyPlayInvSlots = null;
    this.emptyPlayInvOpen = false;
  }

  private updateEmptyPlayMuteUi(): void {
    const btn = this.emptyPlayMuteBtn;
    if (!btn) return;
    const muted = gameAudio.muted;
    btn.classList.toggle('is-muted', muted);
    btn.title = muted ? 'Unmute (M)' : 'Mute (M)';
    btn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    const src = muted ? '/ui/mute_on.png' : '/ui/mute_off.png';
    let img = btn.querySelector('img.play-mute-icon') as HTMLImageElement | null;
    if (!img) {
      btn.replaceChildren();
      img = document.createElement('img');
      img.className = 'play-mute-icon';
      img.alt = '';
      img.draggable = false;
      btn.appendChild(img);
    }
    img.src = src;
  }

  private syncPlayInventoryVisibility(): void {
    const toggle = this.emptyPlayInvToggle;
    const panel = this.emptyPlayInvPanel;
    if (!toggle || !panel) return;
    toggle.setAttribute('aria-expanded', this.emptyPlayInvOpen ? 'true' : 'false');
    toggle.classList.toggle('is-open', this.emptyPlayInvOpen);
    panel.hidden = !this.emptyPlayInvOpen;
  }

  private updatePlayInventoryUi(storyInventory?: readonly ItemId[]): void {
    const countEl = this.emptyPlayInvCount;
    const slots = this.emptyPlayInvSlots;
    if (!countEl || !slots) return;

    const n = storyInventory?.length ?? this.emptyPlayInventory.length;
    countEl.textContent = String(n);
    countEl.hidden = n === 0;
    this.syncPlayInventoryVisibility();

    const focusedSlot = slots.querySelector<HTMLLIElement>('li:focus-within');
    const focusedIndex = focusedSlot ? Array.from(slots.children).indexOf(focusedSlot) : -1;
    slots.replaceChildren();
    const capacity = storyInventory ? INVENTORY_SIZE : EMPTY_PLAY_INVENTORY_SIZE;
    for (let i = 0; i < capacity; i++) {
      const li = document.createElement('li');
      const entry = storyInventory ? undefined : this.emptyPlayInventory[i];
      const storyItem = storyInventory?.[i];
      const item = storyItem ? { id: storyItem, label: ITEM_LABELS[storyItem] } : entry;
      slots.appendChild(li);
      if (!item) {
        li.setAttribute('aria-label', 'Empty slot');
        continue;
      }

      li.dataset.item = item.id;
      li.tabIndex = 0;
      li.addEventListener('click', (e) => {
        if (!(e.target instanceof HTMLButtonElement)) li.focus();
      });
      const name = document.createElement('span');
      name.className = 'play-inv-name';
      name.textContent = item.label;
      li.append(createFindingIcon(item.id, 48), name);
      if (entry) {
        const qty = document.createElement('span');
        qty.className = 'play-inv-qty';
        qty.textContent = String(entry.count);
        li.appendChild(qty);
      }

      const tooltip = document.createElement('div');
      tooltip.className = 'play-inv-tooltip';
      const details = document.createElement('span');
      details.setAttribute('aria-hidden', 'true');
      details.textContent = entry ? `${item.label} ×${entry.count}` : item.label;
      tooltip.appendChild(details);
      if (entry) {
        const actions = document.createElement('div');
        actions.className = 'play-inv-actions';
        const eat = document.createElement('button');
        eat.type = 'button';
        eat.textContent = 'Eat';
        eat.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.emptyPlayEatAt(i);
        });
        const drop = document.createElement('button');
        drop.type = 'button';
        drop.textContent = 'Drop';
        drop.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.emptyPlayDropAt(i);
        });
        actions.append(eat, drop);
        tooltip.appendChild(actions);
      }
      li.appendChild(tooltip);
    }

    if (focusedSlot && this.emptyPlayInvOpen) {
      const replacement = slots.querySelector<HTMLLIElement>(`li:nth-child(${focusedIndex + 1})`);
      if (replacement && replacement.dataset.item === focusedSlot.dataset.item) {
        replacement.focus();
      } else {
        this.emptyPlayInvPanel?.querySelector<HTMLButtonElement>('.play-inv-close')?.focus();
      }
    }
  }

  private emptyPlayEatAt(index: number): void {
    const man = this.emptyPlayMan;
    if (!man || !man.alive || this.emptyPlayIsBusy()) return;
    const entry = this.emptyPlayInventory[index];
    if (!entry) return;
    const eatId = entry.id;
    if (!this.emptyPlayConsumeBerryYield(index)) return;
    this.updatePlayInventoryUi();
    unlockDialogueSpeech();
    // Speak + toast on the click (gesture); sickness stats still apply when the clip ends.
    if (eatId === 'red-berry') {
      this.showEmptyPlayToast(
        EMPTY_PLAY_POISON_TOASTS[
          Math.floor(Math.random() * EMPTY_PLAY_POISON_TOASTS.length)
        ]!,
      );
    }

    const eat = this.manActions.get('eat');
    const clipDur = eat?.getClip().duration ?? EMPTY_PLAY_EAT_DURATION_S;
    this.emptyPlayAnimRemainS = EMPTY_PLAY_EAT_DURATION_S;
    this.emptyPlayAnimKind = 'eat';
    this.emptyPlayPendingEmpty = null;
    this.emptyPlayPendingEat = eatId;
    man.action = 'eat';
    man.moveT = 1;
    if (eat) {
      eat.reset();
      eat.timeScale = clipDur / EMPTY_PLAY_EAT_DURATION_S;
      eat.setEffectiveWeight(1);
      eat.play();
    }
    this.animKey = null;
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  /** After eat clip: blue berry fills hunger; red berry poisons. */
  private finishEmptyPlayEat(): void {
    const eat = this.manActions.get('eat');
    if (eat) eat.timeScale = 1;
    this.emptyPlayAnimKind = null;
    const id = this.emptyPlayPendingEat;
    this.emptyPlayPendingEat = null;
    if (this.emptyPlayMan) this.emptyPlayMan.action = 'idle';
    if (!id || !this.emptyPlayMan?.alive) {
      this.updateEmptyPlayActionUi();
      this.updateEmptyPlayDefaultActionsUi();
      return;
    }
    if (id === 'berry') {
      this.emptyPlayHunger = Math.max(
        0,
        this.emptyPlayHunger - EMPTY_PLAY_BERRY_HUNGER_RELIEF,
      );
    } else if (id === 'red-berry') {
      this.emptyPlayEnergy = Math.max(
        0,
        this.emptyPlayEnergy - EMPTY_PLAY_POISON_ENERGY_DRAIN,
      );
      this.emptyPlayThirst = Math.min(
        EMPTY_PLAY_THIRST_MAX,
        this.emptyPlayThirst + EMPTY_PLAY_POISON_THIRST_HIT,
      );
      this.startEmptyPlaySick({ announce: false });
      if (this.emptyPlayThirst >= EMPTY_PLAY_THIRST_MAX) {
        this.killEmptyPlay('thirst');
        return;
      }
    }
    this.updateEmptyPlayStatsUi();
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  private emptyPlayDropAt(index: number): void {
    if (this.emptyPlayIsBusy()) return;
    if (!this.emptyPlayConsumeBerryYield(index)) return;
    this.updatePlayInventoryUi();
    this.updateEmptyPlayActionUi();
  }

  /** Start the pick clip while next to a berry bush. */
  private triggerEmptyPlayPick(): void {
    const bush = this.emptyPlayNearBerry;
    const man = this.emptyPlayMan;
    const world = this.world;
    if (!bush || !man || !world || this.emptyPlayIsBusy()) return;
    if (this.emptyPlayBushRemaining(bush.x, bush.y) < EMPTY_PLAY_PICK_YIELD) {
      return;
    }
    const red = world.get(bush.x, bush.y) === 'poisonBerry';
    const stowId: EmptyPlayInvEntry['id'] = red ? 'red-berry' : 'berry';
    if (!this.emptyPlayCanStow(stowId)) return;

    const pick = this.manActions.get('pick');
    const clipDur = pick?.getClip().duration ?? EMPTY_PLAY_PICK_DURATION_S;
    this.emptyPlayAnimRemainS = EMPTY_PLAY_PICK_DURATION_S;
    this.emptyPlayAnimKind = 'pick';
    this.emptyPlayPendingEmpty = { x: bush.x, y: bush.y };
    man.action = 'gather';
    man.moveT = 1;
    // Face the bush.
    const dx = bush.x + 0.5 - (this.emptyPlayTileX + 0.5);
    const dz = bush.y + 0.5 - (this.emptyPlayTileY + 0.5);
    if (dx * dx + dz * dz > 1e-6) {
      this.emptyPlayYaw = Math.atan2(dx, dz);
    }
    // Restart pick from the beginning; pace clip to the 2s hold.
    if (pick) {
      pick.reset();
      pick.timeScale = clipDur / EMPTY_PLAY_PICK_DURATION_S;
      pick.setEffectiveWeight(1);
      pick.play();
    }
    this.animKey = null;
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  /** Start the drink clip while next to freshwater. */
  private triggerEmptyPlayDrink(): void {
    const water = this.emptyPlayNearWater;
    const man = this.emptyPlayMan;
    if (!water || !man || this.emptyPlayIsBusy()) return;

    const drink = this.manActions.get('drink');
    const clipDur = drink?.getClip().duration ?? EMPTY_PLAY_DRINK_DURATION_S;
    this.emptyPlayAnimRemainS = EMPTY_PLAY_DRINK_DURATION_S;
    this.emptyPlayAnimKind = 'drink';
    this.emptyPlayPendingEmpty = null;
    man.action = 'drink';
    man.moveT = 1;
    const dx = water.x + 0.5 - (this.emptyPlayTileX + 0.5);
    const dz = water.y + 0.5 - (this.emptyPlayTileY + 0.5);
    if (dx * dx + dz * dz > 1e-6) {
      this.emptyPlayYaw = Math.atan2(dx, dz);
    }
    if (drink) {
      drink.reset();
      drink.timeScale = clipDur / EMPTY_PLAY_DRINK_DURATION_S;
      drink.setEffectiveWeight(1);
      drink.play();
    }
    this.animKey = null;
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  /** After the drink clip: clear thirst (Adventure drinkRelief). */
  private finishEmptyPlayDrink(): void {
    const drink = this.manActions.get('drink');
    if (drink) drink.timeScale = 1;
    this.emptyPlayAnimKind = null;
    this.emptyPlayThirst = 0;
    if (this.emptyPlayMan) this.emptyPlayMan.action = 'idle';
    this.updateEmptyPlayStatsUi();
    this.updateEmptyPlayActionUi();
    this.updateEmptyPlayDefaultActionsUi();
  }

  /** After the pick clip: take 5 berries; empty bush mesh only when stock hits 0. */
  private finishEmptyPlayPick(): void {
    const bush = this.emptyPlayPendingEmpty;
    const world = this.world;
    this.emptyPlayPendingEmpty = null;
    const pick = this.manActions.get('pick');
    if (pick) pick.timeScale = 1;
    this.emptyPlayAnimKind = null;
    if (!bush || !world) return;

    const key = this.emptyPlayBushKey(bush.x, bush.y);
    const left = this.emptyPlayBushRemaining(bush.x, bush.y);
    if (left < EMPTY_PLAY_PICK_YIELD) return;

    const tile = world.get(bush.x, bush.y);
    const red = tile === 'poisonBerry';
    const stowId: EmptyPlayInvEntry['id'] = red ? 'red-berry' : 'berry';
    if (!this.emptyPlayCanStow(stowId)) return;

    const next = left - EMPTY_PLAY_PICK_YIELD;
    if (next > 0) this.emptyPlayBushStock.set(key, next);
    else {
      this.emptyPlayBushStock.delete(key);
      world.pickBerries(bush.x, bush.y);
      this.env.refreshProps();
    }

    this.emptyPlayAddBerryYield(stowId, red ? 'red berry' : 'berry');
    this.updatePlayInventoryUi();
    this.emptyPlayNearBerry = this.findEmptyPlayNearBerry();
    this.updateEmptyPlayActionUi();
  }

  /** Nearest berry bush with ≥1 Pick yield left, or null. */
  private findEmptyPlayNearBerry(): { x: number; y: number } | null {
    const world = this.world;
    if (!world) return null;
    const cx = this.emptyPlayTileX;
    const cy = this.emptyPlayTileY;
    const r = EMPTY_PLAY_PICK_RANGE;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(world.size - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(world.size - 1, Math.ceil(cy + r));
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!world.isVisible(x, y)) continue;
        if (!isBerryTile(world.get(x, y))) continue;
        if (this.emptyPlayBushRemaining(x, y) < EMPTY_PLAY_PICK_YIELD) continue;
        const d = Math.hypot(x + 0.5 - (cx + 0.5), y + 0.5 - (cy + 0.5));
        if (d > r || d >= bestD) continue;
        bestD = d;
        best = { x, y };
      }
    }
    return best;
  }

  /** Nearest freshwater tile in drink range (stand on the bank), or null. */
  private findEmptyPlayNearWater(): { x: number; y: number } | null {
    const world = this.world;
    if (!world) return null;
    const cx = this.emptyPlayTileX;
    const cy = this.emptyPlayTileY;
    const r = EMPTY_PLAY_DRINK_RANGE;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(world.size - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(world.size - 1, Math.ceil(cy + r));
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!world.isVisible(x, y)) continue;
        if (world.get(x, y) !== 'freshwater') continue;
        const d = Math.hypot(x + 0.5 - (cx + 0.5), y + 0.5 - (cy + 0.5));
        if (d > r || d >= bestD) continue;
        bestD = d;
        best = { x, y };
      }
    }
    return best;
  }

  isEmptyPlay(): boolean {
    return this.emptyPlay;
  }

  getEmptyPlayGameHours(): number {
    return this.emptyPlayGameHours;
  }

  getEmptyPlayAudioOrigin(): { world: World; x: number; y: number } | null {
    return this.emptyPlay && this.world
      ? { world: this.world, x: Math.round(this.emptyPlayTileX), y: Math.round(this.emptyPlayTileY) }
      : null;
  }

  getWorldSeed(): number | undefined {
    return this.world?.seed;
  }

  /** Freeze Empty Play time while the Esc exit panel is open. */
  setEmptyPlayTimePaused(on: boolean): void {
    this.emptyPlayTimePaused = on;
  }

  /**
   * Empty Play map hover text for a tile (e.g. `Blue berry (15)`), or null
   * when there is nothing labeled there.
   */
  getEmptyPlayHoverLabel(tileX: number, tileY: number): string | null {
    if (!this.emptyPlay || !this.world) return null;
    if (!this.world.inBounds(tileX, tileY)) return null;
    // Logical sight: only label tiles currently in LOS.
    if (!this.world.isVisible(tileX, tileY)) return null;
    const type = this.world.get(tileX, tileY);
    if (type === 'freshwater') return 'Fresh water';
    if (!isBerryTile(type)) return null;
    const count = this.emptyPlayBushRemaining(tileX, tileY);
    if (type === 'poisonBerry') return `Red berry (${count})`;
    return `Blue berry (${count})`;
  }

  /** WASD + right-click move-to on the meadow (no Adventure sim). */
  private syncEmptyPlay(dt: number, extras?: EnvSyncExtras): void {
    const world = this.world;
    const man = this.emptyPlayMan;
    if (!world || !man) return;

    const safeDt = Math.max(0, dt);
    // Gameplay time freezes while the Esc exit panel is open.
    const gameplayDt = this.emptyPlayTimePaused ? 0 : safeDt;
    // 1 real minute = 1 game hour (same as Adventure).
    this.emptyPlayGameHours += gameplayDt / REAL_SECONDS_PER_GAME_HOUR;
    this.updatePlayClockUi();
    // Keep day-cycle live so View freeze / presets cannot pin the sun.
    this.bindEmptyPlayDayCycle();

    const dead = !man.alive;
    let busy = this.emptyPlayIsBusy();
    if (!dead && this.emptyPlayAnimRemainS > 0) {
      this.emptyPlayAnimRemainS = Math.max(0, this.emptyPlayAnimRemainS - gameplayDt);
      if (this.emptyPlayAnimRemainS <= 0) {
        const kind = this.emptyPlayAnimKind;
        this.emptyPlayAnimKind = null;
        man.action = 'idle';
        busy = false;
        if (kind === 'sleep') {
          this.wakeEmptyPlaySleep();
        } else if (kind === 'pick') {
          this.finishEmptyPlayPick();
          this.updateEmptyPlayDefaultActionsUi();
        } else if (kind === 'drink') {
          this.finishEmptyPlayDrink();
        } else if (kind === 'eat') {
          this.finishEmptyPlayEat();
        } else {
          this.updateEmptyPlayDefaultActionsUi();
        }
      } else if (this.emptyPlayAnimKind === 'sleep') {
        man.action = 'sleep';
        this.updateEmptyPlayDefaultActionsUi();
      } else if (this.emptyPlayAnimKind === 'pick') {
        man.action = 'gather';
      } else if (this.emptyPlayAnimKind === 'drink') {
        man.action = 'drink';
      } else if (this.emptyPlayAnimKind === 'eat') {
        man.action = 'eat';
      }
    }

    this.cam.camera.getWorldDirection(this.emptyPlayFwd);
    this.emptyPlayFwd.y = 0;
    if (this.emptyPlayFwd.lengthSq() < 1e-8) {
      this.emptyPlayFwd.set(0, 0, -1);
    } else {
      this.emptyPlayFwd.normalize();
    }
    this.emptyPlayRight.crossVectors(this.emptyPlayFwd, this.emptyPlayUp).normalize();

    this.emptyPlayDir.set(0, 0, 0);
    this.emptyPlayDir.addScaledVector(this.emptyPlayFwd, this.emptyPlayInputZ);
    this.emptyPlayDir.addScaledVector(this.emptyPlayRight, this.emptyPlayInputX);
    const hasStick = this.emptyPlayDir.lengthSq() > 1e-6;
    // Click-to-move when no WASD stick (WASD already clears the target).
    if (!hasStick && this.emptyPlayMoveTarget) {
      const dx = this.emptyPlayMoveTarget.x - this.emptyPlayTileX;
      const dy = this.emptyPlayMoveTarget.y - this.emptyPlayTileY;
      const dist = Math.hypot(dx, dy);
      if (dist <= 0.18) {
        this.emptyPlayMoveTarget = null;
      } else {
        // World XZ: tile X → +X, tile Y → +Z (same as man pose).
        this.emptyPlayDir.set(dx / dist, 0, dy / dist);
      }
    }
    const hasInput = this.emptyPlayDir.lengthSq() > 1e-6;
    const canMove = !dead && !busy && this.canTravelInForcedAnimation && this.emptyPlayEnergy > 0;
    const wantMove = canMove && hasInput;
    if (wantMove) this.emptyPlayDir.normalize();
    if (dead || busy) this.emptyPlayMoveTarget = null;

    // Sprint: Shift+WASD, or double right-click path. Blocked while sick.
    const sick = this.emptyPlayIsSick();
    const clickSprint =
      !hasStick && !!this.emptyPlayMoveTarget?.sprint && wantMove;
    const sprinting =
      wantMove && !sick && (this.emptyPlaySprint || clickSprint);
    const animRate = sprinting
      ? RUN_TILES_PER_SEC * 1.35
      : WALK_TILES_PER_SEC;
    const rate =
      sprinting || !sick
        ? animRate
        : WALK_TILES_PER_SEC * EMPTY_PLAY_SICK_WALK_FACTOR;
    const step = rate * gameplayDt;
    if (wantMove) {
      const nextX = this.emptyPlayTileX + this.emptyPlayDir.x * step;
      const nextY = this.emptyPlayTileY + this.emptyPlayDir.z * step;
      const margin = 0.55;
      const max = world.size - 1.55;
      const clampedX = Math.max(margin, Math.min(max, nextX));
      const clampedY = Math.max(margin, Math.min(max, nextY));
      // Positions are measured from tile centres, so boundaries sit at half tiles.
      const tileX = Math.round(this.emptyPlayTileX);
      const tileY = Math.round(this.emptyPlayTileY);
      const nextTileX = Math.round(clampedX);
      const nextTileY = Math.round(clampedY);
      if (world.isWalkable(nextTileX, nextTileY)) {
        this.emptyPlayTileX = clampedX;
        this.emptyPlayTileY = clampedY;
      } else if (world.isWalkable(nextTileX, tileY)) {
        this.emptyPlayTileX = clampedX;
      } else if (world.isWalkable(tileX, nextTileY)) {
        this.emptyPlayTileY = clampedY;
      }
      this.emptyPlayYaw = Math.atan2(this.emptyPlayDir.x, this.emptyPlayDir.z);
    }

    if (!dead) {
      // Calendar energy: sleep refills; awake drains (idle / walk×3 / run×8).
      const sleeping =
        this.emptyPlayAnimKind === 'sleep' && this.emptyPlayAnimRemainS > 0;
      const energyMode = sleeping
        ? 'sleep'
        : sprinting
          ? 'run'
          : wantMove
            ? 'walk'
            : 'idle';
      this.tickEmptyPlayEnergy(gameplayDt, energyMode);
      // Thirst / hunger rise awake and asleep; activity burns more.
      const needMode = sprinting ? 'run' : wantMove ? 'walk' : 'idle';
      this.tickEmptyPlayThirst(gameplayDt, needMode);
      this.tickEmptyPlayHunger(gameplayDt, needMode);
      this.tickEmptyPlaySick(gameplayDt, energyMode === 'sleep');
    }
    this.updateEmptyPlayStatsUi();
    this.updateEmptyPlaySickIconUi();

    const movedTiles = Math.hypot(
      this.emptyPlayTileX - this.emptyPlayDistTrackX,
      this.emptyPlayTileY - this.emptyPlayDistTrackY,
    );
    this.emptyPlayDistTrackX = this.emptyPlayTileX;
    this.emptyPlayDistTrackY = this.emptyPlayTileY;
    if (wantMove) {
      this.emptyPlayDistIdleS = 0;
      this.emptyPlayDistMoveS += gameplayDt;
      if (movedTiles > 1e-6) this.emptyPlayDistTiles += movedTiles;
    } else {
      this.emptyPlayDistIdleS += gameplayDt;
      if (this.emptyPlayDistIdleS >= EMPTY_PLAY_DIST_RESET_S) {
        this.pushEmptyPlayDistLogEntry();
        this.emptyPlayDistTiles = 0;
        this.emptyPlayDistMoveS = 0;
        this.emptyPlayDistIdleS = 0;
      }
    }
    this.updateEmptyPlayDistOverlay();

    if (!dead) {
      this.emptyPlayNearBerry = this.findEmptyPlayNearBerry();
      this.emptyPlayNearWater = this.findEmptyPlayNearWater();
    } else {
      this.emptyPlayNearBerry = null;
      this.emptyPlayNearWater = null;
    }
    this.updateEmptyPlayActionUi();

    man.x = Math.round(this.emptyPlayTileX);
    man.y = Math.round(this.emptyPlayTileY);
    man.fromX = man.x;
    man.fromY = man.y;
    man.moveT = wantMove ? 0.5 : 1;
    // Drive `man.isSick` so resolveManAnimKey can pick sickWalk.
    man.sickRemainingHours = this.emptyPlaySickRemainS > 0 ? 1 : 0;
    if (dead) {
      man.action = 'dead';
    } else if (!busy) {
      man.action = wantMove ? 'walk' : 'idle';
    }

    this.manCtrl.setPose(
      this.emptyPlayTileX,
      this.emptyPlayTileY,
      this.emptyPlayYaw,
      (x, z) => this.env.sampleSurfaceY(x, z),
    );
    this.displayReady = true;
    // Pace the clip from full walk/run rate so sickness doesn't slow the anim.
    const locoSpeed = wantMove ? animRate : 0;
    const manFeet = this.manCtrl.feetWorld;
    // `scared` selects the run clip in resolveManAnimKey (same as fright sprint).
    this.applyManAnim(man, locoSpeed, sprinting, !wantMove, gameplayDt, movedTiles > 1e-6);
    this.mixer?.update(gameplayDt);
    this.manCtrl.endFrame(gameplayDt);
    this.animateLowPoly(locoSpeed > 0.05, gameplayDt);

    if (this.hasPrevFeet && gameplayDt > 1e-4) {
      this.rawVel.set(
        (manFeet.x - this.prevFeet.x) / gameplayDt,
        0,
        (manFeet.z - this.prevFeet.z) / gameplayDt,
      );
    } else {
      this.rawVel.set(0, 0, 0);
    }
    const speed = this.rawVel.length();
    if (speed > MAX_MAN_SPEED) this.rawVel.multiplyScalar(MAX_MAN_SPEED / speed);
    this.manVel.lerp(this.rawVel, 1 - Math.exp(-14 * Math.max(0, gameplayDt)));
    this.prevFeet.copy(manFeet);
    this.hasPrevFeet = true;

    this.manFocus.set(manFeet.x, manFeet.y + 0.7, manFeet.z);
    this.cam.update(this.manFocus, safeDt);
    this.updateViewRadius();
    this.env.setDofStrength(this.cam.dofStrength);
    this._dofFocus.copy(this.cam.focus);
    this._dofFocus.project(this.cam.camera);
    this.env.setDofCenter(this._dofFocus.y * 0.5 + 0.5);
    const playExtras: EnvSyncExtras = {
      ...extras,
      gameHours: this.emptyPlayGameHours,
      forceDayCycle: true,
    };
    this.env.sync(manFeet, this.manVel, this.cam.focus, safeDt, false, playExtras);

    const cycles = this.env.ctx.dayCycles;
    if (cycles) this.amb.color.copy(cycles.lightColor);
    // After day-cycle sync so nightness shrinks logical sight at night.
    this.tickEmptyPlaySight(world);

    this.winTime += safeDt;
    this.winFrames += 1;
    if (this.winTime >= 0.5) {
      this.fps = this.winFrames / this.winTime;
      this.winTime = 0;
      this.winFrames = 0;
    }
  }

  /**
   * Place or clear the Story editor start marker at tile centre.
   * Pass `null` to hide. Does not affect sim or terrain.
   */
  setEditorStartMarker(tile: { x: number; y: number } | null): void {
    if (!tile) {
      this.editorStartRoot.visible = false;
      return;
    }
    if (!this.editorStartMesh) {
      const geo = new THREE.ConeGeometry(0.35, 1.1, 6);
      geo.translate(0, 0.55, 0);
      const mat = new THREE.MeshBasicMaterial({
        color: 0xf0c440,
        depthTest: true,
      });
      this.editorStartMesh = new THREE.Mesh(geo, mat);
      this.editorStartMesh.castShadow = false;
      this.editorStartMesh.receiveShadow = false;
      this.editorStartRoot.add(this.editorStartMesh);
    }
    const wx = tile.x + 0.5;
    const wz = tile.y + 0.5;
    const wy = this.env.sampleSurfaceY(wx, wz);
    this.editorStartRoot.position.set(wx, wy, wz);
    this.editorStartRoot.visible = true;
  }

  /**
   * Numbered ping markers for the Story editor timeline (1-based indices).
   * Pass `[]` to hide. Does not affect sim or terrain.
   */
  setEditorPingMarkers(
    markers: readonly { x: number; y: number; index: number }[],
  ): void {
    while (this.editorPingMeshes.length > markers.length) {
      const mesh = this.editorPingMeshes.pop()!;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else (mat as THREE.Material).dispose();
    }
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i]!;
      let mesh = this.editorPingMeshes[i];
      if (!mesh) {
        const geo = new THREE.CircleGeometry(0.42, 24);
        geo.rotateX(-Math.PI * 0.5);
        const mat = new THREE.MeshBasicMaterial({
          map: this.makePingNumberTexture(m.index),
          transparent: true,
          depthTest: true,
          side: THREE.DoubleSide,
        });
        mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        this.editorPingRoot.add(mesh);
        this.editorPingMeshes.push(mesh);
      } else {
        const mat = mesh.material as THREE.MeshBasicMaterial;
        mat.map?.dispose();
        mat.map = this.makePingNumberTexture(m.index);
        mat.needsUpdate = true;
      }
      const wx = m.x + 0.5;
      const wz = m.y + 0.5;
      const wy = this.env.sampleSurfaceY(wx, wz) + 0.2;
      mesh.position.set(wx, wy, wz);
    }
    this.editorPingRoot.visible = markers.length > 0;
  }

  private makePingNumberTexture(index: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = '#1a3a5c';
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#7ec8ff';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = '#f3f8ff';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index), 32, 34);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  /** Stop tracking the man (e.g. after a pan). */
  breakFollow(): void {
    this.cam.breakFollow();
  }

  /** Free-look focus for acceptance / debug shots (tile-space xz). */
  focusAt(x: number, z: number): void {
    this.cam.setFollow(false);
    const y = this.env.sampleSurfaceY(x, z);
    this.cam.focus.set(x, y, z);
  }

  /**
   * Sample points for coast acceptance: outer shore, inland pond centre, map-edge water.
   */
  findCoastViews(): { shore: { x: number; z: number }; pond: { x: number; z: number }; edge: { x: number; z: number } } | null {
    const world = this.world;
    if (!world) return null;
    const size = world.size;
    let shore: { x: number; z: number } | null = null;
    let pond: { x: number; z: number } | null = null;
    let pondScore = -1;
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const t = world.get(x, y);
        if (t !== 'sea' && t !== 'freshwater') continue;
        let landN = 0;
        let waterN = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const n = world.get(x + dx, y + dy);
            if (n === 'sea' || n === 'freshwater') waterN++;
            else landN++;
          }
        }
        const pt = { x: x + 0.5, z: y + 0.5 };
        if (t === 'sea' && landN > 0 && !shore) shore = pt;
        if (t === 'freshwater') {
          // Prefer pond interiors (lots of water neighbours) over the rim.
          const score = waterN;
          if (score > pondScore) {
            pondScore = score;
            pond = pt;
          }
        }
      }
    }
    // Just past the north coast so the shot frames island + water→fog (not empty sky).
    const edge = { x: size * 0.5, z: -6 };
    if (!shore) shore = { x: size * 0.5, z: 4 };
    if (!pond) pond = shore;
    return { shore, pond, edge };
  }

  /** While targeting a god strike, disable drag-pan so clicks pick trees. */
  setPanningEnabled(on: boolean): void {
    this.cam.setPanningEnabled(on);
  }

  /**
   * Raycast screen coords onto y=0 and return the containing tile, or null
   * outside the world.
   */
  pickTile(clientX: number, clientY: number): { x: number; y: number } | null {
    const world = this.world;
    if (!world) return null;
    // Prefer the real terrain mesh so hover/pick matches what you see (y=0
    // plane picks drift on slopes / raised meadows).
    const terrain = this.env.terrainMesh?.mesh;
    if (terrain) {
      const rect = this.host.getBoundingClientRect();
      const w = rect.width || 1;
      const h = rect.height || 1;
      this.pickNdc.set(
        ((clientX - rect.left) / w) * 2 - 1,
        -((clientY - rect.top) / h) * 2 + 1,
      );
      this.pickRaycaster.setFromCamera(this.pickNdc, this.camera);
      const hits = this.pickRaycaster.intersectObject(terrain, false);
      const hit = hits[0];
      if (hit) {
        const tx = Math.floor(hit.point.x);
        const ty = Math.floor(hit.point.z);
        if (world.inBounds(tx, ty)) return { x: tx, y: ty };
      }
    }
    return this.cam.pickTile(this.host, clientX, clientY, (x, y) =>
      world.inBounds(x, y),
    );
  }

  setOverview(on: boolean, immediate = false): void {
    this.cam.setOverview(on, immediate);
    // Folio-style: no grass carpet when flying out over the island.
    const grass = this.env.grass;
    if (grass?.mesh) grass.mesh.visible = !on;
  }

  toggleOverview(): void {
    this.cam.toggleOverview();
  }

  setOrbit(on: boolean): void {
    this.cam.setOrbit(on);
  }

  setBaseRatio(r: number): void {
    this.cam.setBaseRatio(r);
  }

  getBaseRatio(): number {
    return this.cam.baseRatio;
  }

  getDayProgress(): number {
    return this.env.dayCycles?.dayProgress ?? 0;
  }

  isNight(): boolean {
    return this.env.dayCycles?.isNight ?? false;
  }

  setDofStrength(strength: number): void {
    this.cam.dofStrength = strength;
    this.env.setDofStrength(strength);
  }

  setBloomStrength(strength: number): void {
    this.env.setBloomStrength(strength);
  }

  setFogEnabled(on: boolean): void {
    this.env.ctx.fog?.setEnabled(on);
  }

  setShadowsEnabled(on: boolean): void {
    this.env.ctx.lighting.setShadowsEnabled(on);
    this.renderer.shadowMap.enabled = on;
  }

  setWindStrength(value: number): void {
    this.env.ctx.wind.setStrength(Math.min(1, Math.max(0.05, value)));
  }

  /** Apply persisted / panel view settings (visual only). */
  applyViewSettings(s: {
    timeMode?: string;
    dayProgress?: number;
    freezeTime?: boolean;
    weather?: string;
    baseRatio?: number;
    overview?: boolean;
    orbit?: boolean;
    bloomStrength?: number;
    dofStrength?: number;
    fogEnabled?: boolean;
    windStrength?: number;
    windLinesEnabled?: boolean;
    shadowsEnabled?: boolean;
    showManWhenHidden?: boolean;
    fadeTreesNearMan?: boolean;
  }): void {
    const cycles = this.env.dayCycles;
    if (cycles) {
      if (s.timeMode === 'auto') {
        cycles.setManualProgress(null);
        cycles.setFrozen(false);
      } else if (s.timeMode === 'manual' && s.dayProgress !== undefined) {
        cycles.setManualProgress(s.dayProgress);
        cycles.setFrozen(true);
      } else if (
        s.timeMode === 'day' ||
        s.timeMode === 'dusk' ||
        s.timeMode === 'night' ||
        s.timeMode === 'dawn'
      ) {
        // Clock-mapped presets: Day 12:00, Dusk 18:00, Night 00:00, Dawn 05:00.
        cycles.setPreset(s.timeMode);
      } else if (s.freezeTime !== undefined) {
        cycles.setFrozen(s.freezeTime);
        if (!s.freezeTime) cycles.setManualProgress(null);
      }
      if (s.freezeTime === true && s.timeMode === undefined && s.dayProgress !== undefined) {
        cycles.setManualProgress(s.dayProgress);
        cycles.setFrozen(true);
      }
      if (s.weather && s.weather !== 'auto') {
        const storm =
          s.weather === 'storm'
            ? 1
            : s.weather === 'thunder'
              ? 0.75
              : s.weather === 'rain'
                ? 0.55
                : s.weather === 'cloudy'
                  ? 0.35
                  : 0;
        cycles.setStorm(storm);
      }
    }
    if (s.baseRatio !== undefined) this.setBaseRatio(s.baseRatio);
    if (s.overview !== undefined) this.setOverview(s.overview);
    if (s.orbit !== undefined) this.setOrbit(s.orbit);
    if (s.bloomStrength !== undefined) this.setBloomStrength(s.bloomStrength);
    if (s.dofStrength !== undefined && !this.cam.overview) this.setDofStrength(s.dofStrength);
    if (s.fogEnabled !== undefined) this.setFogEnabled(s.fogEnabled);
    if (s.windStrength !== undefined) this.setWindStrength(s.windStrength);
    if (s.windLinesEnabled !== undefined) this.env.windLines?.setEnabled(s.windLinesEnabled);
    if (s.shadowsEnabled !== undefined) this.setShadowsEnabled(s.shadowsEnabled);
    if (s.showManWhenHidden !== undefined) this.manOutline.setEnabled(s.showManWhenHidden);
    if (s.fadeTreesNearMan !== undefined) this.env.setFoliageNearManFade(s.fadeTreesNearMan);
  }

  /**
   * Init the GPU backend + environment, then load man.glb and prop GLBs.
   * `onProgress` receives local 0..1 for this init (caller maps into boot %).
   */
  async init(
    onProgress?: (ratio: number, label: string) => void,
  ): Promise<void> {
    const report = (ratio: number, label: string) => {
      onProgress?.(Math.min(1, Math.max(0, ratio)), label);
    };
    // Phase 3 loco: prefer Vite-injected hash; fall back so an old dev server still logs.
    const hash =
      typeof __GIT_HASH__ !== 'undefined' ? __GIT_HASH__ : '8607f19-dirty+phase3';
    console.info(`[render3d] boot git=${hash} (phase3 loco)`);
    report(0.02, 'Starting GPU…');
    await this.renderer.init();
    this.backendLabel = backendName(this.renderer);
    report(0.12, 'Loading environment…');
    await this.env.init((p, label) => report(0.12 + p * 0.48, label));
    report(0.62, 'Loading character…');
    let manP = 0;
    let propP = 0;
    const syncAssets = () => {
      const label =
        manP < 1
          ? 'Loading character…'
          : propP < 1
            ? 'Loading props…'
            : 'Finishing assets…';
      report(0.62 + manP * 0.22 + propP * 0.12, label);
    };
    await Promise.all([
      this.loadMan((p) => {
        manP = p;
        syncAssets();
      }),
      this.loadProps((p) => {
        propP = p;
        syncAssets();
      }),
    ]);
    this.ensurePropMaterials();
    this.updateViewRadius();
    this.ready = true;
    report(1, 'Renderer ready');
  }

  setWorld(world: World): void {
    this.updateManMovementVoice(null, 0);
    this.world = world;
    this.storyTorch.visible = false;
    this.hasPrevFeet = false;
    this.displayReady = false;
    this.manCtrl.reset(world.seed);
    this.locoTimeScale = 1;
    this.locoSnapped = false;
    this.stancePlant = null;
    this.slipReady = false;
    this.lastFootSlip = 0;
    this.scareUntil = 0;
    this.cam.setWorldSize(world.size);
    this.cam.setFollow(true);
    // Environment builds the smooth terrain mesh + water for this world.
    this.env.setWorld(world, world.seed);
    this.rebuildProps();
    this.rebuildCollisionDebug(world);
    this.sightDebugKey = '';
    this.clearSightDebug();
    const rock = this.stoneMaterials[0];
    this.env.logDepthWriters(
      rock ? [{ name: 'rock', depthWrite: rock.depthWrite !== false }] : undefined,
    );
  }

  /**
   * Follow the man, crossfade clips, and refresh props when tiles change.
   * `velHint` is unused when continuous display locomotion is active (kept for API).
   * `simSpeed` scales visual walk/run so high game-speed still catches the sim.
   */
  sync(
    man: Man,
    dt: number,
    tilesDirty: boolean,
    velHint?: { x: number; y: number },
    extras?: EnvSyncExtras,
    simSpeed = 1,
  ): void {
    const world = this.world;
    if (!world) return;
    this.simSpeed = Math.max(0, simSpeed);
    void velHint;

    if (this.emptyPlay) {
      this.syncEmptyPlay(dt, extras);
      return;
    }

    this.storyTorch.visible = world.episodeOneVisuals && man.hasItem('torch');
    const scared = this.updateScare(man, world);
    // ManController is the only writer of manGroup.position / rotation.
    const loco = this.manCtrl.beginFrame(
      man,
      world,
      dt,
      this.simSpeed,
      scared,
      (x, z) => this.env.sampleSurfaceY(x, z),
      this.canTravelInForcedAnimation,
    );
    this.displayReady = true;
    const locoSpeed = loco.groundSpeed;
    const manFeet = this.manCtrl.feetWorld;

    this.applyManAnim(man, locoSpeed, scared, loco.arrived, dt);
    this.mixer?.update(dt);
    // Pin hip translation after mixer so clips cannot lift him off the terrain.
    this.manCtrl.endFrame(dt);
    this.animateLowPoly(locoSpeed > 0.05, dt);
    this.maybeLogAnim(dt, locoSpeed);
    this.sampleLocoDebug(dt, locoSpeed);

    // Velocity from continuous display (tiles/sec → world xz).
    if (this.hasPrevFeet && dt > 1e-4) {
      this.rawVel.set(
        (manFeet.x - this.prevFeet.x) / dt,
        0,
        (manFeet.z - this.prevFeet.z) / dt,
      );
    } else {
      this.rawVel.set(0, 0, 0);
    }
    const speed = this.rawVel.length();
    if (speed > MAX_MAN_SPEED) this.rawVel.multiplyScalar(MAX_MAN_SPEED / speed);
    this.manVel.lerp(this.rawVel, 1 - Math.exp(-14 * Math.max(0, dt)));
    this.prevFeet.copy(manFeet);
    this.hasPrevFeet = true;

    // Camera first: Environment projects the man through it.
    this.manFocus.set(manFeet.x, manFeet.y + 0.7, manFeet.z);
    this.cam.update(this.manFocus, dt);
    this.updateViewRadius();
    if (this.storyPlay) {
      const sick = man.alive && man.isSick;
      if (sick !== this.storySick) {
        this.storySick = sick;
        this.setManSickTint(sick);
        if (sick) {
          this.storySickOverheadUntil = performance.now() + EMPTY_PLAY_SICK_ICON_OVERHEAD_S * 1000;
        }
      }
      this.updateEmptyPlaySickIconUi(sick, performance.now() < this.storySickOverheadUntil);
    }
    // Overview tweens cam.dofStrength; keep the post pass in sync.
    this.env.setDofStrength(this.cam.dofStrength);
    this._dofFocus.copy(this.cam.focus);
    this._dofFocus.project(this.cam.camera);
    this.env.setDofCenter(this._dofFocus.y * 0.5 + 0.5);

    this.env.sync(manFeet, this.manVel, this.cam.focus, dt, tilesDirty, extras);

    const cycles = this.env.ctx.dayCycles;
    if (cycles) this.amb.color.copy(cycles.lightColor);

    if (tilesDirty) {
      this.rebuildProps();
      if (this.world) this.rebuildCollisionDebug(this.world);
    }
    if (this.debugSight) {
      this.updateSightDebug(world, man.x, man.y);
    }
    if (this.debugPing) {
      this.updatePingDebug(world);
    }

    this.winTime += dt;
    this.winFrames += 1;
    if (this.winTime >= 0.5) {
      this.fps = this.winFrames / this.winTime;
      this.winTime = 0;
      this.winFrames = 0;
    }

    this.updatePlayToastFollow();
  }

  render(): void {
    if (!this.ready) return;
    // Cheap DOF (high quality) draws through its own pipeline; otherwise plain render.
    if (!this.env.render(this.scene, this.camera)) {
      this.renderer.render(this.scene, this.camera);
    }
    // WebGPU Info uses per-frame `drawCalls`; cumulative `calls` is lifetime total.
    const info = this.renderer.info.render as {
      drawCalls?: number;
      calls: number;
      triangles: number;
    };
    this.calls = info.drawCalls ?? info.calls;
    this.tris = this.renderer.info.render.triangles;
    this.statsAcc += 1;
    if (this.statsAcc >= 15 && this.statsEl) {
      this.statsAcc = 0;
      const s = this.getStats();
      const q = this.quality === 'high' ? 'H' : 'L';
      this.statsEl.textContent = `3D ${this.backendLabel} [${q}]  ${s.fps.toFixed(0)} fps\n${s.calls} draws   ${s.triangles} tris\nzoom ${s.zoom.toFixed(2)}`;
    }
  }

  getStats(): RenderStats {
    const fps =
      this.fps || (this.winTime > 0.05 ? this.winFrames / this.winTime : 0);
    return {
      fps,
      calls: this.calls,
      triangles: this.tris,
      zoom: this.cam.smoothedRatio,
    };
  }

  /**
   * Project the man's live head bone (falls back to a standing estimate) to
   * CSS viewport pixels. Tracks sleep / die / etc. — not a fixed feet offset.
   */
  getManThoughtScreen(): { x: number; y: number } | null {
    if (!this.displayReady) return null;
    const head = this.manCtrl.headWorld(this._thoughtProj);
    // Tiny lift so the toast sits just outside the skull mesh.
    this._thoughtProj.set(head.x, head.y + 0.12, head.z);
    this._thoughtProj.project(this.cam.camera);
    // Behind the near plane / camera.
    if (this._thoughtProj.z > 1) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = rect.left + (this._thoughtProj.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-this._thoughtProj.y * 0.5 + 0.5) * rect.height;
    return { x, y };
  }

  /**
   * API compat: values in 0..1 are treated as baseRatio; otherwise remap from
   * the old ortho zoom scale (≈0.4..6) into 0..1.
   */
  setZoom(z: number): void {
    if (z >= 0 && z <= 1) {
      this.cam.setBaseRatio(z);
      return;
    }
    const t = (z - 0.4) / (6 - 0.4);
    this.cam.setBaseRatio(Math.min(1, Math.max(0, t)));
  }

  /** Scene inventory for the fps bench / debugging draw-call spikes. */
  debugScene(): { meshes: number; instanced: number; objects: number } {
    let meshes = 0;
    let instanced = 0;
    let objects = 0;
    this.scene.traverse((obj) => {
      objects += 1;
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      meshes += 1;
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) instanced += 1;
    });
    return { meshes, instanced, objects };
  }

  setQuality(q: EnvQuality): void {
    this.quality = q;
    this.cam.setQualityHigh(q === 'high');
    this.env.setQuality(q);
  }

  /** Visual-only lightning at a world xz (tile coordinate + 0.5 for a tile centre). */
  strikeLightning(x: number, z: number): void {
    this.env.strikeLightning(x, z);
    this.scareAt.set(x - 0.5, z - 0.5);
    this.scareUntil = performance.now() / 1000 + SCARE_HOLD_SEC;
  }

  getQuality(): EnvQuality {
    return this.quality;
  }

  dispose(): void {
    this.ready = false;
    this.resizeObserver.disconnect();
    this.host.removeEventListener('wheel', this.onWheel);
    this.detachPointer();
    this.manOutline.dispose();
    this.cam.dispose();
    this.env.dispose();
    this.renderer.dispose();
    this.statsEl?.remove();
    for (const geo of this.ownedGeos) geo.dispose();
    for (const mat of this.propMaterial.values()) mat.dispose();
    for (const mat of this.stoneMaterials) mat.dispose();
    this.rockContact?.material.dispose();
    for (const mat of this.manMaterials) mat.dispose();
  }

  private readonly onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    this.cam.onWheel(ev.deltaY);
  };

  private captureSize: { width: number; height: number } | null = null;
  private savedPixelRatio: number | null = null;
  /** Persistent canvas-capture track for offline frame snapshots. */
  private captureStream: MediaStream | null = null;
  private captureTrack: CanvasCaptureMediaStreamTrack | null = null;
  private imageCapture: ImageCapture | null = null;
  /** Alternating 2D scratch canvases so encode can hold one while we draw the next. */
  private readonly captureScratch: [
    HTMLCanvasElement,
    HTMLCanvasElement,
  ] = [document.createElement('canvas'), document.createElement('canvas')];
  private readonly captureScratchCtx: [
    CanvasRenderingContext2D | null,
    CanvasRenderingContext2D | null,
  ] = [null, null];
  private captureScratchI = 0;

  /**
   * Lock the backbuffer to a fixed resolution for offline cinematic capture.
   * ResizeObserver is ignored until `endCaptureSize()`.
   */
  beginCaptureSize(width: number, height: number): void {
    const w = Math.max(16, Math.floor(width));
    const h = Math.max(16, Math.floor(height));
    this.captureSize = { width: w, height: h };
    if (this.savedPixelRatio === null) {
      this.savedPixelRatio = this.renderer.getPixelRatio();
    }
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.cam.resize(w / h);
    this.releaseCaptureTrack();
  }

  /** Restore window-sized rendering after a capture session. */
  endCaptureSize(): void {
    this.releaseCaptureTrack();
    this.captureSize = null;
    if (this.savedPixelRatio !== null) {
      this.renderer.setPixelRatio(this.savedPixelRatio);
      this.savedPixelRatio = null;
    }
    this.resize();
  }

  isCaptureSizeActive(): boolean {
    return this.captureSize !== null;
  }

  /**
   * Hide canvas-side debug overlays (collision/sight/ping) and the FPS badge
   * during cinematic capture. Does not change shader materials.
   */
  setCaptureOverlaysVisible(on: boolean): void {
    if (!on) {
      this.setWindLinesDebugVisible(false);
      this.collisionDebugRoot.visible = false;
      this.sightDebugRoot.visible = false;
      this.pingDebugRoot.visible = false;
      if (this.statsEl) this.statsEl.style.display = 'none';
      return;
    }
    this.collisionDebugRoot.visible = this.debugCollision;
    this.sightDebugRoot.visible = this.debugSight;
    this.pingDebugRoot.visible = this.debugPing;
    if (this.statsEl) this.statsEl.style.display = '';
  }

  setWindLinesDebugVisible(on: boolean): void {
    this.env.windLines?.setDebugVisible(on && (this.debugCollision || this.debugLoco));
  }

  /** Camera framing for cinematic director / restore. */
  getCameraFraming(): { phi: number; theta: number; baseRatio: number } {
    return this.cam.getFraming();
  }

  setCameraFraming(opts: {
    phi?: number;
    theta?: number;
    baseRatio?: number;
    immediate?: boolean;
  }): void {
    this.cam.setFraming(opts);
  }

  captureCameraState(): ReturnType<Camera3D['captureState']> {
    return this.cam.captureState();
  }

  restoreCameraState(state: ReturnType<Camera3D['captureState']>): void {
    this.cam.restoreState(state);
    const grass = this.env.grass;
    if (grass?.mesh) grass.mesh.visible = !state.overview;
  }

  getManYaw(): number {
    return this.manCtrl.yawRad;
  }

  private ensureCaptureTrack(): void {
    const source = this.renderer.domElement;
    if (this.captureTrack && this.captureTrack.readyState === 'live') return;
    this.releaseCaptureTrack();
    if (typeof source.captureStream !== 'function') {
      throw new Error('canvas.captureStream is not available');
    }
    this.captureStream = source.captureStream(0);
    const track = this.captureStream.getVideoTracks()[0] as
      | CanvasCaptureMediaStreamTrack
      | undefined;
    if (!track) throw new Error('No canvas capture track');
    this.captureTrack = track;
    if (typeof ImageCapture === 'undefined') {
      throw new Error('ImageCapture is not available');
    }
    this.imageCapture = new ImageCapture(track);
  }

  private releaseCaptureTrack(): void {
    try {
      this.captureTrack?.stop();
    } catch {
      /* ignore */
    }
    this.captureStream?.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        /* ignore */
      }
    });
    this.captureStream = null;
    this.captureTrack = null;
    this.imageCapture = null;
  }

  private sampleHasColor(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
  ): boolean {
    const pts = [
      [0.5, 0.5],
      [0.25, 0.35],
      [0.75, 0.4],
      [0.4, 0.7],
      [0.1, 0.1],
      [0.9, 0.9],
    ] as const;
    for (const [nx, ny] of pts) {
      const x = Math.min(w - 1, Math.max(0, Math.floor(w * nx)));
      const y = Math.min(h - 1, Math.max(0, Math.floor(h * ny)));
      const d = ctx.getImageData(x, y, 1, 1).data;
      if ((d[0] ?? 0) + (d[1] ?? 0) + (d[2] ?? 0) > 12) return true;
    }
    return false;
  }

  private scratchCtx(index: 0 | 1, dest: HTMLCanvasElement): CanvasRenderingContext2D {
    let ctx = this.captureScratchCtx[index];
    if (!ctx) {
      // Default alpha — do not pass { alpha:false } or a later getContext can return null.
      ctx = dest.getContext('2d');
      if (!ctx) throw new Error('2d context unavailable for capture scratch');
      this.captureScratchCtx[index] = ctx;
    }
    return ctx;
  }

  /**
   * Copy the WebGPU/WebGL canvas into a 2D scratch (opaque RGB).
   * Prefer captureStream + requestFrame on WebGPU; drawImage is often blank there.
   */
  private async copySourceTo2d(
    source: HTMLCanvasElement,
    dest: HTMLCanvasElement,
    scratchIndex: 0 | 1,
  ): Promise<void> {
    const w = Math.max(1, source.width);
    const h = Math.max(1, source.height);
    if (w < 2 || h < 2) {
      throw new Error(`capture source too small (${w}x${h})`);
    }
    if (dest.width !== w || dest.height !== h) {
      dest.width = w;
      dest.height = h;
      // Resizing clears the context binding on some browsers — reacquire.
      this.captureScratchCtx[scratchIndex] = null;
    }
    const ctx = this.scratchCtx(scratchIndex, dest);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    const isWebGpu = this.backendLabel === 'WebGPU';
    let lastErr: unknown = null;

    // WebGPU: ImageCapture is the reliable path. WebGL2: try drawImage first.
    if (!isWebGpu) {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      try {
        ctx.drawImage(source, 0, 0);
        if (this.sampleHasColor(ctx, w, h)) return;
      } catch (e) {
        lastErr = e;
      }
    }

    try {
      this.ensureCaptureTrack();
      const track = this.captureTrack!;
      if (typeof track.requestFrame === 'function') track.requestFrame();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      const bitmap = await this.imageCapture!.grabFrame();
      try {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
      } finally {
        bitmap.close();
      }
      return;
    } catch (e) {
      lastErr = e;
    }

    // Last resort: direct blit (may be black on WebGPU, but better than throwing undefined).
    try {
      ctx.drawImage(source, 0, 0);
      return;
    } catch (e) {
      lastErr = e;
    }

    const detail =
      lastErr instanceof Error
        ? lastErr.message || lastErr.name
        : lastErr != null
          ? String(lastErr)
          : 'no frame';
    throw new Error(`Frame capture failed (${this.backendLabel}): ${detail}`);
  }

  /**
   * Render one frame into an alternating 2D scratch canvas (safe for VideoEncoder).
   */
  async captureFrameCanvas(): Promise<HTMLCanvasElement> {
    this.render();
    const index = this.captureScratchI as 0 | 1;
    const dest = this.captureScratch[index]!;
    this.captureScratchI = 1 - this.captureScratchI;
    await this.copySourceTo2d(this.renderer.domElement, dest, index);
    return dest;
  }

  /**
   * Detached bitmap from the 2D scratch (not the live WebGPU canvas).
   */
  async captureFrameBitmap(): Promise<ImageBitmap> {
    const canvas = await this.captureFrameCanvas();
    return createImageBitmap(canvas);
  }

  private resize(): void {
    if (this.captureSize) {
      const { width: w, height: h } = this.captureSize;
      this.renderer.setSize(w, h, false);
      this.cam.resize(w / Math.max(1, h));
      return;
    }
    const canvas = this.renderer.domElement;
    const host = canvas.parentElement;
    const w = host?.clientWidth || window.innerWidth;
    const h = host?.clientHeight || window.innerHeight;
    if (w < 2 || h < 2) return;
    this.renderer.setSize(w, h, false);
    this.cam.resize(w / Math.max(1, h));
  }

  /** Match the grass carpet / shadow frustum / fog band to what the camera sees. */
  private updateViewRadius(): void {
    this.env.ctx.optimalArea = this.cam.optimalArea;
    const radius = this.cam.optimalArea.radius;
    if (Math.abs(radius - this.viewRadius) < 0.5 && this.ready) return;
    this.viewRadius = radius;
    this.env.setViewRadius(radius);
  }

  private buildPlaceholders(): void {
    for (let i = 0; i < ROCK_VARIANT_COUNT; i++) {
      const rock = createRockGeometry(i);
      this.stoneGeometries.push(rock);
      this.ownedGeos.push(rock);
    }
    // Fallback single stone geo (GLB override / non-variant path).
    this.propGeometry.set('stone', this.stoneGeometries[0]!);

    const stump = new THREE.BoxGeometry(0.36, 0.3, 0.36);
    stump.translate(0, 0.15, 0);
    const fire = new THREE.ConeGeometry(0.22, 0.5, 5);
    fire.translate(0, 0.25, 0);
    const pairs: [PropKind, THREE.BufferGeometry][] = [
      ['stump', stump],
      ['burntStump', stump],
      ['campfire', fire],
    ];
    const seen = new Set<THREE.BufferGeometry>();
    for (const [kind, geo] of pairs) {
      this.propGeometry.set(kind, geo);
      if (!seen.has(geo)) {
        seen.add(geo);
        this.ownedGeos.push(geo);
      }
    }
  }

  private makePropMaterial(hex: string, map?: THREE.Texture | null): MeshDefaultMaterial {
    return new MeshDefaultMaterial(this.env.ctx, {
      colorNode: map ? texture(map, uv()).rgb : color(hex),
      hasLightBounce: true,
      hasDropShadows: true,
      hasCoreShadows: true,
      hasFog: true,
    });
  }

  private makeRockMaterial(): MeshDefaultMaterial {
    const aboveContact = positionGeometry.y.smoothstep(0.015, 0.24);
    return new MeshDefaultMaterial(this.env.ctx, {
      colorNode: mix(color(Palette.rockShaded), color(Palette.rock), aboveContact),
      shadowTintNode: color(Palette.rockShadow).mul(this.env.ctx.lighting.shadowColor.b).rgb,
      hasLightBounce: false,
      hasDropShadows: true,
      hasCoreShadows: true,
      hasFog: true,
    });
  }

  private ensurePropMaterials(): void {
    for (const kind of PROP_KINDS) {
      if (this.propMaterial.has(kind)) continue;
      if (kind === 'stone') {
        this.propMaterial.set(kind, this.makeRockMaterial());
        continue;
      }
      this.propMaterial.set(kind, this.makePropMaterial(PROP_COLOR_HEX[kind]));
    }
    if (!this.stoneMaterials.length) {
      this.stoneMaterials.push(this.makeRockMaterial(), this.makeRockMaterial());
    }
  }

  /** Terrain normal at xz, tilt capped so props don't tip over. */
  private samplePropNormal(x: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    const e = 0.4;
    const hL = this.env.sampleSurfaceY(x - e, z);
    const hR = this.env.sampleSurfaceY(x + e, z);
    const hD = this.env.sampleSurfaceY(x, z - e);
    const hU = this.env.sampleSurfaceY(x, z + e);
    out.set(hL - hR, e * 2, hD - hU).normalize();
    const up = this._propUp;
    const angle = Math.acos(Math.min(1, Math.max(-1, out.dot(up))));
    if (angle > PROP_MAX_TILT && angle > 1e-4) {
      const t = PROP_MAX_TILT / angle;
      out.copy(up).lerp(out, t).normalize();
    }
    return out;
  }

  /**
   * Place a prop: sink into the ground, align to terrain (±15°), random yaw,
   * ±15% scale. Flat stepping stones use a shallower sink and less tilt.
   */
  private placePropInstance(
    mesh: THREE.InstancedMesh,
    index: number,
    x: number,
    z: number,
    top: number,
    rng: () => number,
    scaleMul = 1,
    opts?: { flat?: boolean },
  ): void {
    const flat = opts?.flat === true;
    const sink = flat
      ? FLAT_ROCK_SINK_MIN + rng() * (FLAT_ROCK_SINK_MAX - FLAT_ROCK_SINK_MIN)
      : PROP_SINK_MIN + rng() * (PROP_SINK_MAX - PROP_SINK_MIN);
    const yaw = rng() * Math.PI * 2;
    const scale = scaleMul * (flat ? 0.7 + rng() * 0.55 : 0.85 + rng() * 0.3);
    this.samplePropNormal(x, z, this._propNormal);
    if (flat) {
      // Keep discs nearly upright — only a little terrain lean.
      this._propNormal.lerp(this._propUp, 0.65).normalize();
    }
    this._propTilt.setFromUnitVectors(this._propUp, this._propNormal);
    this._propYaw.setFromAxisAngle(this._propUp, yaw);
    this.dummy.quaternion.copy(this._propTilt).multiply(this._propYaw);
    this.dummy.position.set(x, top - sink, z);
    this.dummy.scale.set(scale, scale, scale);
    this.dummy.updateMatrix();
    mesh.setMatrixAt(index, this.dummy.matrix);
  }

  private rebuildProps(): void {
    this.clearProps();
    const world = this.world;
    if (!world) return;
    this.ensurePropMaterials();
    const buckets = new Map<PropKind, { x: number; y: number; top: number }[]>();
    const size = world.size;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = world.get(x, y);
        const kind = propKindOf(type);
        if (!kind) continue;
        let list = buckets.get(kind);
        if (!list) {
          list = [];
          buckets.set(kind, list);
        }
        list.push({ x, y, top: this.env.sampleSurfaceY(x + 0.5, y + 0.5) });
      }
    }
    // Rocks: always from sim `world.rocks` (seeded) so collision matches meshes.
    if (this.useProceduralRocks && this.stoneGeometries.length && world.rocks.length) {
      this.rebuildStoneProps(world);
    }

    for (const [kind, list] of buckets) {
      if (kind === 'stone') continue; // handled via world.rocks
      const geo = this.propGeometry.get(kind);
      const mat = this.propMaterial.get(kind);
      if (!geo || !mat || !list.length) continue;
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < list.length; i++) {
        const cell = list[i]!;
        const rng = createRng((world.seed ^ cell.x ^ Math.imul(cell.y, 0x85ebca6b)) >>> 0);
        const px = cell.x + 0.5 + (rng() - 0.5) * 0.45;
        const pz = cell.y + 0.5 + (rng() - 0.5) * 0.45;
        const top = this.env.sampleSurfaceY(px, pz);
        this.placePropInstance(mesh, i, px, pz, top, rng);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.propRoot.add(mesh);
      this.propMeshes.push(mesh);
    }

    // Fallback: single stone geo path when procedural/GLB variants unavailable.
    if (
      (!this.useProceduralRocks || !this.stoneGeometries.length) &&
      world.rocks.length
    ) {
      const geo = this.propGeometry.get('stone');
      const mat = this.propMaterial.get('stone');
      if (geo && mat) {
        const mesh = new THREE.InstancedMesh(geo, mat, world.rocks.length);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        for (let i = 0; i < world.rocks.length; i++) {
          const rock = world.rocks[i]!;
          const rng = createRng(rock.seed);
          const top = this.env.sampleSurfaceY(rock.x, rock.z);
          this.placePropInstance(mesh, i, rock.x, rock.z, top, rng, rock.scaleMul, {
            flat: rock.flat,
          });
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.propRoot.add(mesh);
        this.propMeshes.push(mesh);
      }
    }
  }

  /**
   * Place rock meshes from sim `world.rocks` (not a client-side re-scatter).
   * Positions / variants are seeded in World so walkability matches visuals.
   */
  private rebuildStoneProps(world: World): void {
    if (import.meta.env.DEV) {
      console.info(
        `[render3d] rocks path: world.rocks ×${world.rocks.length} (${this.useProceduralRocks ? 'procedural/GLB stone geos' : 'propGeometry stone'})`,
      );
    }
    type RockInst = {
      x: number;
      z: number;
      top: number;
      seed: number;
      scaleMul: number;
      flat: boolean;
    };
    const nGeo = this.stoneGeometries.length;
    const byVariant: RockInst[][] = Array.from({ length: nGeo }, () => []);
    const contact = this.createRockContactMesh(world.rocks.length);
    const extent = new THREE.Vector3();
    let contactIndex = 0;
    for (const rock of world.rocks) {
      const variant = rock.variant % nGeo;
      const flat =
        rock.flat || /flat/i.test(this.stoneGeometries[variant]?.name ?? '');
      byVariant[variant]!.push({
        x: rock.x,
        z: rock.z,
        top: this.env.sampleSurfaceY(rock.x, rock.z),
        seed: rock.seed,
        scaleMul: rock.scaleMul,
        flat,
      });
    }
    for (let v = 0; v < byVariant.length; v++) {
      const rocks = byVariant[v]!;
      const geo = this.stoneGeometries[v];
      const mat = this.stoneMaterials[v % this.stoneMaterials.length];
      if (!geo || !mat || !rocks.length) continue;
      const mesh = new THREE.InstancedMesh(geo, mat, rocks.length);
      geo.boundingBox!.getSize(extent);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < rocks.length; i++) {
        const rock = rocks[i]!;
        const rng = createRng(rock.seed);
        this.placePropInstance(mesh, i, rock.x, rock.z, rock.top, rng, rock.scaleMul, {
          flat: rock.flat,
        });
        const scale = this.dummy.scale.x;
        this.dummy.quaternion.copy(this._propYaw);
        this.dummy.scale.set(extent.x * scale * 1.25, 1, extent.z * scale * 1.25);
        this.dummy.updateMatrix();
        contact.setMatrixAt(contactIndex++, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.propRoot.add(mesh);
      this.propMeshes.push(mesh);
    }
    contact.count = contactIndex;
    this.propRoot.add(contact);
    this.propMeshes.push(contact);
  }

  private createRockContactMesh(count: number): THREE.InstancedMesh {
    if (!this.rockContact) {
      const geometry = new THREE.PlaneGeometry(1, 1, 4, 4).rotateX(-Math.PI * 0.5);
      const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      const terrain = this.env.ctx.terrain;
      const height = terrain.elevationNode(positionLocal.xz).add(0.025);
      material.positionNode = vec3(positionLocal.x, height, positionLocal.z);
      material.colorNode = color(Palette.rockShaded).mul(0.2);
      material.opacityNode = uv().sub(0.5).length().mul(2).smoothstep(0.25, 1).oneMinus().mul(0.32);
      this.rockContact = { geometry, material };
      this.ownedGeos.push(geometry);
    }
    const mesh = new THREE.InstancedMesh(this.rockContact.geometry, this.rockContact.material, count);
    mesh.name = 'rock-contact-shadows';
    mesh.frustumCulled = false;
    return mesh;
  }

  private clearProps(): void {
    for (const mesh of this.propMeshes) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.propMeshes.length = 0;
  }

  /** Procedural stand-in when /models/man.glb is missing: head, torso, 4 limbs. */
  private mountLowPolyPerson(): void {
    this.clearManVisual();
    const shirt = new THREE.MeshLambertNodeMaterial({ color: MAN_SHIRT });
    const skin = new THREE.MeshLambertNodeMaterial({ color: MAN_SKIN });
    const hair = new THREE.MeshLambertNodeMaterial({ color: MAN_HAIR });
    this.manMaterials.push(shirt, skin, hair);
    this.registerManTintMaterial(skin);

    const legLen = 0.72;
    const armLen = 0.56;
    const torsoH = 0.58;
    const shoulderY = legLen + torsoH - 0.04;

    const person = new THREE.Group();
    person.name = 'man-lowpoly';

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      this.ownedGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // Torso (red shirt) and head (skin sphere).
    const torso = add(new THREE.BoxGeometry(0.44, torsoH, 0.26), shirt, person);
    torso.position.set(0, legLen + torsoH / 2, 0);
    const head = add(new THREE.SphereGeometry(0.17, 14, 10), skin, person);
    head.position.set(0, legLen + torsoH + 0.19, 0);
    const hairCap = add(new THREE.SphereGeometry(0.155, 12, 8), hair, person);
    hairCap.position.set(0, legLen + torsoH + 0.26, -0.02);
    hairCap.scale.set(1, 0.55, 1);

    // Limbs hang from pivots at the hips / shoulders so they can swing.
    const limb = (
      x: number,
      y: number,
      length: number,
      width: number,
      mat: THREE.Material,
    ): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      const geo = new THREE.BoxGeometry(width, length, width);
      geo.translate(0, -length / 2, 0);
      add(geo, mat, pivot);
      person.add(pivot);
      return pivot;
    };
    const legL = limb(-0.11, legLen, legLen, 0.17, skin);
    const legR = limb(0.11, legLen, legLen, 0.17, skin);
    const armL = limb(-0.29, shoulderY, armLen, 0.13, skin);
    const armR = limb(0.29, shoulderY, armLen, 0.13, skin);

    this.manGroup.add(person);
    this.limbs = { person, legL, legR, armL, armR };
    this.manCtrl.setVisualRoot(person);
    this.manOutline.rebuild();
    this.mixer = null;
    this.manActions.clear();
    this.animKey = null;
    this.clipMode = 'none';
  }

  /** Swing the procedural person's limbs while walking; settle when idle. */
  private animateLowPoly(moving: boolean, dt: number): void {
    const limbs = this.limbs;
    if (!limbs) return;
    if (moving) this.walkPhase += dt * 9;
    const target = moving ? 1 : 0;
    this.walkBlend += (target - this.walkBlend) * (1 - Math.exp(-10 * Math.max(0, dt)));
    const swing = Math.sin(this.walkPhase) * 0.75 * this.walkBlend;
    limbs.legL.rotation.x = swing;
    limbs.legR.rotation.x = -swing;
    limbs.armL.rotation.x = -swing * 0.8;
    limbs.armR.rotation.x = swing * 0.8;
    // Never bob the root — ManController owns vertical placement.
    limbs.person.position.y = 0;
  }

  /**
   * Load `public/models/man/*.glb` — mesh from idle, all action clips on one mixer.
   * Falls back to legacy `/models/man.glb`, then the procedural person.
   */
  private async loadMan(
    onProgress?: (ratio: number) => void,
  ): Promise<void> {
    let fetched = 0;
    const buffers = await Promise.all(
      MAN_PACK.map(async (row) => {
        const buf = await fetchGlb(row.url);
        fetched += 1;
        onProgress?.(Math.min(0.85, fetched / MAN_PACK.length));
        return { ...row, buf };
      }),
    );
    onProgress?.(0.9);
    const idleRow = buffers.find((row) => row.key === 'idle' && row.buf);
    if (idleRow?.buf) {
      try {
        const idleGltf = await parseGlb(idleRow.buf);
        const clips: Partial<Record<ManAnimKey, THREE.AnimationClip | null>> = {
          idle: pickManClip(idleGltf, idleRow.prefer),
          // Optional look-around from the idle file when authored.
          look: pickManClip(idleGltf, /look|search|scan|glance|idle_look/i),
        };
        if (clips.look && clips.idle && clips.look.name === clips.idle.name) {
          clips.look = null;
        }
        for (const row of buffers) {
          if (row.key === 'idle' || !row.buf) continue;
          const gltf = await parseGlb(row.buf);
          clips[row.key] = pickManClip(gltf, row.prefer);
          disposeObjectTree(gltf.scene);
        }
        this.mountManModel(idleGltf, clips);
        onProgress?.(1);
        return;
      } catch (err) {
        console.warn('[render3d] man pack failed, trying legacy man.glb', err);
      }
    }

    const legacy = await fetchGlb(MAN_LEGACY_URL);
    if (!legacy) {
      console.info('[render3d] man models missing — low-poly person');
      onProgress?.(1);
      return;
    }
    try {
      const gltf = await parseGlb(legacy);
      this.mountManModel(gltf, {
        idle: pickManClip(gltf, /idle/i),
        walk: gltf.animations.find((c) => /walk|move/i.test(c.name) && !/idle/i.test(c.name)) ?? null,
        run: pickManClip(gltf, /run/i),
      });
    } catch (err) {
      console.warn('[render3d] man.glb failed, using low-poly person', err);
      this.mountLowPolyPerson();
    }
    onProgress?.(1);
  }

  private mountManModel(
    gltf: GLTF,
    clips: Partial<Record<ManAnimKey, THREE.AnimationClip | null>>,
  ): void {
    this.clearManVisual();
    const model = gltf.scene;
    fitManHeight(model, 1.65);
    model.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      // Keep Meshy albedo in sRGB; kill any leftover emissive so he never blooms black/pink.
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat) continue;
        if ('color' in mat) this.registerManTintMaterial(mat);
        if (!('map' in mat)) continue;
        const std = mat as THREE.MeshStandardMaterial;
        if (std.map) {
          std.map.colorSpace = THREE.SRGBColorSpace;
          std.map.needsUpdate = true;
        }
        if (std.emissive) {
          std.emissive.setHex(0x000000);
          std.emissiveIntensity = 0;
        }
      }
    });

    this.manGroup.add(model);
    this.manCtrl.setVisualRoot(model);
    this.toeBones[0] = model.getObjectByName('mixamorigLeftToeBase') ?? null;
    this.toeBones[1] = model.getObjectByName('mixamorigRightToeBase') ?? null;
    this.manOutline.rebuild();

    const idleSrc = clips.idle ?? null;
    if (!idleSrc) {
      this.clipMode = 'none';
      return;
    }

    const locked = rootMotionLocks(model);
    const hipsBone = model.getObjectByName('mixamorigHips');
    const hipsBindXZ = hipsBone
      ? { x: hipsBone.position.x, z: hipsBone.position.z }
      : null;
    this.mixer = new THREE.AnimationMixer(model);
    this.manActions.clear();

    for (const key of Object.keys(clips) as ManAnimKey[]) {
      const src = clips[key];
      if (!src) continue;
      const clip = inplaceClip(src, locked, hipsBindXZ);
      const action = this.mixer.clipAction(clip);
      if (
        key === 'die' ||
        key === 'pick' ||
        key === 'eat' ||
        key === 'wakeLook' ||
        key === 'wakeStand'
      ) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      } else {
        // alertLook / sleep / idle / loco — loop while the state holds.
        action.setLoop(THREE.LoopRepeat, Infinity);
      }
      action.setEffectiveWeight(0);
      this.manActions.set(key, action);
    }

    const idle = this.manActions.get('idle');
    if (!idle) {
      this.clipMode = 'none';
      return;
    }
    idle.enabled = true;
    idle.setEffectiveWeight(1);
    idle.play();
    this.animKey = 'idle';
    this.skipNextIdleVoice = true;
    this.clipMode = 'multi';
    const clipNames = [...this.manActions.entries()].map(
      ([key, action]) => `${key}=${action.getClip().name}`,
    );
    console.info(`[render3d] man clips: ${clipNames.join(', ')}`);
    console.info(
      `[render3d] man mixer root="${model.name || 'scene'}" actions=${this.manActions.size} walk=${this.manActions.has('walk')}`,
    );
  }

  private clearManVisual(): void {
    this.manOutline.clear();
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.manActions.clear();
    this.animKey = null;
    this.clipMode = 'none';
    this.limbs = null;
    this.toeBones[0] = null;
    this.toeBones[1] = null;
    this.stancePlant = null;
    this.manCtrl.setVisualRoot(null);
    this.clearManTintMats();
    for (const child of [...this.manGroup.children]) {
      child.removeFromParent();
    }
  }

  /** Red ground squares for solid blockers when `?debugCollision=1`. */
  private rebuildCollisionDebug(world: World): void {
    const prev = this.collisionDebugRoot.children.slice();
    this.collisionDebugRoot.clear();
    // Shared geo/mat across tiles — dispose once after clearing.
    if (prev[0] instanceof THREE.Mesh) {
      prev[0].geometry.dispose();
      const mat = prev[0].material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
    this.collisionDebugRoot.visible = this.debugCollision;
    if (!this.debugCollision) return;

    const geo = new THREE.PlaneGeometry(0.92, 0.92);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff2222,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      // Draw above rock meshes so clusters are visible in the overlay.
      depthTest: false,
    });
    let count = 0;
    let rockTiles = 0;
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        const t = world.get(x, y);
        if (isWaterTile(t)) continue;
        // Same walkability grid: anything the man cannot stand on (trees, stone, rock footprint).
        if (world.isWalkable(x, y)) continue;
        if (t === 'stone' || world.isRockBlocked(x, y)) rockTiles += 1;
        const mesh = new THREE.Mesh(geo, mat);
        const fy = this.env.sampleSurfaceY(x + 0.5, y + 0.5) + 0.04;
        mesh.position.set(x + 0.5, fy, y + 0.5);
        this.collisionDebugRoot.add(mesh);
        count += 1;
      }
    }
    console.info(
      `[render3d] collision debug (?debugCollision=1): ${count} blocked tiles (${rockTiles} rock/stone, ${world.rocks.length} rock meshes)`,
    );
  }

  private clearSightDebug(): void {
    const mats = new Set<THREE.Material>();
    let geo: THREE.BufferGeometry | null = null;
    for (const child of this.sightDebugRoot.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      geo = child.geometry;
      if (Array.isArray(child.material)) child.material.forEach((m) => mats.add(m));
      else mats.add(child.material);
    }
    this.sightDebugRoot.clear();
    geo?.dispose();
    for (const m of mats) m.dispose();
    this.sightDebugRoot.visible = false;
  }

  /** Yellow = in sight, grey = explored but not currently visible. */
  private updateSightDebug(world: World, mx: number, my: number): void {
    world.updateSight({ x: mx, y: my });
    let knownCount = 0;
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        if (world.known[y]![x] !== null) knownCount += 1;
      }
    }
    const key = `${mx},${my},${knownCount},${world.getVisibleTiles().length}`;
    if (key === this.sightDebugKey) return;
    this.sightDebugKey = key;

    this.clearSightDebug();
    this.sightDebugRoot.visible = true;

    const geo = new THREE.PlaneGeometry(0.92, 0.92);
    geo.rotateX(-Math.PI / 2);
    const yellow = new THREE.MeshBasicMaterial({
      color: 0xffe066,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      depthTest: false,
    });
    const grey = new THREE.MeshBasicMaterial({
      color: 0x888888,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      depthTest: false,
    });

    let visibleN = 0;
    let exploredN = 0;
    for (let y = 0; y < world.size; y++) {
      for (let x = 0; x < world.size; x++) {
        const known = world.known[y]![x] !== null;
        const vis = world.isVisible(x, y);
        if (!known && !vis) continue;
        const mat = vis ? yellow : grey;
        if (vis) visibleN += 1;
        else exploredN += 1;
        const mesh = new THREE.Mesh(geo, mat);
        const fy = this.env.sampleSurfaceY(x + 0.5, y + 0.5) + 0.05;
        mesh.position.set(x + 0.5, fy, y + 0.5);
        this.sightDebugRoot.add(mesh);
      }
    }
    console.info(
      `[render3d] sight debug (?debugSight=1): visible=${visibleN} explored=${exploredN} radius=${SIGHT_RADIUS}`,
    );
  }

  private clearPingDebug(): void {
    const mats = new Set<THREE.Material>();
    let geo: THREE.BufferGeometry | undefined;
    for (const child of this.pingDebugRoot.children) {
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) geo = mesh.geometry;
      if (Array.isArray(mesh.material)) for (const m of mesh.material) mats.add(m);
      else if (mesh.material) mats.add(mesh.material);
    }
    this.pingDebugRoot.clear();
    geo?.dispose();
    for (const m of mats) m.dispose();
    this.pingDebugRoot.visible = false;
  }

  /** Cyan tile markers on god-created springs (`?debugPing=1`). */
  private updatePingDebug(world: World): void {
    const springs = world.listGodSprings();
    const key = springs.map((p) => `${p.x},${p.y}`).join('|');
    if (key === this.pingDebugKey) return;
    this.pingDebugKey = key;

    this.clearPingDebug();
    if (springs.length === 0) return;
    this.pingDebugRoot.visible = true;

    const geo = new THREE.PlaneGeometry(0.85, 0.85);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x3dd6f5,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      depthTest: false,
    });
    for (const p of springs) {
      const mesh = new THREE.Mesh(geo, mat);
      const fy = this.env.sampleSurfaceY(p.x + 0.5, p.y + 0.5) + 0.06;
      mesh.position.set(p.x + 0.5, fy, p.y + 0.5);
      this.pingDebugRoot.add(mesh);
    }
  }

  /** Lightning nearby or burning trees close by → brief run. */
  private updateScare(man: Man, world: World): boolean {
    const now = performance.now() / 1000;
    const mx = this.displayReady ? this.manCtrl.displayTileX : man.x;
    const my = this.displayReady ? this.manCtrl.displayTileY : man.y;

    if (now < this.scareUntil) {
      const d = Math.hypot(mx - this.scareAt.x, my - this.scareAt.y);
      if (d <= SCARE_LIGHTNING_RADIUS) return true;
    }

    const ix = Math.round(mx);
    const iy = Math.round(my);
    const r = SCARE_FIRE_RADIUS;
    for (let y = iy - r; y <= iy + r; y++) {
      for (let x = ix - r; x <= ix + r; x++) {
        if (!world.inBounds(x, y)) continue;
        if (world.tiles[y]![x] !== 'burningTree') continue;
        if ((x - mx) * (x - mx) + (y - my) * (y - my) <= r * r) return true;
      }
    }
    return false;
  }

  /**
   * Map sim action → clip. Locomotion wins while the display is moving;
   * on arrival fade to idle (or occasional look-around idle if present).
   */
  private applyManAnim(
    man: Man,
    locoSpeed: number,
    scared: boolean,
    arrived: boolean,
    dt: number,
    moving = locoSpeed > 0.04,
  ): void {
    if (this.clipMode !== 'multi' || !this.mixer || !this.manActions.has('idle')) return;

    const key = this.resolveManAnimKey(man, locoSpeed, scared, arrived);
    const next = this.manActions.get(key) ?? this.manActions.get('idle');
    if (!next) return;

    if (dt > 0) {
      let movementVoice: MovementVoice | null = null;
      if (moving && !this.suppressManVoice) {
        if (key === 'run') movementVoice = 'run';
        if (key === 'walk' || key === 'sickWalk') movementVoice = 'walk';
      }
      this.updateManMovementVoice(movementVoice, dt);
    }

    if (LOCO_KEYS.has(key)) {
      // timeScale = real ground speed / this clip's native stance-foot speed.
      // Run vs walk follows the active clip (run only while scared, the faster gait).
      const native = key === 'run' ? RUN_CLIP_NATIVE_SPEED : WALK_CLIP_NATIVE_SPEED;
      if (locoSpeed > 0.04) {
        const playback =
          key === 'run'
            ? RUN_ANIM_PLAYBACK
            : key === 'walk' || key === 'sickWalk'
              ? WALK_ANIM_PLAYBACK
              : 1;
        const paced = (locoSpeed / native) * playback;
        const target = THREE.MathUtils.clamp(
          paced,
          LOCO_TIMESCALE_MIN,
          LOCO_TIMESCALE_MAX,
        );
        if (!this.locoSnapped) {
          this.locoTimeScale = target;
          this.locoSnapped = true;
        } else {
          const alpha = 1 - Math.exp(-Math.max(0, dt) / LOCO_TIMESCALE_TAU);
          this.locoTimeScale += (target - this.locoTimeScale) * alpha;
        }
        this.mixer.timeScale = this.locoTimeScale;
      } else if (!this.locoSnapped) {
        // Held for look-ahead: don't play the stride until the body actually moves.
        this.mixer.timeScale = 0;
      }
    } else {
      this.mixer.timeScale = 1;
      this.locoTimeScale = 1;
      this.locoSnapped = false;
    }

    if (key === this.animKey) {
      // Keep the active loco action enabled even if a fade left weight low.
      if (LOCO_KEYS.has(key) && next.getEffectiveWeight() < 0.5) {
        next.enabled = true;
        next.setEffectiveWeight(1);
        if (!next.isRunning()) next.play();
      }
      return;
    }
    const prevKey = this.animKey;
    const prev = prevKey ? this.manActions.get(prevKey) : undefined;
    this.animKey = key;
    this.cueManVoice(key);

    next.enabled = true;
    if (prev && prev !== next) {
      next.reset().setEffectiveWeight(1).play();
      prev.crossFadeTo(next, LOCO_FADE, false);
    } else {
      for (const action of this.manActions.values()) {
        if (action === next) continue;
        action.fadeOut(LOCO_FADE);
      }
      next.reset().setEffectiveWeight(1).fadeIn(LOCO_FADE).play();
    }
  }

  private updateManMovementVoice(kind: MovementVoice | null, dt: number): void {
    if (!ENABLE_MAN_MOVEMENT_VOICE) {
      if (this.movementVoice) {
        gameAudio.stopManMovementVoice();
        this.movementVoice = null;
        this.movementVoiceWait = 0;
      }
      return;
    }
    if (this.movementVoice !== kind) {
      gameAudio.stopManMovementVoice();
      this.movementVoice = kind;
      this.movementVoiceWait = kind ? MOVEMENT_VOICE_TIMING[kind].first : 0;
    }
    if (!kind) return;
    this.movementVoiceWait -= dt;
    if (this.movementVoiceWait > 0) return;
    // Retry soon if an action is still using the voice channel.
    this.movementVoiceWait = gameAudio.playManVoice(kind) ? MOVEMENT_VOICE_TIMING[kind].repeat : 0.25;
  }

  /** Play matching `the_man` SFX for the active clip (gated inside gameAudio). */
  private cueManVoice(key: ManAnimKey): void {
    if (this.suppressManVoice) return;
    const kind = manVoiceForAnim(key);
    if (!kind) return;
    if (kind === 'idle') {
      if (this.skipNextIdleVoice) {
        this.skipNextIdleVoice = false;
        return;
      }
      // Idle mmm only sometimes so stands aren't chatty.
      if (Math.random() > 0.35) return;
    }
    gameAudio.playManVoice(kind);
  }

  /** Once per second while moving: clip names, active action, weight. */
  private maybeLogAnim(dt: number, locoSpeed: number): void {
    if (locoSpeed <= 0.04) {
      this.animLogAcc = 0;
      return;
    }
    this.animLogAcc += dt;
    if (this.animLogAcc < 1) return;
    this.animLogAcc = 0;
    const key = this.animKey ?? 'none';
    const action = this.animKey ? this.manActions.get(this.animKey) : undefined;
    const weight = action ? action.getEffectiveWeight() : 0;
    const running = action?.isRunning() ?? false;
    const clip = action?.getClip().name ?? '-';
    const keys = [...this.manActions.keys()].join(',');
    console.info(
      `[render3d] anim moving: active=${key} clip="${clip}" weight=${weight.toFixed(2)} running=${running} timeScale=${(this.mixer?.timeScale ?? 0).toFixed(2)} loco=${locoSpeed.toFixed(2)} clips=[${keys}]`,
    );
  }

  /**
   * `?debugLoco=1`: once per second, log ground speed, active clip, that clip's
   * native speed, mixer timeScale, and stance-foot world drift for the latest
   * plant (metres; 0.02 is about 2 cm).
   */
  private sampleLocoDebug(dt: number, locoSpeed: number): void {
    if (!this.debugLoco) return;
    this.trackStanceSlip(dt);
    this.debugLocoAcc += dt;
    if (this.debugLocoAcc < 1) return;
    this.debugLocoAcc = 0;
    const key = this.animKey ?? 'none';
    const native =
      key === 'run' ? RUN_CLIP_NATIVE_SPEED : key === 'walk' ? WALK_CLIP_NATIVE_SPEED : 0;
    console.info(
      `[render3d] loco debug groundSpeed=${locoSpeed.toFixed(3)} clip=${key} native=${native.toFixed(2)} timeScale=${(this.mixer?.timeScale ?? 0).toFixed(3)} footSlip=${this.slipReady ? this.lastFootSlip.toFixed(3) : 'n/a'}`,
    );
  }

  /**
   * Peak world-XZ drift of the planted toe from where the stance began.
   * A frame that skips most of a plant (high sim speed × a long dt) is ignored
   * so a missed step is not reported as metres of slip.
   */
  private trackStanceSlip(dt: number): void {
    const clipStep = dt * (this.mixer?.timeScale ?? 1);
    if (clipStep > 0.45) {
      this.stancePlant = null;
      return;
    }
    const ground = this.manGroup.position.y;
    this.manGroup.updateMatrixWorld(true);
    let best = -1;
    let bestY = Infinity;
    for (let i = 0; i < this.toeBones.length; i++) {
      const bone = this.toeBones[i];
      if (!bone) continue;
      const p = this.toeWorld[i]!;
      bone.getWorldPosition(p);
      if (p.y - ground < STANCE_TOE_LIFT && p.y < bestY) {
        best = i;
        bestY = p.y;
      }
    }
    if (best < 0) {
      if (this.stancePlant) {
        this.lastFootSlip = this.stancePlant.slip;
        this.slipReady = true;
      }
      this.stancePlant = null;
      return;
    }
    const p = this.toeWorld[best]!;
    if (!this.stancePlant || this.stancePlant.side !== best) {
      if (this.stancePlant) {
        this.lastFootSlip = this.stancePlant.slip;
        this.slipReady = true;
      }
      this.stancePlant = { side: best, x: p.x, z: p.z, slip: 0 };
      return;
    }
    const drift = Math.hypot(p.x - this.stancePlant.x, p.z - this.stancePlant.z);
    if (drift > this.stancePlant.slip) this.stancePlant.slip = drift;
  }

  private resolveManAnimKey(
    man: Man,
    locoSpeed: number,
    scared: boolean,
    arrived: boolean,
  ): ManAnimKey {
    if (this.forcedAnimKey && this.manActions.has(this.forcedAnimKey)) {
      return this.forcedAnimKey;
    }
    if (!man.alive || man.action === 'dead') {
      return this.manActions.has('die') ? 'die' : 'idle';
    }
    // Stationary poses beat locomotion so pick/eat aren't overridden by lag.
    switch (man.action) {
      case 'drink':
        return this.manActions.has('drink') ? 'drink' : 'idle';
      case 'eat':
        return this.manActions.has('eat')
          ? 'eat'
          : this.manActions.has('drink')
            ? 'drink'
            : 'idle';
      case 'sleep':
        return this.manActions.has('sleep') ? 'sleep' : 'idle';
      case 'gather':
      case 'craft':
        return this.manActions.has('pick') ? 'pick' : 'idle';
      default:
        break;
    }
    // Even the final, short displacement must still play a locomotion clip.
    const wasLoco = this.animKey !== null && LOCO_KEYS.has(this.animKey);
    const wantLoco = locoSpeed > 0 || (!arrived && (wasLoco || man.moving || man.action === 'walk'));
    if (wantLoco) {
      if (scared && this.manActions.has('run')) return 'run';
      if (man.isSick && this.manActions.has('sickWalk')) return 'sickWalk';
      if (this.manActions.has('walk')) return 'walk';
      if (this.manActions.has('run')) return 'run';
      return 'idle';
    }
    return this.pickIdleVariant(man);
  }

  private get canTravelInForcedAnimation(): boolean {
    return this.forcedAnimKey === null || LOCO_KEYS.has(this.forcedAnimKey);
  }

  /** Prefer a look-around idle clip when the pack has one (seeded rare use). */
  private pickIdleVariant(man: Man): ManAnimKey {
    if (!this.manActions.has('look')) return 'idle';
    // ~18% of idle stands use look-around; stable per tile so it isn't noisy.
    let h =
      (Math.imul(man.x + 3, 0x27d4eb2d) ^ Math.imul(man.y + 7, 0x165667b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
    return (h >>> 0) / 4294967296 < 0.18 ? 'look' : 'idle';
  }

  /** Textured (or tinted) MeshDefaultMaterial for a world_assets mesh. */
  private makeWorldPropMaterial(
    asset: FittedWorldMesh,
    fallback: number,
  ): MeshDefaultMaterial {
    if (asset.map) {
      asset.map.colorSpace = THREE.SRGBColorSpace;
      asset.map.flipY = false;
      asset.map.needsUpdate = true;
      return this.makePropMaterial('#ffffff', asset.map);
    }
    const hex =
      asset.tint != null
        ? `#${asset.tint.toString(16).padStart(6, '0')}`
        : `#${fallback.toString(16).padStart(6, '0')}`;
    return this.makePropMaterial(hex);
  }

  private async loadProps(
    onProgress?: (ratio: number) => void,
  ): Promise<void> {
    onProgress?.(0.15);
    // Prefer `world_assets` (rocks / stumps) loaded with the environment pack.
    const wa = this.env.getWorldAssets();
    if (wa) {
      if (wa.rocks.length) {
        for (const geo of this.stoneGeometries) geo.dispose();
        this.stoneGeometries.length = 0;
        for (const mat of this.stoneMaterials) mat.dispose();
        this.stoneMaterials.length = 0;

        for (const [variant, rock] of wa.rocks.entries()) {
          const size = rock.geometry.boundingBox!.getSize(new THREE.Vector3());
          const width = Math.max(size.x, size.z);
          const flat = size.y > 1e-4 && width / size.y > 2.2;
          size.multiplyScalar(Math.min(1, ROCK_MAX_WIDTH / width));
          const geo = createRockGeometry(variant, size, flat);
          this.stoneGeometries.push(geo);
          this.ownedGeos.push(geo);
          this.stoneMaterials.push(this.makeRockMaterial());
        }
        this.propGeometry.set('stone', this.stoneGeometries[0]!);
        this.useProceduralRocks = true;
        console.info(`[render3d] world_assets rocks ×${wa.rocks.length}`);
      }
      if (wa.stump) {
        this.propGeometry.set('stump', wa.stump.geometry);
        this.ownedGeos.push(wa.stump.geometry);
        this.propMaterial.set('stump', this.makeWorldPropMaterial(wa.stump, PaletteHex.trunk));
        console.info('[render3d] world_assets tree_stump');
      }
      if (wa.burntStump) {
        this.propGeometry.set('burntStump', wa.burntStump.geometry);
        this.ownedGeos.push(wa.burntStump.geometry);
        this.propMaterial.set(
          'burntStump',
          this.makeWorldPropMaterial(wa.burntStump, PaletteHex.burntTrunk),
        );
        console.info('[render3d] world_assets burnt_stump');
      }
    }

    onProgress?.(0.45);
    // Optional extras from `/models/props` (campfire, etc.).
    const urls = (await listPropUrls()).filter((url) => {
      const stem = url.split('/').pop()?.replace(/\.glb$/i, '') ?? '';
      return kindsForStem(stem) !== null;
    });
    let fetched = 0;
    const buffers = await Promise.all(
      urls.map(async (url) => {
        const buf = await fetchGlb(url);
        fetched += 1;
        if (urls.length > 0) {
          onProgress?.(0.45 + 0.4 * (fetched / urls.length));
        }
        return { url, buf };
      }),
    );
    const loaded = buffers.filter((row): row is { url: string; buf: ArrayBuffer } => row.buf !== null);
    if (!loaded.length) {
      if (!wa?.rocks.length && !wa?.stump) {
        console.info('[render3d] no prop GLBs — procedural rocks / box props');
      }
      onProgress?.(1);
      return;
    }
    const claimed = new Set<PropKind>();
    if (wa?.stump) claimed.add('stump');
    if (wa?.burntStump) claimed.add('burntStump');
    if (wa?.rocks.length) claimed.add('stone');
    for (const row of loaded) {
      const stem = row.url.split('/').pop()?.replace(/\.glb$/i, '') ?? '';
      const kinds = kindsForStem(stem)?.filter((kind) => !claimed.has(kind));
      if (!kinds?.length) continue;
      try {
        const gltf = await parseGlb(row.buf);
        const height = PROP_HEIGHT[kinds[0]!] ?? 1;
        const geo = collectGeometry(gltf.scene, height);
        if (!geo) continue;
        this.ownedGeos.push(geo);
        for (const kind of kinds) {
          this.propGeometry.set(kind, geo);
          claimed.add(kind);
          if (kind === 'stone') this.useProceduralRocks = false;
        }
        console.info(`[render3d] prop ${stem}.glb → ${kinds.join(', ')}`);
      } catch (err) {
        console.warn(`[render3d] failed ${row.url}`, err);
      }
    }
    onProgress?.(1);
  }
}

function backendName(renderer: THREE.WebGPURenderer): string {
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean };
  return backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
}

/** Only the props Environment does not own (no trees / bushes). */
function propKindOf(type: TileType): PropKind | null {
  switch (type) {
    case 'stone':
      return 'stone';
    case 'stump':
      return 'stump';
    case 'burntStump':
      return 'burntStump';
    case 'campfire':
      return 'campfire';
    default:
      return null;
  }
}

function kindsForStem(stem: string): PropKind[] | null {
  const s = stem.toLowerCase().replace(/[_-]/g, '');
  if (s.includes('burning') || s.includes('tree') || s.includes('pine') || s.includes('oak')) {
    return null;
  }
  if (s.includes('bush') || s.includes('berry') || s.includes('shrub')) return null;
  if (s.includes('camp') || s === 'fire') return ['campfire'];
  if (s.includes('rock') || s.includes('stone') || s.includes('boulder')) return ['stone'];
  if (s.includes('stump') || s.includes('log')) return ['stump', 'burntStump'];
  return null;
}

async function listPropUrls(): Promise<string[]> {
  const defaults = [
    '/models/props/rock.glb',
    '/models/props/stone.glb',
    '/models/props/boulder.glb',
    '/models/props/stump.glb',
    '/models/props/campfire.glb',
    '/models/props/fire.glb',
  ];
  try {
    const res = await fetch('/models/props/index.json');
    if (!res.ok) return defaults;
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return defaults;
    const extra = data
      .filter((name): name is string => typeof name === 'string' && name.endsWith('.glb'))
      .map((name) => `/models/props/${name.replace(/^\/+/, '')}`);
    return [...new Set([...extra, ...defaults])];
  } catch {
    return defaults;
  }
}

async function fetchGlb(url: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (type.includes('text/html')) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 20) return null;
    const magic = new Uint8Array(buf, 0, 4);
    if (magic[0] !== 0x67 || magic[1] !== 0x6c || magic[2] !== 0x54 || magic[3] !== 0x46) {
      return null;
    }
    return buf;
  } catch {
    return null;
  }
}

function parseGlb(buf: ArrayBuffer): Promise<GLTF> {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => {
    loader.parse(buf, '', (gltf) => resolve(gltf), (err) => reject(err));
  });
}

function collectGeometry(root: THREE.Object3D, targetHeight: number): THREE.BufferGeometry | null {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry.clone();
    geo.applyMatrix4(mesh.matrixWorld);
    parts.push(geo);
  });
  if (!parts.length) return null;
  let merged: THREE.BufferGeometry = parts[0]!;
  if (parts.length > 1) {
    const combined = mergeGeometries(parts, false);
    if (combined) {
      for (const geo of parts) geo.dispose();
      merged = combined;
    }
  }
  return fitGrounded(merged, targetHeight);
}

function fitGrounded(geo: THREE.BufferGeometry, targetHeight: number): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  if (!box) return geo;
  const h = Math.max(1e-4, box.max.y - box.min.y);
  geo.scale(targetHeight / h, targetHeight / h, targetHeight / h);
  geo.computeBoundingBox();
  const fitted = geo.boundingBox;
  if (!fitted) return geo;
  geo.translate(
    -((fitted.min.x + fitted.max.x) / 2),
    -fitted.min.y,
    -((fitted.min.z + fitted.max.z) / 2),
  );
  return geo;
}

function pickManClip(gltf: GLTF, prefer: RegExp): THREE.AnimationClip | null {
  return gltf.animations.find((clip) => prefer.test(clip.name)) ?? gltf.animations[0] ?? null;
}

/** Drop mesh/GPU data from a throwaway GLTF scene after its clips are cloned. */
function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const key of Object.keys(mat) as (keyof typeof mat)[]) {
        const value = mat[key] as { isTexture?: boolean; dispose?: () => void } | undefined;
        if (value && value.isTexture && typeof value.dispose === 'function') value.dispose();
      }
      mat.dispose();
    }
  });
}

/** Root / hips nodes whose translation tracks would slide the whole model. */
function rootMotionLocks(model: THREE.Object3D): Set<string> {
  const locked = new Set<string>();
  if (model.name) locked.add(model.name);
  model.traverse((obj) => {
    if (!obj.name) return;
    // Scene direct children (Armature) + Mixamo hips (sanitized mixamorigHips).
    if (obj.parent === model) locked.add(obj.name);
    if (/hips$/i.test(obj.name) || /^armature$/i.test(obj.name)) locked.add(obj.name);
  });
  return locked;
}

function fitManHeight(model: THREE.Object3D, targetHeight: number): void {
  model.position.set(0, 0, 0);
  model.rotation.set(0, 0, 0);
  model.scale.set(1, 1, 1);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const h = Math.max(1e-4, box.max.y - box.min.y);
  model.scale.setScalar(targetHeight / h);
  model.updateMatrixWorld(true);
  const fitted = new THREE.Box3().setFromObject(model);
  model.position.set(
    -((fitted.min.x + fitted.max.x) / 2),
    -fitted.min.y,
    -((fitted.min.z + fitted.max.z) / 2),
  );
}

/**
 * Strip horizontal root motion: drop Armature/root position tracks; keep hips
 * position but pin every key's x/z to bind (preserve clip Y for sleep/die).
 */
function inplaceClip(
  clip: THREE.AnimationClip,
  locked: Set<string>,
  hipsBindXZ: { x: number; z: number } | null,
): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  let changed = false;
  for (const track of clip.tracks) {
    if (!track.name.endsWith('.position')) {
      tracks.push(track);
      continue;
    }
    const node = track.name.slice(0, track.name.lastIndexOf('.'));
    if (/hips$/i.test(node) && hipsBindXZ) {
      const next = track.clone();
      const values = next.values;
      for (let i = 0; i < values.length; i += 3) {
        values[i] = hipsBindXZ.x;
        values[i + 2] = hipsBindXZ.z;
        // values[i + 1] = clip Y (lying / bob)
      }
      tracks.push(next);
      changed = true;
      continue;
    }
    if (locked.has(node)) {
      changed = true;
      continue;
    }
    tracks.push(track);
  }
  if (!changed) return clip;
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
