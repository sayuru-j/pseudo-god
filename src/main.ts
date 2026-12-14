import { Application, Container, Text } from 'pixi.js';
import type { FloatingText } from './brain';
import { createCameraController, setupCameraControls } from './camera';
import { ManActor, PropLayer } from './entities';
import { FireLayer } from './fireLayer';
import {
  formatGameClock,
  GAME_MINUTE_HOURS,
  gridToScreen,
  realMsToGameHours,
  screenToGrid,
  TILE_H,
  TILE_W,
} from './iso';
import type { Man } from './man';
import { Minimap } from './minimap';
import { gameAudio } from './audio';
import { distanceToSea } from './shoreline';
import {
  IntroSequence,
  REC_ZOOM,
  REC_ZOOM_DISCOVERY,
  RecordingUi,
  ThoughtDirector,
  thoughtFor,
  readIntroFlag,
  readRecFlag,
  speedFromKey,
} from './recording';
import {
  applyGameState,
  captureGameState,
  clearAutosave,
  downloadGameState,
  parseGameStateJson,
  readAutosave,
  runDeterminismSelfTest,
  writeAutosave,
  type GameState,
} from './save';
import { createSimCore, stepSimMinute, type SimCore } from './simCore';
import { loadAllSprites } from './sprites';
import { StormFx } from './stormFx';
import { ChunkedTileMap } from './tilesRender';
import { read3dFlag, switchRenderer } from './render3d/flags';
import { PhotoCapture } from './photoCapture';
import { GOD_MODE, Ui } from './ui';
import { VideoCapture } from './videoCapture';
import {
  discoveryLabel,
  FogOverlay,
  HighlightLayer,
  VisionLight,
} from './vision';
import {
  DEFAULT_SEED,
  isBerryTile,
  TILE_COLORS,
  TILE_LABELS,
  type TileType,
  type World,
} from './world';
import './style.css';

interface ActiveFloat {
  text: Text;
  life: number;
}

type Sim = SimCore;

