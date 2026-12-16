import { gameAudio } from '../audio';
import { DialoguePlayer, type DialogueLine } from '../dialoguePlayer';
import { unlockDialogueSpeech } from '../speech';
import { formatGameClock, GAME_MINUTE_HOURS, realMsToGameHours } from '../iso';
import { PhotoCapture } from '../photoCapture';
import {
  applyGameState,
  captureGameState,
  clearAutosave,
  downloadGameState,
  parseGameStateJson,
  readAutosave,
  writeAutosave,
  type GameState,
} from '../save';
import { CinematicPanel } from '../cinematic/cinematicPanel';
import { CinematicDialogue } from '../cinematic/cinematicDialogue';
import { TabCapture } from '../cinematic/tabCapture';
import { CINE_PART_FRAMES, downloadBlob, planCineDayRange, runOfflineCapture, writeCinePart } from '../cinematic/offlineCapture';
import type { CineRecordOptions } from '../cinematic/types';
import { canQueueGodEmpty, queueGodEmpty } from '../godEmpty';
import { queueGodPing } from '../godPing';
import { MainMenu, PauseMenu } from '../mainMenu';
import type { SimStepEvent } from '../simCore';
import {
  applyGodStrike,
  clockLabel,
  createSimCore,
  revealStartCore,
  START_GAME_HOURS,
  stepSimMinute,
  type SimCore,
} from '../simCore';
import { createEditorSim, EDITOR_WORLD_SEED } from '../editor/createEditorSim';
import { EditorDocument } from '../editor/editorDocument';
import { MapEditorPanel } from '../editor/mapEditorPanel';
import { loadStory } from '../story/loadStory';
import { DEFAULT_GENESIS } from '../story/genesis';
import { GenesisIntro } from '../story/genesisIntro';
import { loadStoryIndex } from '../story/storyIndex';
import { StoryDirector } from '../story/storyDirector';
import { EpisodeOne } from '../story/episodeOne';
import {
  StoryLoadError,
  type LoadedStory,
  type StoryMap,
} from '../story/types';
import { replyToGod } from '../godChat';
import { GOD_MODE, Ui, type GodWeatherMode } from '../ui';
import {
  readDebugGodFlag,
  readDebugPingFlag,
  readFastFlag,
  readNoIntroFlag,
  readPlayFlag,
  readRecFlag,
  readStoryFlag,
  shouldSkipMainMenu,
  speedFromKey,
} from '../urlFlags';
import { VideoCapture } from '../videoCapture';
import {
  DEFAULT_SEED,
  TILE_LABELS,
  type TileType,
  type World,
} from '../world';
import { Renderer3D, type RenderStats } from './Renderer3D';
import type { EnvQuality, EnvSyncExtras } from './env';
import {
  gameHoursToProgress,
  progressToGameHours,
  PRESET_HOURS,
  type DayPresetName,
} from './env/dayCycles';
import {
  DEFAULT_VIEW_SETTINGS,
  loadViewSettings,
  saveViewSettings,
  type ViewSettings,
  type WeatherPreview,
} from './viewSettings';

declare global {
  interface Window {
    __R3D?: {
      getStats: () => RenderStats;
      setZoom: (z: number) => void;
      setQuality: (q: EnvQuality) => void;
      applyView: (patch: Partial<ViewSettings>) => void;
      getDayProgress: () => number;
      isNight: () => boolean;
      focusAt: (x: number, z: number) => void;
      findCoastViews: () => {
        shore: { x: number; z: number };
        pond: { x: number; z: number };
        edge: { x: number; z: number };
      } | null;
      /** Dev only: force environment inputs (hour, weather) and fire a visual bolt. */
      debugEnv?: (extras: EnvSyncExtras | null) => void;
      debugStrike?: () => void;
      maxZoom: number;
      debugScene: () => {
        meshes: number;
        instanced: number;
        objects: number;
      };
    };
  }
}

const MAX_STEPS_PER_FRAME = 12_000;
/** Main-menu backdrop zoom loop (0 = far, 1 = near). */
const MENU_ZOOM_FAR = 0.3;
const MENU_ZOOM_NEAR = 0.5;
const MENU_ZOOM_MID = (MENU_ZOOM_FAR + MENU_ZOOM_NEAR) * 0.5;

/**
 * Pick a local puddle-in-the-trees spot for the menu camera (not map centre).
 */
function findMenuScenicFocus(world: {
  size: number;
  get(x: number, y: number): string | null;
}): { x: number; z: number; theta: number } {
  const size = world.size;
  let best: { x: number; z: number; score: number } | null = null;
  for (let y = 3; y < size - 3; y++) {
    for (let x = 3; x < size - 3; x++) {
      if (world.get(x, y) !== 'freshwater') continue;
      let trees = 0;
      let water = 0;
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const t = world.get(x + dx, y + dy);
          if (t === 'tree' || t === 'burningTree') trees += 1;
          if (t === 'freshwater') water += 1;
        }
      }
      // Small/medium puddle with trees — skip open lake interiors.
      if (trees < 4 || water > 40) continue;
      const score = trees * 4 + Math.min(water, 14);
      if (!best || score > best.score) {
        best = { x: x + 0.5, z: y + 0.5, score };
      }
    }
  }
  if (best) {
    return { x: best.x, z: best.z, theta: Math.PI * 0.35 };
  }
  for (let y = 2; y < size - 2; y++) {
    for (let x = 2; x < size - 2; x++) {
      if (world.get(x, y) === 'freshwater') {
        return { x: x + 0.5, z: y + 0.5, theta: Math.PI * 0.35 };
      }
    }
  }
  return { x: size * 0.5, z: size * 0.5, theta: Math.PI * 0.25 };
}

/**
 * Sole client: same sim (`createSimCore` / `stepSimMinute`), drawn with three.js.
 */