async function boot(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) throw new Error('#app missing');

  if (readSelftestFlag()) {
    const result = runDeterminismSelfTest();
    console.log(result.message);
    appRoot.innerHTML = `<pre class="selftest ${result.pass ? 'pass' : 'fail'}">${result.message}</pre>`;
    return;
  }

  if (read3dFlag()) {
    const { runRenderer3D } = await import('./render3d/run');
    await runRenderer3D(appRoot);
    return;
  }

  appRoot.innerHTML = '';
  const canvasHost = document.createElement('div');
  canvasHost.id = 'stage';
  appRoot.appendChild(canvasHost);

  let paused = false;
  let speed = readFastFlag() ? 10 : 1;
  let recording = readRecFlag();
  let wasSick = false;
  let recipesSeen = 0;
  let lastAutosaveHour = -1;
  let pendingContinue: GameState | null = null;

  const autosave = readAutosave();
  if (autosave && !readRecFlag()) {
    const choice = await offerContinue(appRoot, autosave);
    if (choice === 'continue') pendingContinue = autosave;
    else if (choice === 'new') clearAutosave();
  }

  const initialSeed =
    pendingContinue?.seed ?? readSeedFromUrl() ?? DEFAULT_SEED;
  const sim: Sim = createSimCore(initialSeed);
  writeSeedToUrl(sim.seed);

  await loadAllSprites();

  const pixi = new Application();
  await pixi.init({
    // Match sea so any gap beyond the fringe still reads as ocean.
    background: TILE_COLORS.sea,
    resizeTo: canvasHost,
    antialias: false,
  });
  canvasHost.appendChild(pixi.canvas);

  const worldLayer = new Container();
  const tileMap = new ChunkedTileMap();
  const entityLayer = new Container();
  entityLayer.sortableChildren = true;
  const fogOverlay = new FogOverlay();
  const fireLayer = new FireLayer();
  const highlights = new HighlightLayer();
  const floatLayer = new Container();
  const stormFx = new StormFx();
  // Ground → entities → soft fog → fire/smoke (through fog) → highlights.
  worldLayer.addChild(
    tileMap.root,
    entityLayer,
    fogOverlay.root,
    fireLayer.root,
    stormFx.boltGfx,
    highlights.root,
    floatLayer,
  );
  const recUi = new RecordingUi();
  pixi.stage.addChild(worldLayer);
  pixi.stage.addChild(stormFx.root);
  pixi.stage.addChild(recUi.screenRoot);

  const props = new PropLayer(entityLayer);
  const manActor = new ManActor();
  const visionLight = new VisionLight();
  visionLight.attach(manActor.root);
  entityLayer.addChild(manActor.root);
  const floats: ActiveFloat[] = [];
  worldLayer.addChild(recUi.worldRoot);
  const minimap = new Minimap(appRoot);
  const thoughts = new ThoughtDirector();
  let ui!: Ui;
  let strikeMode = false;
  let intro: IntroSequence | null = null;
  let introDone = true;
  let video!: VideoCapture;
  let photo!: PhotoCapture;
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
      if (recording) return;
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
    onStrikeToggle: () => {
      if (!GOD_MODE) return;
      strikeMode = !strikeMode;
      ui.setStrikeMode(strikeMode);
    },
    onSave: () => {
      exportSave();
    },
    onLoadFile: (file: File) => {
      void importSaveFile(file);
    },
    onRecModeToggle: () => {
      if (intro?.active) return;
      if (video.isRecording) {
        ui.logMessage(
          clock(),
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
        ui.logMessage(clock(), 'Turn on Rec Mode first');
        return;
      }
      video.setClipsEnabled(!video.clipsEnabled);
      ui.setClipsEnabled(video.clipsEnabled);
    },
    onPhoto: () => {
      void photo.snap();
    },
    onVolume: (v: number) => {
      gameAudio.setMuted(false);
      gameAudio.setVolume(v);
      ui.setMuted(false);
    },
    onRendererToggle: () => {
      switchRenderer('3d');
    },
  };

  ui = new Ui(appRoot, sim.seed, uiCallbacks, { rendererMode: '2d' });
  const clock = () => formatGameClock(sim.gameHours);

  video = new VideoCapture({
    pixi,
    getCanvas: () => pixi.canvas,
    host: canvasHost,
    parent: appRoot,
    getMeta: () => ({
      seed: sim.seed,
      episode: 1,
      dayStart: Math.floor(sim.gameHours / 24) + 1,
    }),
    getClock: clock,
    onLog: (msg) => ui.logEvent(clock(), msg),
  });
  photo = new PhotoCapture({
    parent: appRoot,
    getCanvas: () => pixi.canvas,
    getMeta: () => ({
      seed: sim.seed,
      day: Math.floor(sim.gameHours / 24) + 1,
      clock: clock().replace(/^Day \d+\s+/, ''),
    }),
    beforeCapture: () => appRoot.classList.add('photo-capturing'),
    afterCapture: () => appRoot.classList.remove('photo-capturing'),
    onLog: (msg) => ui.logEvent(clock(), msg),
  });
  recUi.layout(pixi.screen.width);

  const snapshot = (): GameState =>
    captureGameState(sim, speed, ui.getLogEntries());

  const exportSave = (): void => {
    downloadGameState(snapshot());
    ui.logEvent(clock(), 'Game saved.');
  };

  const doAutosave = (): void => {
    writeAutosave(snapshot());
    lastAutosaveHour = Math.floor(sim.gameHours);
  };

  const applyLoadedState = (state: GameState): void => {
    const next = applyGameState(state);
    Object.assign(sim, next);
    // Object.assign copies refs; replace nested objects explicitly.
    sim.world = next.world;
    sim.man = next.man;
    sim.brain = next.brain;
    sim.weather = next.weather;
    sim.seenTypes = next.seenTypes;
    hourAcc = 0;
    strikeMode = false;
    wasSick = sim.man.isSick;
    recipesSeen = sim.man.foundRecipes.size;
    lastAutosaveHour = Math.floor(sim.gameHours);
    ui.setStrikeMode(false);
    writeSeedToUrl(sim.seed);
    ui.setSeed(sim.seed);
    ui.restoreLog(state.log);
    speed = Math.max(0, state.speed);
    ui.setSpeedExternal(speed, uiCallbacks);
    clearFloats(floats, floatLayer);
    highlights.clear();
    fireLayer.clear();
    tileMap.rebuild(sim.world);
    props.rebuild(sim.world);
    fogOverlay.rebuild(sim.world);
    fogOverlay.setViewer(sim.man.x, sim.man.y);
    fogOverlay.sync();
    fireLayer.sync(sim.world);
    tileMap.markAllDirty();
    tileMap.redrawDirty();
    manActor.update(sim.man);
    worldLayer.scale.set(
      recording
        ? REC_ZOOM
        : Math.max(DEFAULT_ZOOM, cam.minZoomFor(pixi, sim.world.size)),
    );
    cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
    stormFx.resize(pixi.screen.width, pixi.screen.height);
    minimap.draw(sim.world, sim.man);
    pushHud(ui, sim, clock());
    if (recording) recUi.update(clock(), sim.man.stats, speed);
    ui.logEvent(clock(), 'Game loaded.');
  };

  const importSaveFile = async (file: File): Promise<void> => {
    try {
      const text = await file.text();
      const state = parseGameStateJson(text);
      applyLoadedState(state);
      writeAutosave(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ui.logMessage(clock(), `Load failed: ${msg}`);
    }
  };

  /** Iso world position (pre-camera) for world-space bubbles. */
  const manWorldPos = (): { x: number; y: number } => {
    const p = sim.man.renderPos();
    return gridToScreen(p.x, p.y);
  };

  const noteVideoEvent = (name: string, triggerClip = true): void => {
    if (video.isRecording) video.noteEvent(name, clock(), triggerClip);
  };

  const applyRecordingMode = (on: boolean): void => {
    recording = on;
    cam.setRecording(on);
    ui.setRecordingMode(on);
    recUi.setActive(on);
    minimap.canvas.classList.toggle('rec-hidden', on);
    canvasHost.classList.toggle('rec-mode', on);
    if (on) {
      worldLayer.scale.set(REC_ZOOM);
      cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
      highlights.setHover(null);
      ui.setHoverLabel(null);
    } else {
      const zMin = cam.minZoomFor(pixi, sim.world.size);
      worldLayer.scale.set(Math.max(DEFAULT_ZOOM, zMin));
      cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
    }
  };

  const toggleVideoCapture = async (): Promise<void> => {
    if (!recording) {
      applyRecordingMode(true);
    }
    await video.toggle();
    ui.setVideoRecording(video.isRecording);
  };

  const pulseDiscoveryZoom = (): void => {
    if (!recording) return;
    cam.pulseZoom(REC_ZOOM_DISCOVERY, 2, REC_ZOOM);
  };

  const tryShowThought = (): void => {
    if (!recording) return;
    const kind = thoughts.peek();
    if (!kind) return;
    const text = thoughtFor(kind, thoughts.words());
    if (!text) {
      thoughts.take();
      return;
    }
    if (recUi.tryBubble(text, manWorldPos(), performance.now())) {
      thoughts.take();
    }
  };

  /** Accumulates fractional game hours; drained in fixed 1-minute steps. */
  let hourAcc = 0;
  /** Safety cap so a single frame can't freeze the tab at extreme speeds. */
  const MAX_STEPS_PER_FRAME = 12_000;
  let minimapAcc = 0;
  let soundAcc = 0;
  let stepAcc = 0;

  const refreshTiles = (dirtyAroundMan: boolean): void => {
    if (dirtyAroundMan) {
      tileMap.markDirtyAround(sim.man.x, sim.man.y, 2);
      props.refreshAround(sim.man.x, sim.man.y, 2);
    }
    tileMap.redrawDirty();
    fireLayer.sync(sim.world);
  };

  const loadWorld = (seed: number): void => {
    const next = createSimCore(seed >>> 0);
    Object.assign(sim, next);
    sim.world = next.world;
    sim.man = next.man;
    sim.brain = next.brain;
    sim.weather = next.weather;
    sim.seenTypes = next.seenTypes;
    hourAcc = 0;
    strikeMode = false;
    wasSick = false;
    recipesSeen = 0;
    lastAutosaveHour = Math.floor(sim.gameHours);
    ui.setStrikeMode(false);
    writeSeedToUrl(sim.seed);
    ui.setSeed(sim.seed);
    ui.clearLog();
    clearFloats(floats, floatLayer);
    highlights.clear();
    fireLayer.clear();
    tileMap.rebuild(sim.world);
    props.rebuild(sim.world);
    fogOverlay.rebuild(sim.world);
    revealStart(sim, ui, highlights, thoughts, pulseDiscoveryZoom);
    fogOverlay.setViewer(sim.man.x, sim.man.y);
    fogOverlay.sync();
    fireLayer.sync(sim.world);
    tileMap.markAllDirty();
    tileMap.redrawDirty();
    manActor.update(sim.man);
    worldLayer.scale.set(
      recording
        ? REC_ZOOM
        : Math.max(DEFAULT_ZOOM, cam.minZoomFor(pixi, sim.world.size)),
    );
    cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
    stormFx.resize(pixi.screen.width, pixi.screen.height);
    minimap.draw(sim.world, sim.man);
    pushHud(ui, sim, clock());
    if (recording) recUi.update(clock(), sim.man.stats, speed);
    doAutosave();
  };

  if (readFastFlag()) {
    ui.setSpeedExternal(10, uiCallbacks);
  }

  tileMap.rebuild(sim.world);
  props.rebuild(sim.world);
  fogOverlay.rebuild(sim.world);
  if (pendingContinue) {
    applyLoadedState(pendingContinue);
    pendingContinue = null;
  } else {
    revealStart(sim, ui, highlights, thoughts, pulseDiscoveryZoom);
    fogOverlay.setViewer(sim.man.x, sim.man.y);
    fogOverlay.sync();
    fireLayer.sync(sim.world);
    tileMap.markAllDirty();
    tileMap.redrawDirty();
    manActor.update(sim.man);
    cam.snapToMan(sim.man, pixi, worldLayer, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
    stormFx.resize(pixi.screen.width, pixi.screen.height);
    minimap.draw(sim.world, sim.man);
    pushHud(ui, sim, clock());
    lastAutosaveHour = Math.floor(sim.gameHours);
    doAutosave();
  }

  applyRecordingMode(recording);

  if (recording && readIntroFlag()) {
    introDone = false;
    fogOverlay.root.alpha = 0;
    fireLayer.root.alpha = 0;
    highlights.root.alpha = 0;
    floatLayer.alpha = 0;
    intro = new IntroSequence({
      uiParent: pixi.stage,
      tileRoot: tileMap.root,
      entityRoot: entityLayer,
      manRoot: manActor.root,
      spawn: { x: sim.man.x, y: sim.man.y },
      boltParent: worldLayer,
    });
    intro.resize(pixi.screen.width, pixi.screen.height);
    intro.onIslandReveal = (radius) => {
      tileMap.setIntroReveal(sim.man.x, sim.man.y, radius);
      props.setIntroReveal(sim.man.x, sim.man.y, radius);
    };
    intro.start();
  }

  setupCameraControls(
    worldLayer,
    canvasHost,
    cam,
    () => sim.man,
    pixi,
    () => sim.world.size,
  );
  setupHoverLabels(
    worldLayer,
    canvasHost,
    () => sim,
    ui,
    highlights,
    () => recording,
  );
  setupGodStrike(
    worldLayer,
    canvasHost,
    () => sim,
    () => strikeMode,
    (on) => {
      strikeMode = on;
      ui.setStrikeMode(on);
    },
    (pos) => {
      if (!sim.world.igniteTree(pos.x, pos.y)) return;
      stormFx.strikeAt(pos.x, pos.y);
      fireLayer.sync(sim.world);
      props.refreshAround(pos.x, pos.y, 1);
      tileMap.markDirtyAround(pos.x, pos.y, 1);
      tileMap.redrawDirty();
      ui.logEvent(clock(), 'The god struck a tree.');
      fogOverlay.markDirty();
    },
  );

  window.addEventListener('keydown', (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    void gameAudio.unlock();
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      const muted = gameAudio.toggleMute();
      ui.setMuted(muted);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      exportSave();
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
        ui.logMessage(clock(), 'Turn on Rec Mode first');
        return;
      }
      video.setClipsEnabled(!video.clipsEnabled);
      ui.setClipsEnabled(video.clipsEnabled);
      return;
    }
    if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      void photo.snap();
      return;
    }
    if (photo.isOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        photo.close();
        return;
      }
      if (e.key === 'Enter' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        photo.download();
        return;
      }
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (intro?.active) return;
      if (video.isRecording) {
        ui.logMessage(
          clock(),
          'Stop video capture before leaving Recording Mode',
        );
        return;
      }
      applyRecordingMode(!recording);
      return;
    }
    const spd = speedFromKey(e.key);
    if (spd !== null) {
      e.preventDefault();
      speed = spd;
      ui.setSpeedFromHotkey(spd, uiCallbacks);
      return;
    }
    if ((e.key === 'g' || e.key === 'G') && GOD_MODE) {
      e.preventDefault();
      strikeMode = !strikeMode;
      ui.setStrikeMode(strikeMode);
    }
  });

  window.addEventListener('pointerdown', () => {
    void gameAudio.unlock();
  });

  canvasHost.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  canvasHost.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file || !file.name.toLowerCase().endsWith('.json')) {
      ui.logMessage(clock(), 'Load failed: drop a .json save file');
      return;
    }
    void importSaveFile(file);
  });

  window.addEventListener('beforeunload', () => {
    doAutosave();
  });

  function tickSoundscape(dtSec: number): void {
    soundAcc += dtSec;
    if (soundAcc >= 0.35) {
      soundAcc = 0;
      const p = sim.man.renderPos();
      gameAudio.setOceanDistance(distanceToSea(sim.world, p.x, p.y));
      const hour = ((sim.gameHours % 24) + 24) % 24;
      const day =
        hour >= 5 && hour < 19 ? Math.sin(((hour - 5) / 14) * Math.PI) : 0;
      gameAudio.setBirdDay(day);
      const fire = sim.world.nearestFire({
        x: Math.round(p.x),
        y: Math.round(p.y),
      });
      let amt = 0;
      if (fire) {
        const d = Math.abs(fire.x - p.x) + Math.abs(fire.y - p.y);
        amt = Math.max(0, 1 - d / 14);
      }
      gameAudio.setFireAmount(amt);
    }
    if (sim.man.alive && sim.man.moving) {
      const gap = speed > 50 ? 1.15 : speed > 10 ? 0.65 : 0.42;
      stepAcc += dtSec;
      if (stepAcc >= gap) {
        stepAcc = 0;
        const p = sim.man.renderPos();
        const tx = Math.round(p.x);
        const ty = Math.round(p.y);
        const tile = sim.world.inBounds(tx, ty) ? sim.world.get(tx, ty) : 'grass';
        gameAudio.playFootstep(tile === 'sand');
      }
    } else {
      stepAcc = 0;
    }
  }

  pixi.ticker.add((ticker) => {
    const dt = ticker.deltaMS;
    const dtSec = dt / 1000;
    tileMap.tickShore(dtSec);
    tickSoundscape(dtSec);

    if (intro?.active) {
      intro.resize(pixi.screen.width, pixi.screen.height);
      intro.tick(dtSec);
      cam.tick(sim.man, pixi, worldLayer, sim.world.size);
      cam.tickZoom(worldLayer, dtSec);
      tileMap.tickShimmer(dtSec, sim.world.size);
      video.tick(dtSec, ticker.FPS);
      if (!intro.active && !introDone) {
        introDone = true;
        tileMap.clearIntroReveal();
        props.clearIntroReveal();
        fogOverlay.root.alpha = 1;
        fireLayer.root.alpha = 1;
        highlights.root.alpha = 1;
        floatLayer.alpha = 1;
        manActor.root.alpha = 1;
        intro = null;
      }
      return;
    }

    tickFloats(floats, floatLayer, sim.man, dtSec);
    visionLight.tick(dtSec);
    highlights.tick(dtSec, sim.man);
    fireLayer.tick(dtSec);
    stormFx.resize(pixi.screen.width, pixi.screen.height);
    stormFx.setRaining(sim.weather.isStorming(sim.gameHours));
    cam.tick(sim.man, pixi, worldLayer, sim.world.size);
    cam.tickZoom(worldLayer, dtSec);
    const shake = stormFx.tick(dtSec);
    worldLayer.x += shake.x;
    worldLayer.y += shake.y;
    const view = sim.man.renderPos();
    fogOverlay.setViewer(view.x, view.y);
    fogOverlay.sync();
    tileMap.tickShimmer(dtSec, sim.world.size);
    tileMap.updateVisibility(worldLayer, pixi.screen.width, pixi.screen.height);
    recUi.layout(pixi.screen.width);

    if (recording) {
      recUi.tickBubble(dtSec, manWorldPos());
      recUi.update(clock(), sim.man.stats, speed);
      tryShowThought();
    }
    video.tick(dtSec, ticker.FPS);

    minimapAcc += dt;
    if (minimapAcc >= 200) {
      minimapAcc = 0;
      if (!recording) minimap.draw(sim.world, sim.man);
    }

    if (!sim.man.alive) {
      if (!sim.diedLogged) {
        sim.diedLogged = true;
        ui.logMessage(clock(), deathMessage(sim));
        noteVideoEvent('DEATH');
      }
      manActor.update(sim.man);
      pushHud(ui, sim, clock());
      return;
    }

    if (paused || speed === 0) {
      manActor.update(sim.man);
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
      if (
        runGameMinute(
          sim,
          ui,
          clock,
          floats,
          floatLayer,
          fogOverlay,
          highlights,
          fireLayer,
          stormFx,
          props,
          tileMap,
          thoughts,
          pulseDiscoveryZoom,
          noteVideoEvent,
        )
      ) {
        tilesDirty = true;
      }
    }

    // Rising-edge sickness / recipe thoughts after sim steps.
    if (sim.man.isSick && !wasSick) {
      thoughts.noteSick();
      noteVideoEvent('SICK');
      gameAudio.playUgh();
    }
    wasSick = sim.man.isSick;
    const recipeCount = sim.man.foundRecipes.size;
    if (recipeCount > recipesSeen) {
      thoughts.noteRecipe();
      noteVideoEvent('RECIPE');
      gameAudio.playDiscovery('RECIPE');
    }
    recipesSeen = recipeCount;

    if (tilesDirty) refreshTiles(true);

    const hour = Math.floor(sim.gameHours);
    if (hour !== lastAutosaveHour) doAutosave();

    manActor.update(sim.man);
    pushHud(ui, sim, clock());
  });
}

/**
 * One fixed in-game minute: shared sim core + visual/log side effects.
 * Returns true if tiles should redraw.
 */
function runGameMinute(
  sim: Sim,
  ui: Ui,
  clock: () => string,
  floats: ActiveFloat[],
  floatLayer: Container,
  fogOverlay: FogOverlay,
  highlights: HighlightLayer,
  fireLayer: FireLayer,
  stormFx: StormFx,
  props: PropLayer,
  tileMap: ChunkedTileMap,
  thoughts: ThoughtDirector,
  onDiscovery: () => void,
  onVideoEvent: (name: string) => void,
): boolean {
  const { events, tilesDirty } = stepSimMinute(sim);

  for (const ev of events) {
    if (ev.kind === 'lightning') {
      stormFx.strikeAt(ev.x!, ev.y!);
      fireLayer.sync(sim.world);
      props.refreshAround(ev.x!, ev.y!, 1);
      tileMap.markDirtyAround(ev.x!, ev.y!, 1);
      ui.logEvent(clock(), ev.message ?? 'Lightning struck a tree.');
      fogOverlay.markDirty();
      onVideoEvent('LIGHTNING');
    } else if (ev.kind === 'ash') {
      ui.logMessage(clock(), ev.message ?? 'Discovered ASH');
      highlights.spawnDiscovery(ev.x ?? sim.man.x, ev.y ?? sim.man.y, 'ASH');
      thoughts.noteDiscovery('ASH');
      onDiscovery();
      onVideoEvent('ASH');
      gameAudio.playDiscovery('ASH');
    } else if (ev.kind === 'discovery') {
      if (ev.message) {
        ui.logMessage(clock(), ev.message);
      } else if (ev.type) {
        ui.logDiscovery(clock(), ev.type);
      }
      const label =
        ev.label ??
        (ev.type ? discoveryLabel(ev.type) : null);
      if (label && ev.x !== undefined && ev.y !== undefined) {
        highlights.spawnDiscovery(ev.x, ev.y, label);
      }
      if (ev.message || ev.type) {
        thoughts.noteDiscovery(label ?? ev.message ?? '?');
        onDiscovery();
        onVideoEvent(label ?? String(ev.type));
        if (label) gameAudio.playDiscovery(label);
      }
      fogOverlay.markDirty();
    } else if (ev.kind === 'log' && ev.message) {
      ui.logMessage(clock(), ev.message);
      noteThoughtFromLog(ev.message, thoughts);
      if (
        ev.message.toLowerCase().includes('burned') ||
        ev.message.toLowerCase().includes('fire is hot')
      ) {
        onVideoEvent('BURNED');
        gameAudio.playYelp();
      }
    }
  }

  spawnFloats(
    sim.brain.takePendingFloats(),
    floats,
    floatLayer,
    sim.man,
    highlights,
  );

  fireLayer.sync(sim.world);
  if (sim.man.action === 'drink') gameAudio.playGulp();
  if (sim.man.action === 'eat') gameAudio.playCrunch();
  return tilesDirty;
}