export async function runRenderer3D(
  appRoot: HTMLElement,
  onBootProgress?: (ratio: number, label: string) => void,
): Promise<void> {
  const report = onBootProgress ?? (() => {});
  appRoot.innerHTML = '';
  const canvasHost = document.createElement('div');
  canvasHost.id = 'stage';
  const playSidebar = document.createElement('div');
  playSidebar.id = 'play-sidebar';
  appRoot.append(canvasHost, playSidebar);
  const genesisIntro = new GenesisIntro();

  let viewSettings: ViewSettings = loadViewSettings();
  /** `?time=HH:MM` freezes the sim clock and day-cycle lighting. */
  const timeLockHours = readTimeLock();
  if (timeLockHours !== null) {
    viewSettings = {
      ...viewSettings,
      timeMode: 'manual',
      dayProgress: gameHoursToProgress(timeLockHours),
      freezeTime: true,
    };
    console.info(`[render3d] time lock ?time= → ${formatTimeLock(timeLockHours)} (frozen)`);
  }
  let quality: EnvQuality = viewSettings.grassQuality ?? 'high';
  report(0.12, 'Creating renderer…');
  const view = new Renderer3D(canvasHost, quality);
  await view.init((p, label) => report(0.12 + p * 0.86, label));
  report(0.99, 'Starting…');

  // presentDialogue(text=null) starts pose only before wait_until_dialogue_says.
  let episodeDialoguePose = false;
  let waitingForEpisodeStand = false;
  const dialogue = new DialoguePlayer(
    (text, anim, animForMs, animLoop) => {
      if (anim && sim?.episode) {
        if (anim === 'wakeStand') waitingForEpisodeStand = false;
        episodeDialoguePose = !(waitingForEpisodeStand && anim === 'wakeLook');
      }
      view.presentDialogue(text, anim, animForMs, animLoop);
    },
    () => {
      view.clearDialogue();
      if (episodeDialoguePose) view.setForcedManAnim(null);
      episodeDialoguePose = false;
    },
  );
  /** Opening VO: man sleeps and sim is frozen until lines finish. */
  let storyIntroHold = false;
  /** God-chat reply held over the man's head (ms wall clock). */
  let godChatThought: { text: string; until: number } | null = null;

  const beginStoryIntroHold = (): void => {
    storyIntroHold = true;
    if (sim?.man?.alive) {
      sim.man.action = 'sleep';
    }
    view.setForcedManAnim('sleep', { silent: true });
  };

  const endStoryIntroHold = (): void => {
    if (!storyIntroHold) return;
    storyIntroHold = false;
    view.setForcedManAnim(null);
    if (sim?.man?.alive) {
      sim.man.action = 'idle';
    }
  };

  dialogue.setOnIdle(() => {
    endStoryIntroHold();
  });

  const storyFlag = readStoryFlag();
  const playFlag = readPlayFlag();
  const skipMainMenu = shouldSkipMainMenu();
  /** `menu` = title; `play` = Adventure/Story/empty Play; `edit` = map editor. */
  let appMode: 'menu' | 'play' | 'edit' = skipMainMenu ? 'play' : 'menu';
  let paused = false;
  let extrasOverride: EnvSyncExtras | null = null;
  let speed = readFastFlag() ? 10 : 1;
  let sim!: SimCore;
  let hourAcc = 0;
  let diedLogged = false;
  let strikeMode = false;
  let pingMode = false;
  /** God-panel weather override; `auto` defers to View / sim. */
  let godWeather: GodWeatherMode = 'auto';
  let godThunderAcc = 0;
  let godThunderNext = 4;
  const debugPing = readDebugPingFlag();
  const debugGod = readDebugGodFlag();
  let pendingTilesDirty = false;
  let recording = readRecFlag();
  let lastAutosaveHour = -1;
  /** Previous man render position (tiles), for velocity (grass push, foliage). */
  let prevPos: { x: number; y: number } | null = null;
  /** Offline cinematic / still capture owns the sim+renderer while true. */
  let cineBusy = false;
  let cineStop = false;
  let storyLoading = false;
  let cineCancel = false;
  /** Menu backdrop: slow zoom-in / zoom-out loop phase (seconds). */
  let menuZoomT = 0;
  /** Active Story pack (null in Adventure). */
  let activeStory: LoadedStory | null = null;
  let activeStoryTitle: string | null = null;
  let storyDirector: StoryDirector | null = null;
  /** Cached `/stories/index.json` titles by id (for HUD + URL boots). */
  let storyTitles = new Map<string, string>();
  let storyTitlesReady = false;
  /** Live editor document (null outside edit / editor-test). */
  let editorDoc: EditorDocument | null = null;
  /** When set, Esc from play returns to the editor with this doc. */
  let editorReturnDoc: EditorDocument | null = null;
  let editorPainting = false;
  let editorStrokeDirty = false;
  let editorSpacePan = false;
  /** When set, next edit-mode click places a timeline ping tile. */
  let editorAwaitingPing:
    | { tick: number; editIndex: number | null }
    | null = null;
  /** Menu Play: empty Three.js environment (no sim). */
  let emptyPlayActive = false;
  let storyPlayActive = false;
  /** WASD held keys for empty Play free-move. */
  const emptyPlayKeys = {
    w: false,
    a: false,
    s: false,
    d: false,
    shift: false,
  };

  let video!: VideoCapture;
  let photo!: PhotoCapture;
  let cinePanel!: CinematicPanel;
  let mainMenu!: MainMenu;
  let pauseMenu!: PauseMenu;
  let editorPanel!: MapEditorPanel;

  let pendingContinue: GameState | null = null;
  // Autosave prompt only when skipping the menu (URL flags / direct test entry).
  // Story / empty Play always start fresh (no continue modal).
  if (skipMainMenu && !storyFlag && !playFlag) {
    const autosave = readAutosave();
    if (autosave && !readRecFlag()) {
      const choice = await offerContinue(appRoot, autosave);
      if (choice === 'continue') pendingContinue = autosave;
      else if (choice === 'new') clearAutosave();
    }
  }

  const setStrikeMode = (on: boolean): void => {
    strikeMode = on;
    if (on) {
      pingMode = false;
      ui.setPingMode(false);
    }
    ui.setStrikeMode(on);
    // Targeting clicks must not start a pan while recording or striking/pinging.
    view.setPanningEnabled(!storyPlayActive && !on && !pingMode && !recording);
  };

  const setPingMode = (on: boolean): void => {
    pingMode = on;
    if (on) {
      strikeMode = false;
      ui.setStrikeMode(false);
    }
    ui.setPingMode(on);
    view.setPanningEnabled(!storyPlayActive && !on && !strikeMode && !recording);
  };

  const applyRecordingMode = (on: boolean): void => {
    recording = on;
    ui.setRecordingMode(on);
    canvasHost.classList.toggle('rec-mode', on);
    document.getElementById('r3d-stats')?.classList.toggle('rec-hidden', on);
    if (on) {
      view.setFollow(true);
      view.setPanningEnabled(false);
      ui.setHoverLabel(null);
    } else {
      view.setPanningEnabled(!storyPlayActive && !strikeMode && !pingMode);
    }
  };

  const toggleVideoCapture = async (): Promise<void> => {
    if (!recording) applyRecordingMode(true);
    await video.toggle();
    ui.setVideoRecording(video.isRecording);
  };

  const applyViewPatch = (patch: Partial<ViewSettings>): void => {
    viewSettings = { ...viewSettings, ...patch };
    saveViewSettings(viewSettings);
    view.applyViewSettings(storyPlayActive
      ? { ...viewSettings, baseRatio: undefined, overview: false, orbit: false }
      : viewSettings);
    if (
      patch.freezeTime !== undefined ||
      patch.timeMode !== undefined ||
      patch.dayProgress !== undefined
    ) {
      applyTimeLock();
    }
    if (patch.grassQuality) {
      quality = patch.grassQuality;
      view.setQuality(quality);
      ui.setQuality(quality);
    }
    ui.applyViewSettingsToPanel(viewSettings as unknown as Record<string, unknown>);
  };

  const getMenuGraphics = () => ({
    qualityHigh: quality === 'high',
    shadows: viewSettings.shadowsEnabled,
    fog: viewSettings.fogEnabled,
    bloom: viewSettings.bloomStrength > 0.05,
  });

  const applyMenuGraphics = (patch: {
    qualityHigh?: boolean;
    shadows?: boolean;
    fog?: boolean;
    bloom?: boolean;
  }): void => {
    const next: Partial<ViewSettings> = {};
    if (patch.qualityHigh !== undefined) {
      next.grassQuality = patch.qualityHigh ? 'high' : 'low';
    }
    if (patch.shadows !== undefined) next.shadowsEnabled = patch.shadows;
    if (patch.fog !== undefined) next.fogEnabled = patch.fog;
    if (patch.bloom !== undefined) {
      next.bloomStrength = patch.bloom
        ? DEFAULT_VIEW_SETTINGS.bloomStrength
        : 0;
    }
    applyViewPatch(next);
  };

  const snapshot = (): GameState =>
    captureGameState(sim, speed, ui.getLogEntries());

  const exportSave = (): void => {
    downloadGameState(snapshot());
    ui.logEvent(clockLabel(sim), 'Game saved.');
  };

  const doAutosave = (): void => {
    writeAutosave(snapshot());
    lastAutosaveHour = Math.floor(sim.gameHours);
  };

  const applyLoadedState = (state: GameState): void => {
    const next = applyGameState(state);
    sim = next;
    hourAcc = 0;
    diedLogged = sim.diedLogged;
    setStrikeMode(false);
    applyTimeLock();
    lastAutosaveHour = Math.floor(sim.gameHours);
    writeSeed(sim.seed);
    ui.setSeed(sim.seed);
    ui.restoreLog(state.log);
    ui.clearGodChat();
    godChatThought = null;
    speed = Math.max(0, state.speed);
    view.syncStoryControls();
    ui.setSpeedExternal(speed, {
      onPauseToggle: () => {
        paused = !paused;
      },
      onSpeedChange: (nextSpeed) => {
        speed = Math.max(0, nextSpeed);
      },
      onFollowToggle: () => {},
      onLoadSeed: () => {},
      onNewWorld: () => {},
    });
    view.setWorld(sim.world);
    view.setFollow(true);
    prevPos = null;
    pushHud(ui, sim);
    ui.logEvent(clockLabel(sim), 'Game loaded.');
  };

  const importSaveFile = async (file: File): Promise<void> => {
    try {
      const text = await file.text();
      const state = parseGameStateJson(text);
      applyLoadedState(state);
      writeAutosave(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ui.logMessage(clockLabel(sim), `Load failed: ${msg}`);
    }
  };

  const ui = new Ui(
    appRoot,
    pendingContinue?.seed ?? readSeed(),
    {
      onPauseToggle: () => {
        paused = !paused;
      },
      onSpeedChange: (next) => {
        speed = Math.max(0, next);
      },
      onFollowToggle: () => {
        if (recording) return;
        if (view.isFollowing()) view.setFollow(false);
        else view.setFollow(true);
      },
      onLoadSeed: (seed) => load(seed),
      onNewWorld: (seedFromInput) => {
        load(seedFromInput ?? rollSeed());
      },
      onStrikeToggle: GOD_MODE
        ? () => {
            setStrikeMode(!strikeMode);
          }
        : undefined,
      onPingToggle: GOD_MODE
        ? () => {
            setPingMode(!pingMode);
          }
        : undefined,
      onEmptyInventory: GOD_MODE
        ? () => {
            if (
              !queueGodEmpty(
                sim.pendingGodEmpties,
                sim.man,
                sim.gameHours,
              )
            ) {
              return;
            }
            if (debugGod) {
              console.info(
                `[godEmpty] queued tick=${sim.gameHours.toFixed(4)} items=${sim.man.inventory.length}`,
              );
            }
            ui.setEmptyEnabled(
              canQueueGodEmpty(sim.man, sim.pendingGodEmpties),
            );
          }
        : undefined,
      onGodWeather: GOD_MODE
        ? (mode) => {
            godWeather = mode;
            ui.setGodWeather(mode);
            godThunderAcc = 0;
            godThunderNext = 1.2 + Math.random() * 2;
          }
        : undefined,
      onGodChat: GOD_MODE
        ? (text) => {
            const reply = replyToGod(text, {
              thirst: sim.man.thirst,
              hunger: sim.man.hunger,
              energy: sim.man.energy,
              alive: sim.man.alive,
              action: sim.man.action,
              isSick: sim.man.isSick,
              isConfused: sim.brain.isConfused,
              decisionDetail: sim.brain.lastDecision.detail,
              inventoryCount: sim.man.inventory.length,
            });
            ui.appendGodChat('god', text);
            if (reply) {
              ui.appendGodChat('man', reply);
              godChatThought = {
                text: reply,
                until: performance.now() + Math.min(9000, 2200 + reply.length * 55),
              };
            }
            void gameAudio.unlock();
          }
        : undefined,
      onSave: () => exportSave(),
      onLoadFile: (file) => {
        void importSaveFile(file);
      },
      onRecModeToggle: () => {
        if (video.isRecording) {
          ui.logMessage(
            clockLabel(sim),
            'Stop video capture before leaving Recording Mode',
          );
          return;
        }
        applyRecordingMode(!recording);
      },
      onVideoToggle: () => {
        void toggleVideoCapture();
      },
      onClipsToggle: () => {
        if (!recording) {
          ui.logMessage(clockLabel(sim), 'Turn on Rec Mode first');
          return;
        }
        video.setClipsEnabled(!video.clipsEnabled);
        ui.setClipsEnabled(video.clipsEnabled);
      },
      onPhoto: () => {
        void photo.snap();
      },
      onVolume: (v) => {
        gameAudio.setMuted(false);
        gameAudio.setVolume(v);
        ui.setMuted(false);
      },
      onQualityToggle: () => {
        quality = quality === 'high' ? 'low' : 'high';
        viewSettings.grassQuality = quality;
        saveViewSettings(viewSettings);
        view.setQuality(quality);
        ui.setQuality(quality);
      },
      onViewSettingsChange: (patch) => {
        applyViewPatch(patch as Partial<ViewSettings>);
      },
      onViewSettingsReset: () => {
        applyViewPatch({ ...DEFAULT_VIEW_SETTINGS });
      },
    },
    { quality },
  );

  // Restore persisted mute / volume into the HUD (GameAudio loads prefs at construct).
  ui.setVolume(gameAudio.userVolume);
  ui.setMuted(gameAudio.muted);
  if (GOD_MODE) {
    view.setGodChatOpenHandler(() => ui.toggleGodChat());
    view.setGodWeatherBindHandler((btn) => ui.bindWeatherToggle(btn));
  }
  view.setEmptyPlayDiscoveryHandlers({
    onReset: () => ui.clearLog(),
    onDiscovery: (type, gameHours) => ui.logDiscovery(formatGameClock(gameHours), { type }),
  });
  view.setOnMuteChange((muted) => {
    ui.setMuted(muted);
    // Mute only silences VO — don't abort the intro sleep sequence.
    if (muted) gameAudio.stopDialogueClip();
    else dialogue.syncAudioPrefs();
  });

  video = new VideoCapture({
    getCanvas: () => view.canvas,
    host: canvasHost,
    parent: appRoot,
    getMeta: () => ({
      seed: sim.seed,
      episode: 1,
      dayStart: Math.floor(sim.gameHours / 24) + 1,
    }),
    getClock: () => clockLabel(sim),
    onLog: (msg) => ui.logEvent(clockLabel(sim), msg),
  });
  photo = new PhotoCapture({
    parent: appRoot,
    getCanvas: () => view.canvas,
    getMeta: () => ({
      seed: sim.seed,
      day: Math.floor(sim.gameHours / 24) + 1,
      clock: clockLabel(sim).replace(/^Day \d+\s+/, ''),
    }),
    beforeCapture: () => {
      appRoot.classList.add('photo-capturing');
      view.render();
    },
    afterCapture: () => appRoot.classList.remove('photo-capturing'),
    onLog: (msg) => ui.logEvent(clockLabel(sim), msg),
  });

  const syncManualMoveInput = (): void => {
    const x = Number(emptyPlayKeys.d) - Number(emptyPlayKeys.a);
    const z = Number(emptyPlayKeys.w) - Number(emptyPlayKeys.s);
    const length = Math.hypot(x, z) || 1;
    view.setEmptyPlayMoveInput(x / length, z / length, emptyPlayKeys.shift);
  };

  const syncGameThought = (): void => {
    const screen = view.getManThoughtScreen();
    if (godChatThought && performance.now() < godChatThought.until) {
      if (screen) ui.setThought(godChatThought.text, screen.x, screen.y);
      else ui.setThought(godChatThought.text);
      return;
    }
    godChatThought = null;
    if (!sim.brain.isConfused) ui.setThought(null);
    else if (screen) ui.setThought('...where did it all go?', screen.x, screen.y);
    else if (storyPlayActive) ui.setThought(null);
    else ui.setThought('...where did it all go?');
  };

  const storyPoisonedThisMinute = (previousSickness: number): boolean =>
    storyPlayActive && sim.man.action === 'eat' && sim.man.isSick &&
    sim.man.sickRemainingHours >= previousSickness;

  const syncWeatherThunder = (dt: number, storming: boolean, thundering: boolean): void => {
    const mode = godWeather === 'auto' ? viewSettings.weather : godWeather;
    if ((mode !== 'storm' && mode !== 'thunder') || (!storming && !thundering)) return;
    godThunderAcc += dt;
    if (godThunderAcc < godThunderNext) return;
    godThunderAcc = 0;
    godThunderNext = (storming ? 2.5 : 4.5) + Math.random() * (storming ? 5 : 8);
    const p = view.getEmptyPlayAudioOrigin() ?? sim.man.renderPos();
    view.strikeLightning(p.x + (Math.random() - 0.5) * 12, p.y + (Math.random() - 0.5) * 12);
    gameAudio.playThunder(0.3 + Math.random() * 0.45, storming ? 0.48 : 0.28);
  };

  const cancelCinematicCapture = (): void => {
    cineCancel = true;
    cinePanel.dismissPartDownload();
    cinePanel.setStatus('Cancelling…');
  };

  const startCinematicCapture = async (opts: CineRecordOptions): Promise<void> => {
    if (cineBusy) return;
    if (storyLoading) {
      cinePanel.setStatus('Preparing the story…');
      return;
    }
    if (video.isRecording) {
      cinePanel.setStatus('Stop live video capture first');
      return;
    }
    const manual = emptyPlayActive || view.isEmptyPlay();
    const source = appMode === 'menu' ? 'menu' : manual ? 'manual' : 'ai';
    const useRange = !manual && appMode === 'play' && opts.mode !== 'still' && opts.captureKind === 'dayRange';
    let range: ReturnType<typeof planCineDayRange> | undefined;
    if (useRange) {
      try {
        range = planCineDayRange(opts, activeStory?.startHours ?? START_GAME_HOURS);
      } catch (err) {
        cinePanel.setStatus(formatCineError(err));
        return;
      }
    }
    const story = activeStory;
    const full = opts.includeHudAndAudio === true;
    const offlineDialogue = !full && !manual && opts.mode !== 'still' && story
      ? new CinematicDialogue(view, opts.fps) : undefined;
    const publishCaptureEvent = (ev: SimStepEvent): void => {
      if (full) publishSimEvent(ev);
      else publishSimEvent(ev, (line) => offlineDialogue?.enqueue(line), false);
    };
    const captureClock = () => formatGameClock((manual ? view.getEmptyPlayGameHours() : sim.gameHours) + 1e-7);
    const camera = view.captureCameraState();
    const liveSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    const captureSpeed = range ? opts.simSpeed ?? 240 : liveSpeed;
    let captureRemainder = manual || opts.mode === 'still' ? hourAcc : 0;
    let savedParts = 0;
    let outputFolder: FileSystemDirectoryHandle | undefined;
    let tab: TabCapture | undefined;
    let tabPlaying = false;
    const setTabPlayback = async (running: boolean): Promise<void> => {
      if (tabPlaying === running) return;
      tabPlaying = running;
      dialogue.setFrozen(!running);
      if (running) await gameAudio.resumeFromPause();
      else await gameAudio.suspendForPause();
    };
    cineBusy = true;
    cineCancel = false;
    cineStop = false;
    cinePanel.setRecording(true);
    const wasPaused = paused;
    paused = true;
    try {
      if (full) {
        cinePanel.setStatus(opts.mode === 'still' ? 'Choose This Tab…' : 'Choose This Tab and enable tab audio…');
        tab = await TabCapture.request(opts);
      }
      const plannedFrames = range?.frames ?? Math.round(opts.durationSec * opts.fps);
      const picker = (window as Window & {
        showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker;
      if (!full && opts.mode !== 'still' && plannedFrames > CINE_PART_FRAMES[opts.resolution] && picker) {
        cinePanel.setStatus('Choose a folder for the video parts…');
        try {
          outputFolder = await picker.call(window, { mode: 'readwrite' });
        } catch (err) {
          // Embedded pages can expose the API while forbidding the picker.
          if (!(err instanceof DOMException && err.name === 'SecurityError')) throw err;
        }
      }
      if (cineCancel) throw new DOMException('Cinematic capture cancelled', 'AbortError');
      if (range) {
        if (story) {
          const showOpening = range.startHours === story.startHours;
          loadFromStory(story, activeStoryTitle ?? undefined, showOpening ? publishCaptureEvent : () => {});
          if (offlineDialogue?.pendingFrames) view.setForcedManAnim('sleep', { silent: true });
          if (full && showOpening && dialogue.busy) beginStoryIntroHold();
        } else {
          load(sim.seed, { persistUrl: false, ignoreTimeLock: true });
        }
        view.restoreCameraState(camera);
      } else if (offlineDialogue && dialogue.busy) {
        const wasIntro = storyIntroHold;
        for (const line of dialogue.takeForCapture()) offlineDialogue.enqueue(line);
        endStoryIntroHold();
        if (wasIntro && offlineDialogue.pendingFrames) view.setForcedManAnim('sleep', { silent: true });
      }
      const result = await runOfflineCapture(opts, {
        view,
        sim,
        source,
        dayRange: range,
        storyDirector: storyDirector,
        dialogue: offlineDialogue,
        tab,
        tabDialogueActive: full && !manual ? () => storyIntroHold || dialogue.busy : undefined,
        setTabVisible: (capturing) => appRoot.classList.toggle('cine-tab-recording', capturing),
        setTabPlayback,
        shouldStop: () => cineStop,
        onTabMinute: full ? (previousSickness) => {
          if (storyPoisonedThisMinute(previousSickness)) view.showStoryPoisonToast();
        } : undefined,
        onTabFrame: (gameHours, extras, dt) => {
          const origin = view.getEmptyPlayAudioOrigin() ?? { world: sim.world, x: sim.man.x, y: sim.man.y };
          syncWeatherThunder(dt, !!extras.storming, !!extras.thundering);
          syncAmbienceFromWorld(origin.world, origin.x, origin.y, {
            gameHours,
            raining: !!extras.raining,
            storming: !!(extras.storming || extras.thundering),
            windStrength: viewSettings.windStrength,
            quiet: sim.episode?.quiet,
          });
          syncGameThought();
          if (storyPlayActive) {
            view.syncStoryPlayHud(sim.man, gameHours, sim.man.alive ? undefined : deathLine(sim.man.deathCause), sim.episode);
          } else if (!manual) {
            pushHud(ui, sim);
          }
        },
        clockRemainder: range || manual ? 0 : hourAcc,
        onClockRemainder: (hours) => { captureRemainder = hours; },
        simSpeed: captureSpeed,
        beforeManualFrame: syncManualMoveInput,
        getExtras: (gameHours) => ({
          gameHours,
          ...resolveWeatherFlags(sim.weather.isStorming(sim.gameHours), viewSettings.weather, godWeather),
          snowing: false,
          forceDayCycle: !!range,
        }),
        beginCleanOutput: () => {
          if (full) return;
          appRoot.classList.add('cine-capturing');
          view.setCaptureOverlaysVisible(false);
          ui.setThought(null);
          ui.setHoverLabel(null);
        },
        endCleanOutput: () => {
          if (full) return;
          appRoot.classList.remove('cine-capturing');
          view.setCaptureOverlaysVisible(true);
        },
        onProgress: (p) => {
          const part = savedParts > 0 || p.totalFrames > CINE_PART_FRAMES[opts.resolution]
            ? ` · part ${savedParts + 1}` : '';
          cinePanel.setProgress(
            p.ratio,
            p.seeking ? `Seeking · ${formatGameClock(p.gameHours + 1e-7)}`
              : `${formatGameClock(p.gameHours + 1e-7)} — frame ${p.frame} / ${p.totalFrames}${part}`,
          );
        },
        isCancelled: () => cineCancel,
        publishSimEvent: publishCaptureEvent,
        savePart: async (blob, filename, part) => {
          if (outputFolder) {
            cinePanel.setStatus(`Saving part ${part}…`);
            await writeCinePart(outputFolder, blob, filename);
          } else if (!await cinePanel.offerPartDownload(part, () => downloadBlob(blob, filename))) {
            throw new DOMException('Cinematic capture cancelled', 'AbortError');
          }
        },
        onPartSaved: (_filename, part) => { savedParts = part; },
      });
      const stop = range ? ` · Run at ${captureClock()}${sim.man.alive ? '' : ' (man died)'}` : '';
      const output = result.parts > 1 ? `${result.parts} numbered parts` : result.filename;
      const frameCount = full && result.kind === 'video' ? '' : ` (${result.frames} frames)`;
      cinePanel.setProgress(1, `Saved ${output}${frameCount}${stop}`);
      ui.logEvent(
        clockLabel(sim),
        result.kind === 'still'
          ? `Still saved: ${result.filename}`
          : `Cinematic saved: ${output}${frameCount}${!full && result.codec ? ` · ${result.codec}` : ''}`,
      );
    } catch (err) {
      const cancelled =
        err instanceof DOMException && err.name === 'AbortError';
      const kept = savedParts > 0 ? ` · ${savedParts} video ${savedParts === 1 ? 'part' : 'parts'} saved` : '';
      if (cancelled) {
        cinePanel.setStatus(`Cancelled${range ? ` · Run at ${captureClock()}` : ''}${kept}`);
        ui.logMessage(clockLabel(sim), 'Cinematic capture cancelled');
      } else {
        const msg = formatCineError(err);
        cinePanel.setStatus(`Failed: ${msg}${range ? ` · Run at ${captureClock()}` : ''}${kept}`);
        ui.logMessage(clockLabel(sim), `Cinematic capture failed: ${msg}`);
        console.error('[cinematic]', err);
      }
    } finally {
      tab?.close();
      offlineDialogue?.clear();
      view.restoreCameraState(camera);
      hourAcc = captureRemainder;
      cineBusy = false;
      paused = wasPaused;
      dialogue.setFrozen(cinePanel.isOpen() || pauseMenu.isOpen());
      cinePanel.setRecording(false);
      prevPos = null;
      ui.setFollowing(view.isFollowing());
    }
  };

  cinePanel = new CinematicPanel(appRoot, {
    getSeed: () => view.getWorldSeed() ?? sim.seed,
    getSource: () => appMode === 'menu' ? 'menu' : emptyPlayActive || view.isEmptyPlay() ? 'manual' : 'ai',
    onStart: (opts) => {
      void startCinematicCapture(opts);
    },
    onCancel: cancelCinematicCapture,
    onOpenChange: (open) => {
      dialogue.setFrozen(open || !!pauseMenu?.isOpen());
      if (open) void gameAudio.suspendForPause();
      else void gameAudio.resumeFromPause();
    },
  });

  const leaveEmptyPlay = (): void => {
    if (emptyPlayActive) ui.setPlayLog(null);
    emptyPlayActive = false;
    view.setEmptyPlay(false);
    appRoot.classList.remove('app-empty-play');
  };

  const enterMenuBackdrop = (): void => {
    ui.clearDiscoveryToast();
    ui.setGodChatOpen(false);
    godChatThought = null;
    appMode = 'menu';
    paused = true;
    leaveEmptyPlay();
    appRoot.classList.remove('app-exit');
    clearPlayParam();
    pauseMenu.setOpen(false);
    editorPanel.setOpen(false);
    view.setEditorStartMarker(null);
    view.setEditorPingMarkers([]);
    editorAwaitingPing = null;
    appRoot.classList.add('app-menu');
    setStrikeMode(false);
    setPingMode(false);
    view.setManVisible(false);
    view.setFollow(false);
    view.setOrbit(false);
    view.setPanningEnabled(false);
    const scenic = findMenuScenicFocus(sim.world);
    view.focusAt(scenic.x, scenic.z);
    menuZoomT = 0;
    view.setCameraFraming({
      baseRatio: MENU_ZOOM_MID,
      phi: Math.PI * 0.3,
      theta: scenic.theta,
      immediate: true,
    });
    ui.setThought(null);
    ui.setHoverLabel(null);
    mainMenu.setOpen(true);
    gameAudio.setMenuActive(true);
    void gameAudio.unlock();
  };

  const leaveMenuAudio = (opts?: { gameStart?: boolean }): void => {
    if (opts?.gameStart) gameAudio.playGameStart();
    gameAudio.setMenuActive(false);
  };

  const startAdventure = (seed: number): void => {
    leaveMenuAudio({ gameStart: true });
    leaveEmptyPlay();
    editorDoc = null;
    editorReturnDoc = null;
    editorPanel.setOpen(false);
    view.setEditorStartMarker(null);
    view.setEditorPingMarkers([]);
    editorAwaitingPing = null;
    appMode = 'play';
    appRoot.classList.remove('app-menu');
    mainMenu.setOpen(false);
    pauseMenu.setOpen(false);
    cinePanel.setOpen(false);
    view.setManVisible(true);
    view.setOrbit(false);
    clearStoryParam();
    clearPlayParam();
    load(seed >>> 0);
    paused = false;
    view.setPanningEnabled(!recording && !strikeMode && !pingMode);
  };

  const startEmptyPlay = (): void => {
    leaveMenuAudio({ gameStart: true });
    leaveStoryPlay();
    emptyPlayActive = true;
    editorDoc = null;
    editorReturnDoc = null;
    editorAwaitingPing = null;
    editorPanel.setOpen(false);
    activeStory = null;
    activeStoryTitle = null;
    storyDirector = null;
    appMode = 'play';
    paused = true;
    appRoot.classList.remove('app-menu');
    appRoot.classList.add('app-empty-play');
    mainMenu.setOpen(false);
    pauseMenu.setOpen(false);
    cinePanel.setOpen(false);
    photo.close();
    if (recording) applyRecordingMode(false);
    if (video.isRecording) {
      void video.toggle();
      ui.setVideoRecording(video.isRecording);
    }
    clearSeedParam();
    clearStoryParam();
    writePlayParam();
    emptyPlayKeys.w = false;
    emptyPlayKeys.a = false;
    emptyPlayKeys.s = false;
    emptyPlayKeys.d = false;
    emptyPlayKeys.shift = false;
    canvasHost.classList.remove('hover-map-item');
    ui.setPlayLog(playSidebar);
    view.setEmptyPlay(true);
    view.setOrbit(false);
    view.setFollow(true);
    view.setPanningEnabled(false);
    ui.setFollowing(true);
    ui.setThought(null);
    ui.setHoverLabel(null);
  };

  const startStory = async (name: string): Promise<void> => {
    if (storyLoading) return;
    storyLoading = true;
    try {
      // Unlock while still in the menu click gesture so dialogue MP3s can play.
      void gameAudio.unlock();
      unlockDialogueSpeech();
      await ensureStoryTitles();
      const story = await loadStory(name);
      leaveMenuAudio({ gameStart: true });
      leaveEmptyPlay();
      clearPlayParam();
      appMode = 'play';
      appRoot.classList.remove('app-menu');
      mainMenu.setOpen(false);
      pauseMenu.setOpen(false);
      editorPanel.setOpen(false);
      view.setManVisible(true);
      view.setOrbit(false);
      view.setEditorStartMarker(null);
      view.setEditorPingMarkers([]);
      editorAwaitingPing = null;
      editorDoc = null;
      editorReturnDoc = null;
      loadFromStory(story, storyTitles.get(name), undefined, true);
      paused = false;
      if (cinePanel.isOpen()) {
        cinePanel.setOpen(true);
        cinePanel.setStatus('Scene paused · Press Start to capture');
        view.sync(sim.man, 0, false, undefined, {
          gameHours: sim.gameHours,
          ...resolveWeatherFlags(sim.weather.isStorming(sim.gameHours), viewSettings.weather, godWeather),
        }, 0);
        view.render();
      }
    } catch (err) {
      const message =
        err instanceof StoryLoadError || err instanceof Error
          ? err.message
          : String(err);
      showStoryBootError(appRoot, message);
    } finally {
      storyLoading = false;
    }
  };

  const syncEditorMarkers = (): void => {
    if (!editorDoc || appMode !== 'edit') {
      view.setEditorStartMarker(null);
      view.setEditorPingMarkers([]);
      return;
    }
    view.setEditorStartMarker(editorDoc.start);
    view.setEditorPingMarkers(editorDoc.pingMarkers());
  };

  const applyEditorWorld = (): void => {
    if (!editorDoc) return;
    sim = createEditorSim(editorDoc.toStoryMap());
    diedLogged = false;
    hourAcc = 0;
    view.setWorld(sim.world);
    view.setFollow(false);
    view.setManVisible(false);
    syncEditorMarkers();
    ui.setStoryTitle('Map editor');
    prevPos = null;
  };

  const enterEditorMode = (doc: EditorDocument): void => {
    leaveMenuAudio();
    leaveStoryPlay();
    leaveEmptyPlay();
    clearPlayParam();
    editorDoc = doc;
    editorReturnDoc = null;
    editorPainting = false;
    editorStrokeDirty = false;
    editorAwaitingPing = null;
    appMode = 'edit';
    paused = true;
    activeStory = null;
    activeStoryTitle = null;
    storyDirector = null;
    appRoot.classList.remove('app-menu');
    mainMenu.setOpen(false);
    pauseMenu.setOpen(false);
    cinePanel.setOpen(false);
    editorPanel.setOpen(true);
    clearSeedParam();
    clearStoryParam();
    applyEditorWorld();
    editorPanel.setTimeline(doc.sortedTimeline());
    view.setOrbit(false);
    view.setPanningEnabled(false);
    view.focusAt(doc.size * 0.5, doc.size * 0.5);
    view.setCameraFraming({
      baseRatio: 0.45,
      phi: Math.PI * 0.32,
      immediate: true,
    });
    editorPanel.setStatus(
      `${doc.size}×${doc.size} · start (${doc.start.x},${doc.start.y}) · ${doc.timeline.length} events`,
    );
  };

  const exitEditorToMenu = (): void => {
    editorDoc = null;
    editorReturnDoc = null;
    editorAwaitingPing = null;
    editorPanel.setOpen(false);
    view.setEditorStartMarker(null);
    view.setEditorPingMarkers([]);
    load(DEFAULT_SEED, { persistUrl: false });
    enterMenuBackdrop();
  };

  const openEditorNew = (size: number): void => {
    enterEditorMode(EditorDocument.createBlank(size));
  };

  const openEditorStory = async (id: string): Promise<void> => {
    try {
      const mapRes = await fetch(`/stories/${id}/map.json`);
      if (!mapRes.ok) {
        throw new StoryLoadError(
          `Failed to load /stories/${id}/map.json (HTTP ${mapRes.status})`,
        );
      }
      const mapRaw: unknown = await mapRes.json();
      const doc = EditorDocument.fromJson(mapRaw, id);
      try {
        const tlRes = await fetch(`/stories/${id}/timeline.json`);
        if (tlRes.ok) {
          const tlRaw: unknown = await tlRes.json();
          doc.setTimelineFromJson(tlRaw, id);
        }
      } catch {
        // Missing / invalid timeline → empty list (map still opens).
      }
      enterEditorMode(doc);
    } catch (err) {
      const message =
        err instanceof StoryLoadError || err instanceof Error
          ? err.message
          : String(err);
      showStoryBootError(appRoot, message);
    }
  };

  const refreshEditorAfterEdit = (): void => {
    if (!editorDoc || appMode !== 'edit') return;
    applyEditorWorld();
    editorPanel.setTimeline(editorDoc.sortedTimeline());
    editorPanel.setStatus(
      `${editorDoc.size}×${editorDoc.size} · start (${editorDoc.start.x},${editorDoc.start.y}) · ${editorDoc.timeline.length} events`,
    );
  };

  const applyTimelinePanelPending = (): void => {
    if (!editorDoc) return;
    const pending = editorPanel.takePendingComplete();
    if (!pending) return;
    if (pending.mode === 'delete') {
      editorDoc.removeEvent(pending.index);
    } else if (pending.mode === 'add') {
      editorDoc.addEvent(pending.ev);
    } else if (pending.mode === 'edit' && pending.editIndex !== null) {
      editorDoc.updateEvent(pending.editIndex, pending.ev);
    }
    editorAwaitingPing = null;
    editorPanel.setTimeline(editorDoc.sortedTimeline());
    syncEditorMarkers();
    editorPanel.setStatus(
      `${editorDoc.size}×${editorDoc.size} · ${editorDoc.timeline.length} events`,
    );
  };

  const runEditorTest = (): void => {
    if (!editorDoc) return;
    let map: StoryMap;
    let timeline;
    try {
      map = editorDoc.validate();
      timeline = editorDoc.validateTimeline();
    } catch (err) {
      const message =
        err instanceof StoryLoadError || err instanceof Error
          ? err.message
          : String(err);
      editorPanel.setStatus(message, 'error');
      return;
    }
    editorReturnDoc = editorDoc;
    editorAwaitingPing = null;
    editorPanel.setOpen(false);
    view.setEditorStartMarker(null);
    view.setEditorPingMarkers([]);
    const story: LoadedStory = {
      name: '__editor_test__',
      seed: EDITOR_WORLD_SEED,
      startHours: map.startHours,
      map,
      timeline,
    };
    appMode = 'play';
    appRoot.classList.remove('app-menu');
    mainMenu.setOpen(false);
    pauseMenu.setOpen(false);
    view.setManVisible(true);
    view.setOrbit(false);
    loadFromStory(story, 'Editor test');
    editorDoc = null;
    paused = false;
    view.setPanningEnabled(!recording && !strikeMode && !pingMode);
  };

  const returnToEditorFromTest = (): void => {
    if (!editorReturnDoc) return;
    const doc = editorReturnDoc;
    editorReturnDoc = null;
    enterEditorMode(doc);
  };

  const openPauseMenu = (): void => {
    if (cineBusy || appMode === 'menu') return;
    // Adventure / Story: allow Restart. Empty Play + editor: exit-only (+ editor return).
    pauseMenu.configure({
      showRestart: appMode === 'play' && !emptyPlayActive && !editorReturnDoc,
      showBackToEditor: !!editorReturnDoc,
    });
    // Freeze sim + HUD for every play mode (Story included), like Manual Play.
    if (appMode === 'play') paused = true;
    dialogue.setFrozen(true);
    void gameAudio.suspendForPause();
    if (emptyPlayActive) {
      emptyPlayKeys.w = false;
      emptyPlayKeys.a = false;
      emptyPlayKeys.s = false;
      emptyPlayKeys.d = false;
      emptyPlayKeys.shift = false;
      view.setEmptyPlayMoveInput(0, 0, false);
      view.clearEmptyPlayMoveTarget();
      view.setEmptyPlayTimePaused(true);
    }
    appRoot.classList.add('app-exit');
    pauseMenu.setOpen(true);
  };

  const closePauseMenu = (resume: boolean): void => {
    pauseMenu.setOpen(false);
    appRoot.classList.remove('app-exit');
    dialogue.setFrozen(cinePanel.isOpen());
    void gameAudio.resumeFromPause();
    if (resume && appMode === 'play' && !emptyPlayActive) paused = false;
    // Empty Play stays "paused" for the Adventure sim; its own clock resumes.
    if (emptyPlayActive) {
      paused = true;
      if (resume) view.setEmptyPlayTimePaused(false);
    }
  };

  const restartPlay = (): void => {
    closePauseMenu(false);
    if (activeStory) {
      loadFromStory(activeStory, activeStoryTitle ?? undefined, undefined, true);
    } else {
      load(sim.seed);
    }
    paused = false;
    view.syncStoryControls();
  };

  const returnToMainMenu = (): void => {
    if (cineBusy) return;
    if (video.isRecording) {
      void video.toggle();
      ui.setVideoRecording(video.isRecording);
    }
    cinePanel.setOpen(false);
    photo.close();
    closePauseMenu(false);
    emptyPlayKeys.w = false;
    emptyPlayKeys.a = false;
    emptyPlayKeys.s = false;
    emptyPlayKeys.d = false;
    emptyPlayKeys.shift = false;
    canvasHost.classList.remove('hover-map-item');
    view.setEmptyPlayMoveInput(0, 0, false);
    view.setEmptyPlayTimePaused(false);
    leaveEmptyPlay();
    clearPlayParam();
    editorDoc = null;
    editorReturnDoc = null;
    clearSeedParam();
    clearStoryParam();
    load(DEFAULT_SEED, { persistUrl: false });
    enterMenuBackdrop();
  };

  editorPanel = new MapEditorPanel(appRoot, {
    onToolChange: () => {
      editorAwaitingPing = null;
      editorPanel.setStatus(`Tool: ${editorPanel.getTool()}`);
    },
    onTileTypeChange: () => {},
    onBrushSizeChange: () => {},
    onUndo: () => {
      if (!editorDoc || appMode !== 'edit') return;
      if (editorDoc.undo()) refreshEditorAfterEdit();
    },
    onRedo: () => {
      if (!editorDoc || appMode !== 'edit') return;
      if (editorDoc.redo()) refreshEditorAfterEdit();
    },
    onExport: () => {
      if (!editorDoc) return;
      try {
        const json = editorDoc.validate();
        const blob = new Blob(
          [JSON.stringify(editorDoc.toJson(), null, 2) + '\n'],
          { type: 'application/json' },
        );
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'map.json';
        a.click();
        URL.revokeObjectURL(a.href);
        editorPanel.setStatus(
          `Exported ${json.size}×${json.size} map.json`,
        );
      } catch (err) {
        const message =
          err instanceof StoryLoadError || err instanceof Error
            ? err.message
            : String(err);
        editorPanel.setStatus(message, 'error');
      }
    },
    onImportFile: (file) => {
      void (async () => {
        try {
          const text = await file.text();
          const raw: unknown = JSON.parse(text);
          const prevTl = editorDoc?.timeline ?? [];
          const doc = EditorDocument.fromJson(raw, file.name || 'import');
          doc.timeline = [...prevTl];
          enterEditorMode(doc);
        } catch (err) {
          const message =
            err instanceof StoryLoadError || err instanceof Error
              ? err.message
              : String(err);
          editorPanel.setStatus(message, 'error');
        }
      })();
    },
    onExportTimeline: () => {
      if (!editorDoc) return;
      try {
        editorDoc.validateTimeline();
        const blob = new Blob(
          [JSON.stringify(editorDoc.toTimelineJson(), null, 2) + '\n'],
          { type: 'application/json' },
        );
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'timeline.json';
        a.click();
        URL.revokeObjectURL(a.href);
        editorPanel.setStatus(
          `Exported timeline.json (${editorDoc.timeline.length} events)`,
        );
      } catch (err) {
        const message =
          err instanceof StoryLoadError || err instanceof Error
            ? err.message
            : String(err);
        editorPanel.setStatus(message, 'error');
      }
    },
    onImportTimelineFile: (file) => {
      void (async () => {
        if (!editorDoc) return;
        try {
          const text = await file.text();
          const raw: unknown = JSON.parse(text);
          editorDoc.setTimelineFromJson(raw, file.name || 'timeline');
          editorPanel.setTimeline(editorDoc.sortedTimeline());
          syncEditorMarkers();
          editorPanel.setStatus(
            `Imported timeline (${editorDoc.timeline.length} events)`,
          );
        } catch (err) {
          const message =
            err instanceof StoryLoadError || err instanceof Error
              ? err.message
              : String(err);
          editorPanel.setStatus(message, 'error');
        }
      })();
    },
    onTimelineChanged: () => applyTimelinePanelPending(),
    onRequestPingTile: (draft) => {
      editorAwaitingPing = draft;
    },
    onCancelPingTile: () => {
      editorAwaitingPing = null;
    },
    onTest: () => runEditorTest(),
    onBack: () => exitEditorToMenu(),
  });

  mainMenu = new MainMenu(appRoot, {
    onAdventureStart: (seed) => startAdventure(seed),
    onStoryStart: (name) => {
      void startStory(name);
    },
    onEditorNew: (size) => openEditorNew(size),
    onEditorOpen: (id) => {
      void openEditorStory(id);
    },
    onPlay: () => startEmptyPlay(),
    onOpenRecorderSettings: () => {
      cinePanel.setOpen(true);
    },
    rollSeed,
    getMuted: () => gameAudio.muted,
    onMuteChange: (muted) => {
      gameAudio.setMuted(muted);
      ui.setMuted(muted);
      view.syncPlayMuteButton();
      if (muted) gameAudio.stopDialogueClip();
      else {
        dialogue.syncAudioPrefs();
        void gameAudio.unlock();
        unlockDialogueSpeech();
        void gameAudio.playAudioOnCue();
      }
    },
    onShowDevToolsChange: (on) => {
      view.setShowDevTools(on);
    },
    getGraphics: () => getMenuGraphics(),
    onGraphicsChange: (patch) => applyMenuGraphics(patch),
  });

  view.setGraphicsHandlers({
    get: () => getMenuGraphics(),
    set: (patch) => applyMenuGraphics(patch),
  });

  pauseMenu = new PauseMenu(appRoot, {
    onResume: () => closePauseMenu(true),
    onRestart: restartPlay,
    onBackToEditor: () => {
      closePauseMenu(false);
      returnToEditorFromTest();
    },
    onMainMenu: () => returnToMainMenu(),
  });

  view.setOnFollowChange((following) => {
    ui.setFollowing(following);
  });
  view.applyViewSettings(viewSettings);
  ui.applyViewSettingsToPanel(viewSettings as unknown as Record<string, unknown>);

  /** Hours to freeze the sim HUD clock, if any (URL wins over View panel). */
  const lockedClockHours = (): number | null => {
    if (timeLockHours !== null) return timeLockHours;
    if (!viewSettings.freezeTime || viewSettings.timeMode === 'auto') return null;
    const mode = viewSettings.timeMode;
    if (mode === 'day' || mode === 'dusk' || mode === 'night' || mode === 'dawn') {
      return PRESET_HOURS[mode as DayPresetName];
    }
    return progressToGameHours(viewSettings.dayProgress);
  };

  const applyTimeLock = (): void => {
    const hours = lockedClockHours();
    if (hours === null) return;
    const day = Math.floor(sim.gameHours / 24);
    sim.gameHours = day * 24 + hours;
    if (timeLockHours !== null) {
      view.applyViewSettings({
        timeMode: 'manual',
        dayProgress: gameHoursToProgress(timeLockHours),
        freezeTime: true,
      });
    }
  };

  const ensureStoryTitles = async (): Promise<void> => {
    if (storyTitlesReady) return;
    const index = await loadStoryIndex();
    storyTitles = new Map(index.map((e) => [e.id, e.title]));
    storyTitlesReady = true;
  };

  const leaveStoryPlay = (): void => {
    if (!storyPlayActive) return;
    storyPlayActive = false;
    storyIntroHold = false;
    view.setForcedManAnim(null);
    dialogue.cancel();
    view.setStoryPlay(null);
    ui.setPlayLog(null);
    appRoot.classList.remove('app-story-play');
  };

  const load = (seed: number, opts?: { persistUrl?: boolean; ignoreTimeLock?: boolean }): void => {
    leaveStoryPlay();
    activeStory = null;
    activeStoryTitle = null;
    storyDirector = null;
    sim = createSimCore(seed >>> 0);
    diedLogged = false;
    hourAcc = 0;
    setStrikeMode(false);
    if (!opts?.ignoreTimeLock) applyTimeLock();
    const events = revealStartCore(sim);
    view.setWorld(sim.world);
    view.setFollow(true);
    prevPos = null;
    ui.setSeed(sim.seed);
    if (opts?.persistUrl !== false) writeSeed(sim.seed);
    ui.clearLog();
    ui.clearGodChat();
    godChatThought = null;
    ui.logMessage(clockLabel(sim), `Renderer: three.js · seed ${sim.seed}`);
    for (const ev of events) noteEvent(ui, sim, ev, video);
    pushHud(ui, sim);
    lastAutosaveHour = Math.floor(sim.gameHours);
  };

  const loadFromStory = (
    story: LoadedStory,
    title?: string,
    publishOpening?: (event: SimStepEvent) => void,
    showGenesis = false,
  ): void => {
    storyIntroHold = false;
    dialogue.cancel();
    dialogue.setFrozen(cinePanel.isOpen() || pauseMenu.isOpen());
    activeStory = story;
    const genesis = story.genesis ?? DEFAULT_GENESIS;
    const introduce = showGenesis && !editorReturnDoc && !readNoIntroFlag();
    // Warm the Genesis VO so text + voice can start together.
    if (introduce && genesis.audio && !gameAudio.muted) {
      void gameAudio.preloadDialogueUrl(genesis.audio).catch(() => {});
    }
    activeStoryTitle =
      title ?? storyTitles.get(story.name) ?? story.name;
    const director = new StoryDirector(story.timeline, story.startHours);
    storyDirector = director;
    try {
      sim = createSimCore(
        story.seed,
        {
          size: story.map.size,
          tiles: story.map.tiles,
          start: story.map.start,
        },
        { startHours: story.startHours },
      );
    } catch (err) {
      activeStory = null;
      activeStoryTitle = null;
      storyDirector = null;
      throw err instanceof Error
        ? err
        : new StoryLoadError(String(err));
    }
    diedLogged = false;
    hourAcc = 0;
    setStrikeMode(false);
    if (!publishOpening) applyTimeLock();
    if (story.name === 'episode-1' && !editorReturnDoc) {
      sim.episode = new EpisodeOne(sim);
      sim.world.revealAround(sim.man.pos);
    }
    const events = sim.episode ? [] : revealStartCore(sim);
    const opening = introduce ? null : director.onStart(sim);
    view.setWorld(sim.world);
    waitingForEpisodeStand = Boolean(sim.episode);
    if (sim.episode) view.setForcedManAnim('sleep', { silent: true, immediate: true });
    view.setFollow(true);
    prevPos = null;
    ui.setStoryTitle(activeStoryTitle);
    writeStoryParam(story.name);
    ui.clearLog();
    if (!editorReturnDoc) ui.setPlayLog(playSidebar, genesis.gifts);
    ui.logMessage(
      clockLabel(sim),
      `Story “${activeStoryTitle}” · ${story.name}`,
    );
    const startOpening = (): void => {
      const result = opening ?? director.onStart(sim);
      if (introduce && result.tilesDirty) pendingTilesDirty = true;
      for (const ev of events) noteEvent(ui, sim, ev, video);
      for (const ev of result.events) {
        if (publishOpening) publishOpening(ev);
        else publishSimEvent(ev);
      }
      if (!publishOpening && dialogue.busy) beginStoryIntroHold();
    };
    if (!introduce) startOpening();
    if (editorReturnDoc) {
      pushHud(ui, sim);
    } else {
      storyPlayActive = true;
      appRoot.classList.add('app-story-play');
      ui.setHoverLabel(null);
      view.setStoryPlay({
        getSpeed: () => speed,
        setSpeed: (next) => { speed = next; },
        isPaused: () => paused,
        setPaused: (on) => { paused = on; },
        onExit: openPauseMenu,
        onRestart: restartPlay,
      });
      view.syncStoryPlayHud(sim.man, sim.gameHours, undefined, sim.episode);
    }
    lastAutosaveHour = Math.floor(sim.gameHours);
    if (introduce) {
      // Hold the world still until Genesis hands off to opening dialogue.
      if (!sim.episode) {
        if (sim.man.alive) sim.man.action = 'sleep';
        view.setForcedManAnim('sleep', { silent: true });
      }
      genesisIntro.play(
        appRoot,
        genesis,
        () => playSidebar.querySelector('summary'),
        () => {
          startOpening();
          // Opening VO keeps the sleep hold; otherwise release into play.
          if (!storyIntroHold && !sim.episode) {
            view.setForcedManAnim(null);
            if (sim.man.alive && sim.man.action === 'sleep') {
              sim.man.action = 'idle';
            }
          }
        },
      );
    }
  };

  const publishSimEvent = (
    ev: SimStepEvent,
    enqueueDialogue: (line: DialogueLine) => void = (line) => dialogue.enqueue(line),
    live = true,
  ): void => {
    noteEvent(ui, sim, ev, live ? video : undefined);
    if (ev.kind === 'say' && ev.text) {
      enqueueDialogue({
        text: ev.text,
        audio: ev.audio,
        anim: ev.anim,
        animForMs: ev.animForMs,
        animLoop: ev.animLoop,
        waitUntilDialogueSaysMs: ev.waitUntilDialogueSaysMs,
        pauseAfterMs: ev.pauseAfterMs,
      });
      return;
    }
    if (ev.kind === 'episodeCue') {
      if (ev.label === 'dawn' && live) {
        gameAudio.playEpisodeDawn();
        gameAudio.playManVoice('sleep');
      } else if (ev.label === 'openBag' || ev.label === 'closeBag') {
        view.setStoryBagOpen(ev.label === 'openBag');
      } else if (ev.label === 'distantThunder' && live) {
        gameAudio.playThunder(0.2, 0.25);
      } else if (ev.label === 'cough' && live) {
        gameAudio.playEpisodeCough();
      } else if (ev.label === 'sit' || ev.label === 'wake') {
        episodeDialoguePose = false;
        view.setForcedManAnim(ev.label === 'sit' ? 'wakeLook' : 'wakeStand', { loop: false, silent: true });
      } else if (ev.label === 'releasePose') {
        episodeDialoguePose = false;
        view.setForcedManAnim(null);
      } else if (ev.label === 'horizon') {
        if (live && dialogue.busy) dialogue.cancel();
        ui.clearDiscoveryToast();
        view.setForcedManAnim(null);
        view.setCameraFraming({ theta: Math.PI - 0.22, phi: Math.PI * 0.42, baseRatio: 0.79 });
      }
      return;
    }
    if (ev.kind === 'godPing') {
      if (ev.label === 'notice' || ev.label === 'observe') {
        if (live) gameAudio.playPingReaction(ev.label);
        if (ev.label === 'observe') {
          view.setForcedManAnim('alertLook', { loop: true });
        }
        return;
      }
      if (ev.label === 'cancel' || ev.message) {
        // Aborted stare, or wonder finished (chronicle).
        view.setForcedManAnim(null);
        return;
      }
      // Spring just appeared in the world.
      if (live && ev.x !== undefined && ev.y !== undefined) {
        gameAudio.playGodPingSfx();
      }
      return;
    }
    if ((ev.kind === 'lightning' || ev.kind === 'godStrike') && ev.x !== undefined && ev.y !== undefined) {
      view.strikeLightning(ev.x + 0.5, ev.y + 0.5);
      if (sim.episode && ev.kind === 'lightning' && live) gameAudio.playThunder(0.08, 0.88);
    }
  };

  if (pendingContinue) {
    applyLoadedState(pendingContinue);
  } else if (playFlag) {
    load(DEFAULT_SEED, { persistUrl: false });
  } else if (storyFlag) {
    try {
      await ensureStoryTitles();
      const story = await loadStory(storyFlag);
      loadFromStory(story, undefined, undefined, true);
    } catch (err) {
      const message =
        err instanceof StoryLoadError || err instanceof Error
          ? err.message
          : String(err);
      showStoryBootError(appRoot, message);
      appMode = 'menu';
      load(DEFAULT_SEED, { persistUrl: false });
      enterMenuBackdrop();
    }
  } else if (skipMainMenu) {
    load(readSeed());
  } else {
    load(DEFAULT_SEED, { persistUrl: false });
  }
  ui.setFollowing(view.isFollowing());
  applyRecordingMode(recording);
  if (speed !== 1) ui.setSpeedExternal(speed, {
    onPauseToggle: () => {
      paused = !paused;
    },
    onSpeedChange: (next) => {
      speed = Math.max(0, next);
    },
    onFollowToggle: () => {},
    onLoadSeed: () => {},
    onNewWorld: () => {},
  });

  if (playFlag) {
    startEmptyPlay();
  } else if (!skipMainMenu) {
    enterMenuBackdrop();
  }

  const applyEditorPaintAt = (tile: { x: number; y: number }): boolean => {
    if (!editorDoc || appMode !== 'edit') return false;
    const tool = editorPanel.getTool();
    if (tool === 'start') {
      return editorDoc.setStart(tile.x, tile.y);
    }
    if (tool === 'fill') {
      return editorDoc.fillAt(tile.x, tile.y, editorPanel.getTileType());
    }
    const type =
      tool === 'eraser' ? 'sea' : editorPanel.getTileType();
    return editorDoc.paintAt(
      tile.x,
      tile.y,
      type,
      editorPanel.getBrushSize(),
    );
  };

  // Empty Play move-to: mouse right-click / left-click, or touch tap.
  // Double-click / double-tap = run. Drag / pinch cancels the tap.
  let emptyPlayMoveClickAt = 0;
  let emptyPlayMoveClickX = 0;
  let emptyPlayMoveClickY = 0;
  let emptyPlayTouchPointers = 0;
  let emptyPlayTap:
    | {
        pointerId: number;
        button: number;
        x: number;
        y: number;
        at: number;
      }
    | null = null;
  /** Inspect label from left-click (Manual / A.I); auto-clears. */
  let playInspectClearTimer: ReturnType<typeof setTimeout> | null = null;
  let playInspectTap:
    | { pointerId: number; x: number; y: number; at: number }
    | null = null;

  const clearPlayInspectLabel = (): void => {
    if (playInspectClearTimer !== null) {
      clearTimeout(playInspectClearTimer);
      playInspectClearTimer = null;
    }
    ui.setHoverLabel(null);
  };

  const showPlayInspectLabel = (
    text: string,
    clientX: number,
    clientY: number,
  ): void => {
    if (playInspectClearTimer !== null) clearTimeout(playInspectClearTimer);
    ui.setHoverLabel(text, clientX, clientY);
    playInspectClearTimer = setTimeout(() => {
      playInspectClearTimer = null;
      ui.setHoverLabel(null);
    }, 2800);
  };

  /** Clickable map labels for Manual / Story / Adventure play (not every tile). */
  const playInspectLabelAt = (tileX: number, tileY: number): string | null => {
    if (emptyPlayActive) return view.getEmptyPlayHoverLabel(tileX, tileY);
    if (appMode !== 'play' || pauseMenu.isOpen()) return null;
    const world = sim.world;
    if (!world.inBounds(tileX, tileY)) return null;
    let type: TileType | null;
    if (storyPlayActive) {
      if (!world.isVisible(tileX, tileY)) return null;
      type = world.get(tileX, tileY);
    } else {
      type = world.known[tileY]![tileX] ?? null;
      if (type == null) return null;
    }
    if (type === 'freshwater') return 'Fresh water';
    if (type === 'poisonBerry') return 'Red berry';
    if (type === 'berry') return 'Blue berry';
    if (type === 'campfire') return 'Campfire';
    if (type === 'burningTree') return 'Fire';
    return null;
  };
  canvasHost.addEventListener('contextmenu', (e) => {
    if (!emptyPlayActive) return;
    e.preventDefault();
  });
  canvasHost.addEventListener('pointerdown', (e) => {
    if (!emptyPlayActive || pauseMenu.isOpen()) return;
    if (e.pointerType !== 'mouse') emptyPlayTouchPointers += 1;
    // Two-finger pinch: never issue a move-to from this gesture.
    if (emptyPlayTouchPointers > 1) {
      emptyPlayTap = null;
      return;
    }
    // Primary (touch / left) or secondary (right-click). Ignore middle.
    if (e.button !== 0 && e.button !== 2) return;
    emptyPlayTap = {
      pointerId: e.pointerId,
      button: e.button,
      x: e.clientX,
      y: e.clientY,
      at: performance.now(),
    };
  });
  const endEmptyPlayTap = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') {
      emptyPlayTouchPointers = Math.max(0, emptyPlayTouchPointers - 1);
    }
    const tap = emptyPlayTap;
    if (!tap || tap.pointerId !== e.pointerId) return;
    emptyPlayTap = null;
    if (!emptyPlayActive || pauseMenu.isOpen()) return;
    // Pinch just ended / still multi-touch — skip move-to.
    if (emptyPlayTouchPointers > 0) return;
    if (e.button !== tap.button) return;
    const dx = e.clientX - tap.x;
    const dy = e.clientY - tap.y;
    const held = performance.now() - tap.at;
    // Treat as a tap only if finger/mouse barely moved and wasn't a long-press.
    if (dx * dx + dy * dy > 22 * 22 || held > 450) return;
    const tile = view.pickTile(e.clientX, e.clientY);
    if (!tile) return;
    e.preventDefault();
    const now = performance.now();
    const since = now - emptyPlayMoveClickAt;
    const cdx = e.clientX - emptyPlayMoveClickX;
    const cdy = e.clientY - emptyPlayMoveClickY;
    const doubleTap =
      since > 0 && since < 380 && cdx * cdx + cdy * cdy < 42 * 42;
    emptyPlayMoveClickAt = now;
    emptyPlayMoveClickX = e.clientX;
    emptyPlayMoveClickY = e.clientY;
    view.setEmptyPlayMoveTarget(tile.x, tile.y, doubleTap);
    // Left-click / tap on a labeled tile shows its name (no hover spam).
    if (tap.button === 0) {
      const label = playInspectLabelAt(tile.x, tile.y);
      if (label) showPlayInspectLabel(label, e.clientX, e.clientY);
    }
  };
  canvasHost.addEventListener('pointerup', endEmptyPlayTap);
  canvasHost.addEventListener('pointercancel', (e) => {
    if (e.pointerType !== 'mouse') {
      emptyPlayTouchPointers = Math.max(0, emptyPlayTouchPointers - 1);
    }
    emptyPlayTap = null;
  });

  canvasHost.addEventListener('pointerdown', (e) => {
    if (appMode !== 'edit' || !editorDoc) return;
    if (e.button !== 0 || editorSpacePan) return;
    const tile = view.pickTile(e.clientX, e.clientY);
    if (!tile) return;
    e.preventDefault();
    e.stopPropagation();

    if (editorAwaitingPing || editorPanel.isAwaitingPing()) {
      if (!editorDoc.isPingWalkable(tile.x, tile.y)) {
        editorPanel.setStatus(
          `Tile (${tile.x},${tile.y}) is not walkable for a ping`,
          'error',
        );
        return;
      }
      editorPanel.completePingPlacement(tile);
      return;
    }

    editorDoc.beginStroke();
    editorPainting = true;
    editorStrokeDirty = applyEditorPaintAt(tile);
    canvasHost.setPointerCapture(e.pointerId);
    const tool = editorPanel.getTool();
    if (tool === 'fill' || tool === 'start') {
      editorPainting = false;
      if (editorStrokeDirty) refreshEditorAfterEdit();
      else editorDoc.discardStroke();
    }
  });
  canvasHost.addEventListener('pointermove', (e) => {
    if (!editorPainting || appMode !== 'edit' || !editorDoc) return;
    const tile = view.pickTile(e.clientX, e.clientY);
    if (!tile) return;
    if (applyEditorPaintAt(tile)) editorStrokeDirty = true;
  });
  const endEditorStroke = (e: PointerEvent): void => {
    if (!editorPainting) return;
    editorPainting = false;
    if (canvasHost.hasPointerCapture(e.pointerId)) {
      canvasHost.releasePointerCapture(e.pointerId);
    }
    if (editorStrokeDirty) refreshEditorAfterEdit();
    else editorDoc?.discardStroke();
    editorStrokeDirty = false;
  };
  canvasHost.addEventListener('pointerup', endEditorStroke);
  canvasHost.addEventListener('pointercancel', endEditorStroke);

  // God strike / ping: targeting modes queue sim effects (ping applies next tick).
  if (GOD_MODE) {
    canvasHost.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        if (appMode !== 'play' || storyPlayActive || pauseMenu.isOpen()) return;
        if (strikeMode) {
          const tile = view.pickTile(e.clientX, e.clientY);
          if (!tile) return;
          if (sim.world.get(tile.x, tile.y) !== 'tree') return;
          e.preventDefault();
          e.stopPropagation();
          const strike = applyGodStrike(sim, tile);
          if (!strike.tilesDirty) return;
          pendingTilesDirty = true;
          for (const ev of strike.events) publishSimEvent(ev);
          setStrikeMode(false);
          return;
        }
        if (!pingMode) return;
        const tile = view.pickTile(e.clientX, e.clientY);
        if (!tile) return;
        e.preventDefault();
        e.stopPropagation();
        if (
          !queueGodPing(
            sim.pendingGodPings,
            sim.world,
            sim.man,
            tile.x,
            tile.y,
            sim.gameHours,
          )
        ) {
          return;
        }
        if (debugPing) {
          console.info(
            `[godPing] queued tick=${sim.gameHours.toFixed(4)} tile=(${tile.x},${tile.y})`,
          );
        }
        setPingMode(false);
      },
      true,
    );

    window.addEventListener('keydown', (e) => {
      if (appMode !== 'play' || storyPlayActive || pauseMenu.isOpen() || cinePanel.isOpen()) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        setStrikeMode(!strikeMode);
      }
      if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        if (
          !queueGodEmpty(sim.pendingGodEmpties, sim.man, sim.gameHours)
        ) {
          return;
        }
        if (debugGod) {
          console.info(
            `[godEmpty] queued tick=${sim.gameHours.toFixed(4)} items=${sim.man.inventory.length}`,
          );
        }
        ui.setEmptyEnabled(
          canQueueGodEmpty(sim.man, sim.pendingGodEmpties),
        );
      }
    });
  }

  // Editor: keep tile hover. Manual / A.I play: cursor hint only; labels on click.
  canvasHost.addEventListener('pointermove', (e) => {
    if (appMode === 'edit') {
      const tile = view.pickTile(e.clientX, e.clientY);
      if (!tile || !editorDoc) {
        ui.setHoverLabel(null);
        return;
      }
      const t = editorDoc.tiles[tile.y]![tile.x]!;
      ui.setHoverLabel(
        `${TILE_LABELS[t] ?? t} (${tile.x},${tile.y})`,
        e.clientX,
        e.clientY,
      );
      return;
    }
    if (emptyPlayActive || (appMode === 'play' && !pauseMenu.isOpen())) {
      const tile = view.pickTile(e.clientX, e.clientY);
      const clickable =
        tile != null ? playInspectLabelAt(tile.x, tile.y) !== null : false;
      canvasHost.classList.toggle('hover-map-item', clickable);
      return;
    }
    canvasHost.classList.remove('hover-map-item');
  });

  // A.I / Adventure: left-click inspect on berries, water, fire (not every tile).
  canvasHost.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (emptyPlayActive || appMode !== 'play' || pauseMenu.isOpen()) return;
    if (recording || strikeMode || pingMode) return;
    playInspectTap = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      at: performance.now(),
    };
  });
  canvasHost.addEventListener('pointerup', (e) => {
    const tap = playInspectTap;
    if (!tap || tap.pointerId !== e.pointerId) return;
    playInspectTap = null;
    if (e.button !== 0) return;
    if (emptyPlayActive || appMode !== 'play' || pauseMenu.isOpen()) return;
    if (recording || strikeMode || pingMode) return;
    const dx = e.clientX - tap.x;
    const dy = e.clientY - tap.y;
    if (dx * dx + dy * dy > 22 * 22 || performance.now() - tap.at > 450) return;
    const tile = view.pickTile(e.clientX, e.clientY);
    if (!tile) return;
    const label = playInspectLabelAt(tile.x, tile.y);
    if (label) showPlayInspectLabel(label, e.clientX, e.clientY);
    else clearPlayInspectLabel();
  });
  canvasHost.addEventListener('pointercancel', (e) => {
    if (playInspectTap?.pointerId === e.pointerId) playInspectTap = null;
  });
  canvasHost.addEventListener('pointerleave', () => {
    canvasHost.classList.remove('hover-map-item');
    // Keep a click-inspect label until its timer ends; editor hover still clears.
    if (appMode === 'edit') ui.setHoverLabel(null);
  });

  window.addEventListener('keydown', (e) => {
    const inField =
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement;

    if (cinePanel.isOpen() && !cineBusy) {
      if (e.key === 'Escape' || (!inField && e.key.toLowerCase() === 'r')) {
        e.preventDefault();
        if (!e.repeat) cinePanel.setOpen(false);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (cineBusy) {
        if (appRoot.classList.contains('cine-tab-recording')) cineStop = true;
        else cancelCinematicCapture();
        return;
      }
      if (photo.isOpen) {
        photo.close();
        return;
      }
      if (appMode === 'menu') {
        if (
          mainMenu.isAdventureOpen() ||
          mainMenu.isStoryOpen() ||
          mainMenu.isEditorOpen() ||
          mainMenu.isOptionsOpen()
        ) {
          mainMenu.closeAdventurePanel();
        }
        return;
      }
      if (pauseMenu.isOpen()) {
        closePauseMenu(true);
        return;
      }
      // Play (Manual / A.I / adventure) and Editor: Esc opens Exit options.
      openPauseMenu();
      return;
    }

    if (inField) return;
    void gameAudio.unlock();
    unlockDialogueSpeech();

    if (e.code === 'Space') {
      if (appMode === 'edit') {
        e.preventDefault();
        if (!editorSpacePan) {
          editorSpacePan = true;
          view.setPanningEnabled(true);
        }
        return;
      }
    }

    if (
      (e.ctrlKey || e.metaKey) &&
      appMode === 'edit' &&
      editorDoc &&
      !e.altKey
    ) {
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          if (editorDoc.redo()) refreshEditorAfterEdit();
        } else if (editorDoc.undo()) {
          refreshEditorAfterEdit();
        }
        return;
      }
      if (key === 'y') {
        e.preventDefault();
        if (editorDoc.redo()) refreshEditorAfterEdit();
        return;
      }
    }

    if (appMode === 'menu') {
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        if (!cineBusy) cinePanel.toggle();
      }
      return;
    }

    if (appMode === 'edit') return;

    if (pauseMenu.isOpen()) return;

    if (emptyPlayActive) {
      const code = e.code;
      if (
        code === 'KeyW' ||
        code === 'KeyA' ||
        code === 'KeyS' ||
        code === 'KeyD' ||
        code === 'ShiftLeft' ||
        code === 'ShiftRight'
      ) {
        e.preventDefault();
        if (code === 'KeyW') emptyPlayKeys.w = true;
        else if (code === 'KeyA') emptyPlayKeys.a = true;
        else if (code === 'KeyS') emptyPlayKeys.s = true;
        else if (code === 'KeyD') emptyPlayKeys.d = true;
        else emptyPlayKeys.shift = true;
        return;
      }
    }
    if (cineBusy) return;

    const fromKey = speedFromKey(e.key);
    if (fromKey !== null) {
      e.preventDefault();
      speed = fromKey;
      view.syncStoryControls();
      ui.setSpeedFromHotkey(fromKey, {
        onPauseToggle: () => {
          paused = !paused;
        },
        onSpeedChange: (next) => {
          speed = Math.max(0, next);
        },
        onFollowToggle: () => {},
        onLoadSeed: () => {},
        onNewWorld: () => {},
      });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      exportSave();
      return;
    }
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      // toggleMute persists muted (+ volume) to localStorage.
      ui.setMuted(gameAudio.toggleMute());
      view.syncPlayMuteButton();
      if (gameAudio.muted) gameAudio.stopDialogueClip();
      else {
        dialogue.syncAudioPrefs();
        void gameAudio.unlock();
        unlockDialogueSpeech();
        void gameAudio.playAudioOnCue();
      }
      return;
    }
    if (e.key === 'F9') {
      e.preventDefault();
      void toggleVideoCapture();
      return;
    }
    if (e.key === 'F10') {
      e.preventDefault();
      if (!recording) {
        ui.logMessage(clockLabel(sim), 'Turn on Rec Mode first');
        return;
      }
      video.setClipsEnabled(!video.clipsEnabled);
      ui.setClipsEnabled(video.clipsEnabled);
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (cineBusy) return;
      cinePanel.toggle();
      return;
    }
    if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      void photo.snap();
      return;
    }
    if (photo.isOpen) {
      if (e.key === 'Enter' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        photo.download();
        return;
      }
    }
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      if (recording || storyPlayActive) return;
      if (view.isFollowing()) view.setFollow(false);
      else view.setFollow(true);
    }
    if (e.key === 'o' || e.key === 'O') {
      e.preventDefault();
      if (storyPlayActive) return;
      const next = !viewSettings.overview;
      applyViewPatch({ overview: next });
    }
  });

  window.addEventListener('keyup', (e) => {
    if (emptyPlayActive) {
      const code = e.code;
      if (code === 'KeyW') emptyPlayKeys.w = false;
      else if (code === 'KeyA') emptyPlayKeys.a = false;
      else if (code === 'KeyS') emptyPlayKeys.s = false;
      else if (code === 'KeyD') emptyPlayKeys.d = false;
      else if (code === 'ShiftLeft' || code === 'ShiftRight') {
        emptyPlayKeys.shift = false;
      }
    }
    if (e.code !== 'Space') return;
    if (!editorSpacePan) return;
    editorSpacePan = false;
    if (appMode === 'edit') view.setPanningEnabled(false);
  });

  window.addEventListener('blur', () => {
    emptyPlayKeys.w = false;
    emptyPlayKeys.a = false;
    emptyPlayKeys.s = false;
    emptyPlayKeys.d = false;
    emptyPlayKeys.shift = false;
  });

  window.addEventListener('pointerdown', () => {
    void gameAudio.unlock();
    unlockDialogueSpeech();
  });

  // Drop files onto the stage to load a save.
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (cinePanel.isOpen()) return;
    const file = e.dataTransfer?.files?.[0];
    if (file && file.name.endsWith('.json')) void importSaveFile(file);
  });

  window.__R3D = {
    getStats: () => view.getStats(),
    setZoom: (z) => view.setZoom(z),
    setQuality: (q) => {
      quality = q;
      view.setQuality(q);
      ui.setQuality(q);
    },
    maxZoom: view.maxZoom,
    applyView: (patch: Partial<ViewSettings>) => applyViewPatch(patch),
    getDayProgress: () => view.getDayProgress(),
    isNight: () => view.isNight(),
    focusAt: (x, z) => view.focusAt(x, z),
    findCoastViews: () => view.findCoastViews(),
    ...(import.meta.env.DEV
      ? {
          debugEnv: (extras: EnvSyncExtras | null) => {
            extrasOverride = extras;
          },
          debugStrike: () => {
            const p = sim.man.renderPos();
            view.strikeLightning(p.x + 2, p.y + 1);
          },
        }
      : {}),
    debugScene: () => view.debugScene(),
  };

  let last = performance.now();
  let hudAcc = 1;
  const frame = (now: number): void => {
    // The scene stays still during setup. Only offline capture can step it
    // while the recorder is open.
    if (cineBusy || cinePanel.isOpen()) {
      last = now;
      requestAnimationFrame(frame);
      return;
    }

    const dtMs = Math.min(250, now - last);
    last = now;
    const dt = dtMs / 1000;
    let tilesDirty = pendingTilesDirty;
    pendingTilesDirty = false;
    view.setWindLinesDebugVisible(appMode === 'play' && !recording && !pauseMenu.isOpen());

    if (appMode === 'menu') {
      // Full cycle ~28s: ease in toward the island, then ease back out.
      menuZoomT += dt;
      const wave = 0.5 + 0.5 * Math.sin(menuZoomT * ((Math.PI * 2) / 28));
      const baseRatio = MENU_ZOOM_FAR + (MENU_ZOOM_NEAR - MENU_ZOOM_FAR) * wave;
      view.setCameraFraming({ baseRatio });
    }

    const genesisHold = genesisIntro.active;
    if ((storyIntroHold || genesisHold) && sim.man.alive) {
      sim.man.action = 'sleep';
    }

    // Genesis + opening VO: no sim minutes, no story timeline, no clock advance.
    const simRunning =
      !paused &&
      !pauseMenu.isOpen() &&
      !storyIntroHold &&
      !sim.episode?.ended &&
      !genesisHold;
    let storyPoisoned = false;
    if (simRunning && speed > 0 && sim.man.alive) {
      hourAcc += realMsToGameHours(dtMs * speed);
      let steps = 0;
      while (
        hourAcc >= GAME_MINUTE_HOURS &&
        steps < MAX_STEPS_PER_FRAME &&
        !sim.episode?.ended &&
        sim.man.alive
      ) {
        hourAcc -= GAME_MINUTE_HOURS;
        steps += 1;
        const previousSickness = sim.man.sickRemainingHours;
        const result = stepSimMinute(sim);
        if (storyPoisonedThisMinute(previousSickness)) storyPoisoned = true;
        const storyResult = storyDirector?.afterSimMinute(sim);
        if (result.tilesDirty || storyResult?.tilesDirty) tilesDirty = true;
        for (const ev of result.events) publishSimEvent(ev);
        if (storyResult) for (const ev of storyResult.events) publishSimEvent(ev);
        const floats = sim.brain.takePendingFloats();
        for (const f of floats) {
          if (f.text.startsWith('...')) ui.setThought(f.text);
        }
      }
      if (lockedClockHours() !== null) applyTimeLock();

      const hour = Math.floor(sim.gameHours);
      if (hour !== lastAutosaveHour && !recording) {
        doAutosave();
      }
    } else if (lockedClockHours() !== null) {
      applyTimeLock();
    }

    if (!sim.man.alive && !diedLogged) {
      diedLogged = true;
      sim.diedLogged = true;
      ui.logMessage(clockLabel(sim), deathLine(sim.man.deathCause));
      if (!recording) doAutosave();
    }

    const cur = sim.man.renderPos();
    const vel =
      prevPos && dt > 1e-4
        ? { x: (cur.x - prevPos.x) / dt, y: (cur.y - prevPos.y) / dt }
        : { x: 0, y: 0 };
    prevPos = { x: cur.x, y: cur.y };
    const simStorm = sim.weather.isStorming(sim.gameHours);
    const { raining, storming, thundering } = resolveWeatherFlags(
      simStorm,
      viewSettings.weather,
      godWeather,
    );
    if (!pauseMenu.isOpen() && !genesisHold) {
      syncWeatherThunder(dt, storming, thundering);
    }
    if (emptyPlayActive) syncManualMoveInput();

    // Lighting uses tick + hourAcc so the sun (and shadows) glide between minutes.
    // Esc / Genesis: freeze visuals (mixer / loco / day particles).
    const viewDt = pauseMenu.isOpen() || genesisHold ? 0 : dt;
    const displayHours = sim.gameHours + (sim.episode?.ended ? 0 : hourAcc);
    view.sync(
      sim.man,
      viewDt,
      tilesDirty,
      vel,
      {
        gameHours: displayHours,
        raining,
        storming,
        thundering,
        snowing: false,
        ...extrasOverride,
      },
      simRunning ? speed : 0,
    );
    syncAmbienceFromWorld(sim.world, sim.man.x, sim.man.y, {
      gameHours: displayHours,
      raining,
      storming: storming || thundering,
      windStrength: viewSettings.windStrength,
      quiet: sim.episode?.quiet,
    });
    if (storyPoisoned) view.showStoryPoisonToast();
    view.render();

    const stats = view.getStats();
    video.tick(dt, stats.fps);

    // Sticky thought bubble: update every frame so pan/zoom keeps it on his head.
    syncGameThought();

    hudAcc += dt;
    if (hudAcc >= 0.25) {
      hudAcc = 0;
      if (storyPlayActive) {
        const deathMessage = sim.man.alive ? undefined : deathLine(sim.man.deathCause);
        view.syncStoryPlayHud(sim.man, sim.gameHours, deathMessage, sim.episode);
      } else {
        pushHud(ui, sim);
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function pushHud(ui: Ui, sim: SimCore): void {
  ui.updateStats(
    sim.man.stats,
    sim.man.alive ? sim.brain.lastDecision.detail : 'dead',
    clockLabel(sim),
    sim.man.alive,
    sim.man.inventory,
    sim.man.foundRecipes.size,
  );
  ui.setEmptyEnabled(
    canQueueGodEmpty(sim.man, sim.pendingGodEmpties),
  );
}

/** Manhattan distance to nearest matching tile within `maxR`, or null. */
function nearestTileDist(
  world: World,
  fromX: number,
  fromY: number,
  match: (t: TileType) => boolean,
  maxR = 14,
): number | null {
  const fx = Math.round(fromX);
  const fy = Math.round(fromY);
  let best = Infinity;
  for (let dy = -maxR; dy <= maxR; dy++) {
    for (let dx = -maxR; dx <= maxR; dx++) {
      const d = Math.abs(dx) + Math.abs(dy);
      if (d > maxR || d >= best) continue;
      const x = fx + dx;
      const y = fy + dy;
      if (!world.inBounds(x, y)) continue;
      if (match(world.get(x, y))) best = d;
    }
  }
  return best === Infinity ? null : best;
}

function proximityAmount(dist: number | null, scale: number): number {
  if (dist == null) return 0;
  return Math.exp(-dist / scale);
}

/** God weather wins over View preview; both win over sim storm. */
function resolveWeatherFlags(
  simStorm: boolean,
  viewWeather: WeatherPreview,
  god: GodWeatherMode,
): { raining: boolean; storming: boolean; thundering: boolean } {
  const mode: WeatherPreview | GodWeatherMode =
    god !== 'auto' ? god : viewWeather;
  if (mode === 'auto') {
    return { raining: simStorm, storming: simStorm, thundering: false };
  }
  if (mode === 'clear' || mode === 'cloudy') {
    return { raining: false, storming: false, thundering: false };
  }
  if (mode === 'rain') {
    return { raining: true, storming: false, thundering: false };
  }
  if (mode === 'thunder') {
    return { raining: false, storming: false, thundering: true };
  }
  return { raining: true, storming: true, thundering: true };
}

function syncAmbienceFromWorld(
  world: World,
  manX: number,
  manY: number,
  base: {
    gameHours: number;
    raining: boolean;
    storming: boolean;
    windStrength: number;
    quiet?: boolean;
  },
): void {
  const fire = world.nearestFire({
    x: Math.round(manX),
    y: Math.round(manY),
  });
  const fireDist =
    fire != null
      ? Math.abs(Math.round(manX) - fire.x) + Math.abs(Math.round(manY) - fire.y)
      : null;
  const oceanTiles =
    nearestTileDist(world, manX, manY, (t) => t === 'sea', 18) ?? 24;
  gameAudio.syncAmbience({
    ...base,
    fireAmount: proximityAmount(fireDist, 3.2),
    riverAmount: proximityAmount(
      nearestTileDist(world, manX, manY, (t) => t === 'freshwater', 12),
      4,
    ),
    forestAmount: proximityAmount(
      nearestTileDist(world, manX, manY, (t) => t === 'tree', 10),
      3.5,
    ),
    oceanTiles,
  });
}

function noteEvent(
  ui: Ui,
  sim: SimCore,
  ev: SimStepEvent,
  video?: VideoCapture,
): void {
  // Story events carry an exact minute. Format its midpoint so floating-point
  // rounding at the boundary cannot put the Chronicle a minute behind.
  const clock = ev.atHour === undefined
    ? clockLabel(sim)
    : formatGameClock(ev.atHour + GAME_MINUTE_HOURS / 2);
  if (ev.kind === 'lightning') {
    if (!sim.episode) ui.logEvent(clock, ev.message ?? 'Lightning struck a tree.');
    video?.noteEvent('lightning', clock, true);
    return;
  }
  if (ev.kind === 'godStrike') {
    ui.logEvent(clock, ev.message ?? 'The god struck.');
    return;
  }
  if (ev.kind === 'godPing') {
    // Wonder chronicle (message) vs apply-only (x/y, debug already logged).
    if (ev.message) {
      ui.logEvent(clock, ev.message);
      video?.noteEvent('godPing', clock, true);
    }
    return;
  }
  if (ev.kind === 'godEmpty') {
    if (ev.message) {
      ui.logEvent(clock, ev.message);
      video?.noteEvent('godEmpty', clock, true);
    }
    return;
  }
  if (ev.kind === 'discovery') {
    ui.logDiscovery(clock, ev);
    if (ev.type) video?.noteEvent(`discover_${ev.type}`, clock, true);
    return;
  }
  if (ev.kind === 'say') {
    if (ev.text) ui.logMessage(clock, `“${ev.text}”`);
    return;
  }
  if (ev.message) ui.logMessage(clock, ev.message);
}

function formatCineError(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message?.trim();
    if (msg) return msg;
    return err.name || 'unknown error';
  }
  if (typeof err === 'string' && err.trim()) return err;
  if (err == null) return 'unknown error';
  try {
    const s = JSON.stringify(err);
    if (s && s !== '{}' && s !== 'null') return s;
  } catch {
    /* ignore */
  }
  return String(err);
}

function deathLine(cause: string | null): string {
  if (cause === 'hunger') return 'Died of hunger';
  if (cause === 'energy') return 'Died of exhaustion';
  return 'Died of thirst';
}

function readSeed(): number {
  const raw = new URLSearchParams(window.location.search).get('seed');
  if (raw === null || raw.trim() === '') return DEFAULT_SEED;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SEED;
  return n >>> 0;
}

/** Parse `?time=HH:MM` → hours in [0, 24). Null when absent / invalid. */
function readTimeLock(): number | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('time');
    if (raw === null || raw.trim() === '') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
    return h + min / 60;
  } catch {
    return null;
  }
}