function noteThoughtFromLog(msg: string, thoughts: ThoughtDirector): void {
  const lower = msg.toLowerCase();
  if (lower.includes('burned') || lower.includes('fire is hot')) {
    thoughts.noteBurned();
  } else if (lower.includes('got sick') || lower.includes('salty. sick')) {
    thoughts.noteSick();
  } else if (lower.includes('no water known')) {
    thoughts.noteThirstySearch();
  } else if (
    lower.includes('combined') ||
    lower.includes('stick + fire') ||
    lower.includes('torch + bundle') ||
    lower.includes('axe + tree') ||
    lower.includes('berry + campfire')
  ) {
    thoughts.noteRecipe();
  } else if (lower.startsWith('discovered ')) {
    thoughts.noteDiscovery(msg);
  }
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

function readSelftestFlag(): boolean {
  const raw = new URLSearchParams(window.location.search).get('selftest');
  return raw === '1' || raw === 'true';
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

function revealStart(
  sim: Sim,
  ui: Ui,
  highlights: HighlightLayer,
  thoughts: ThoughtDirector,
  onDiscovery: () => void,
): void {
  logNewTypes(
    sim.world.revealAround(sim.man.pos),
    sim.seenTypes,
    ui,
    formatGameClock(sim.gameHours),
    sim.man,
    highlights,
    thoughts,
    onDiscovery,
  );
}

function logNewTypes(
  discovered: { x: number; y: number; type: TileType }[],
  seenTypes: Set<TileType>,
  ui: Ui,
  clockLabel: string,
  man: Man | undefined,
  highlights: HighlightLayer,
  thoughts: ThoughtDirector,
  onDiscovery: () => void,
): void {
  let anyNew = false;
  for (const d of discovered) {
    if (seenTypes.has(d.type)) continue;
    seenTypes.add(d.type);
    anyNew = true;
    man?.gainIntelligence();
    if (d.type === 'burningTree') {
      ui.logMessage(clockLabel, 'Discovered FIRE. Bright. Warm.');
      highlights.spawnDiscovery(d.x, d.y, 'FIRE');
      thoughts.noteDiscovery('FIRE');
    } else if (d.type === 'burntStump') {
      ui.logMessage(clockLabel, 'Discovered ASH');
      highlights.spawnDiscovery(d.x, d.y, 'ASH');
      thoughts.noteDiscovery('ASH');
    } else if (d.type === 'campfire') {
      ui.logMessage(clockLabel, 'Discovered CAMPFIRE');
      highlights.spawnDiscovery(d.x, d.y, 'CAMPFIRE');
      thoughts.noteDiscovery('CAMPFIRE');
    } else {
      ui.logDiscovery(clockLabel, d.type);
      highlights.spawnDiscovery(d.x, d.y, discoveryLabel(d.type));
      thoughts.noteDiscovery(discoveryLabel(d.type));
    }
  }
  if (anyNew) onDiscovery();
}

const DISCOVERY_FLOATS = new Set([
  'FIRE',
  'SMOKE',
  'ASH',
  'TORCH',
  'CAMPFIRE',
]);

function spawnFloats(
  pending: FloatingText[],
  floats: ActiveFloat[],
  layer: Container,
  man: Man,
  highlights: HighlightLayer,
): void {
  const p = man.renderPos();
  const s = gridToScreen(p.x, p.y);
  for (const f of pending) {
    const discovered = /^Discovered\s+(.+)$/i.exec(f.text);
    if (discovered) {
      const label = discovered[1]!.trim().split(/[.\s]/)[0]!.toUpperCase();
      highlights.spawnDiscovery(man.x, man.y, label);
      continue;
    }
    const upper = f.text.toUpperCase();
    if (DISCOVERY_FLOATS.has(upper)) {
      highlights.spawnDiscovery(man.x, man.y, upper);
    }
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

function setupGodStrike(
  worldLayer: Container,
  host: HTMLElement,
  getSim: () => Sim,
  getStrikeMode: () => boolean,
  setStrikeMode: (on: boolean) => void,
  onStrike: (pos: { x: number; y: number }) => void,
): void {
  host.addEventListener('pointerdown', (e) => {
    if (!getStrikeMode()) return;
    if (e.button !== 0) return;
    const sim = getSim();
    const rect = host.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const scale = worldLayer.scale.x;
    const worldX = (sx - worldLayer.x) / scale;
    const worldY = (sy - worldLayer.y) / scale;
    const tile = pickTileAt(sim.world, worldX, worldY);
    if (!tile) return;
    if (sim.world.get(tile.x, tile.y) !== 'tree') return;
    e.preventDefault();
    e.stopPropagation();
    onStrike(tile);
    setStrikeMode(false);
  });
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

function setupHoverLabels(
  worldLayer: Container,
  host: HTMLElement,
  getSim: () => Sim,
  ui: Ui,
  highlights: HighlightLayer,
  isRecording: () => boolean,
): void {
  const update = (e: PointerEvent): void => {
    if (isRecording()) {
      highlights.setHover(null);
      ui.setHoverLabel(null);
      return;
    }
    const hit = pickHover(
      worldLayer,
      host,
      getSim(),
      e.clientX,
      e.clientY,
    );
    highlights.setHover(hit.tile);
    ui.setHoverLabel(hit.label, e.clientX, e.clientY);
  };

  host.addEventListener('pointermove', update);
  host.addEventListener('pointerleave', () => {
    highlights.setHover(null);
    ui.setHoverLabel(null);
  });
}

function pickHover(
  worldLayer: Container,
  host: HTMLElement,
  sim: Sim,
  clientX: number,
  clientY: number,
): { label: string | null; tile: { x: number; y: number } | null } {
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
    return {
      label: man.alive ? 'The man' : 'The man (dead)',
      tile: null,
    };
  }

  const tile = pickTileAt(world, worldX, worldY);
  if (!tile || !world.inBounds(tile.x, tile.y)) {
    return { label: 'Sea', tile: null };
  }

  const type = world.get(tile.x, tile.y);
  if (type === 'sea') return { label: 'Sea', tile };
  if (world.known[tile.y]![tile.x] === null) {
    return { label: 'Unknown', tile };
  }
  let label = titleCase(TILE_LABELS[type]);
  if (isBerryTile(type) && !world.hasBerries[tile.y]![tile.x]) {
    label += ' (empty)';
  }
  return { label, tile };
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