function formatTimeLock(hours: number): string {
  const h = Math.floor(hours) % 24;
  const m = Math.round((hours - Math.floor(hours)) * 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function writeSeed(seed: number): void {
  const url = new URL(window.location.href);
  url.searchParams.set('seed', String(seed >>> 0));
  url.searchParams.delete('r');
  url.searchParams.delete('play');
  history.replaceState(null, '', url.toString());
}

/** Drop ?seed= so a refresh returns to the main menu. */
function clearSeedParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('seed');
  history.replaceState(null, '', url.toString());
}

function writeStoryParam(name: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set('story', name);
  url.searchParams.delete('seed');
  url.searchParams.delete('r');
  url.searchParams.delete('play');
  history.replaceState(null, '', url.toString());
}

function clearStoryParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('story');
  history.replaceState(null, '', url.toString());
}

/** `?play=1` — empty Play page (HMR / refresh stay here). */
function writePlayParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.set('play', '1');
  url.searchParams.delete('seed');
  url.searchParams.delete('story');
  url.searchParams.delete('r');
  history.replaceState(null, '', url.toString());
}

function clearPlayParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('play');
  history.replaceState(null, '', url.toString());
}

function showStoryBootError(parent: HTMLElement, message: string): void {
  document.getElementById('story-boot-error')?.remove();
  const el = document.createElement('div');
  el.id = 'story-boot-error';
  el.setAttribute('role', 'alert');
  el.style.cssText =
    'position:fixed;inset:auto 12px 12px 12px;z-index:10000;max-width:42rem;' +
    'margin:0 auto;padding:12px 14px;background:#2a1515;color:#f5d6d6;' +
    'border:1px solid #a55;border-radius:6px;font:14px/1.4 system-ui,sans-serif;';
  el.textContent = `Story failed to load: ${message}`;
  parent.appendChild(el);
}

function rollSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]!;
}

function offerContinue(
  parent: HTMLElement,
  save: GameState,
): Promise<'continue' | 'new'> {
  return new Promise((resolve) => {
    const clock = formatGameClock(save.gameHours);
    const overlay = document.createElement('div');
    overlay.id = 'continue-modal';
    overlay.innerHTML = `
      <div class="continue-card">
        <h2>Continue?</h2>
        <p>Autosave found — seed <strong>${save.seed}</strong>, ${clock}</p>
        <div class="continue-actions">
          <button type="button" data-continue>Continue</button>
          <button type="button" data-new>New world</button>
        </div>
      </div>
    `;
    parent.appendChild(overlay);
    overlay.querySelector('[data-continue]')!.addEventListener('click', () => {
      overlay.remove();
      resolve('continue');
    });
    overlay.querySelector('[data-new]')!.addEventListener('click', () => {
      overlay.remove();
      resolve('new');
    });
  });
}
