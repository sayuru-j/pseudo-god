import { gameAudio } from '../audio';
import { GAME_MINUTE_HOURS, realMsToGameHours } from '../iso';
import { PhotoCapture } from '../photoCapture';
import { readRecFlag } from '../recording';
import type { SimStepEvent } from '../simCore';
import {
  clockLabel,
  createSimCore,
  revealStartCore,
  stepSimMinute,
  type SimCore,
} from '../simCore';
import { GOD_MODE, Ui } from '../ui';
import { VideoCapture } from '../videoCapture';
import { DEFAULT_SEED } from '../world';
import { Renderer3D, type RenderStats } from './Renderer3D';
import type { EnvQuality, EnvSyncExtras } from './env';
import { switchRenderer } from './flags';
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

/**
 * Same sim as the Pixi client (`createSimCore` / `stepSimMinute`), drawn with three.js.
 * Pixi is not started. Open with `?r=3d`.
 */
export async function runRenderer3D(appRoot: HTMLElement): Promise<void> {
  appRoot.innerHTML = '';
  const canvasHost = document.createElement('div');
  canvasHost.id = 'stage';
  appRoot.appendChild(canvasHost);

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
  const view = new Renderer3D(canvasHost, quality);
  await view.init();

  let paused = false;
  let extrasOverride: EnvSyncExtras | null = null;
  let speed = 1;
  let sim!: SimCore;
  let hourAcc = 0;
  let diedLogged = false;
  let strikeMode = false;
  let pendingTilesDirty = false;
  let recording = readRecFlag();
  /** Previous man render position (tiles), for velocity (grass push, foliage). */
  let prevPos: { x: number; y: number } | null = null;

  let video!: VideoCapture;
  let photo!: PhotoCapture;

  const setStrikeMode = (on: boolean): void => {
    strikeMode = on;
    ui.setStrikeMode(on);
    // Targeting clicks must not start a pan while recording or striking.
    view.setPanningEnabled(!on && !recording);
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
      view.setPanningEnabled(!strikeMode);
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
    view.applyViewSettings(viewSettings);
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

  const ui = new Ui(appRoot, readSeed(), {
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
    onRendererToggle: () => {
      switchRenderer('pixi');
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
  }, { rendererMode: '3d', quality });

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
    getCanvas: () => {
      view.render();
      return view.canvas;
    },
    getMeta: () => {
      const label = clockLabel(sim);
      return {
        seed: sim.seed,
        day: Math.floor(sim.gameHours / 24) + 1,
        clock: label.replace(/^Day \d+\s+/, ''),
      };
    },
    beforeCapture: () => {
      appRoot.classList.add('photo-capturing');
      view.render();
    },
    afterCapture: () => appRoot.classList.remove('photo-capturing'),
    onLog: (msg) => ui.logEvent(clockLabel(sim), msg),
  });

  applyRecordingMode(recording);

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

  const load = (seed: number): void => {
    sim = createSimCore(seed >>> 0);
    diedLogged = false;
    hourAcc = 0;
    setStrikeMode(false);
    applyTimeLock();
    const events = revealStartCore(sim);
    view.setWorld(sim.world);
    view.setFollow(true);
    prevPos = null;
    ui.setSeed(sim.seed);
    writeSeed(sim.seed);
    ui.logMessage(clockLabel(sim), `Renderer: three.js · seed ${sim.seed}`);
    for (const ev of events) noteEvent(ui, sim, ev, video);
    pushHud(ui, sim);
  };

  load(readSeed());
  ui.setFollowing(view.isFollowing());

  // God strike: click a tree while targeting to ignite + visual bolt.
  if (GOD_MODE) {
    canvasHost.addEventListener(
      'pointerdown',
      (e) => {
        if (!strikeMode || e.button !== 0) return;
        const tile = view.pickTile(e.clientX, e.clientY);
        if (!tile) return;
        if (sim.world.get(tile.x, tile.y) !== 'tree') return;
        e.preventDefault();
        e.stopPropagation();
        if (!sim.world.igniteTree(tile.x, tile.y, sim.gameHours)) return;
        view.strikeLightning(tile.x + 0.5, tile.y + 0.5);
        pendingTilesDirty = true;
        ui.logEvent(clockLabel(sim), 'The god struck a tree.');
        setStrikeMode(false);
      },
      true,
    );

    window.addEventListener('keydown', (e) => {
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
    });
  }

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
      ui.setMuted(gameAudio.toggleMute());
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
      if (video.isRecording) {
        ui.logMessage(
          clockLabel(sim),
          'Stop video capture before leaving Recording Mode',
        );
        return;
      }
      applyRecordingMode(!recording);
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
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      if (recording) return;
      if (view.isFollowing()) view.setFollow(false);
      else view.setFollow(true);
    }
    if (e.key === 'o' || e.key === 'O') {
      e.preventDefault();
      const next = !viewSettings.overview;
      applyViewPatch({ overview: next });
    }
  });

  window.addEventListener('pointerdown', () => {
    void gameAudio.unlock();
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
    const dtMs = Math.min(250, now - last);
    last = now;
    const dt = dtMs / 1000;
    let tilesDirty = pendingTilesDirty;
    pendingTilesDirty = false;

    if (!paused && speed > 0 && sim.man.alive) {
      hourAcc += realMsToGameHours(dtMs * speed);
      let steps = 0;
      while (
        hourAcc >= GAME_MINUTE_HOURS &&
        steps < MAX_STEPS_PER_FRAME &&
        sim.man.alive
      ) {
        hourAcc -= GAME_MINUTE_HOURS;
        steps += 1;
        const result = stepSimMinute(sim);
        if (result.tilesDirty) tilesDirty = true;
        for (const ev of result.events) {
          noteEvent(ui, sim, ev, video);
          // Visual-only bolt where the sim already struck (tile centre).
          if (ev.kind === 'lightning' && ev.x !== undefined && ev.y !== undefined) {
            view.strikeLightning(ev.x + 0.5, ev.y + 0.5);
          }
        }
        sim.brain.takePendingFloats();
      }
      // Snap the displayed / lighting clock back after sim minutes advance.
      if (lockedClockHours() !== null) applyTimeLock();
    } else if (lockedClockHours() !== null) {
      applyTimeLock();
    }

    if (!sim.man.alive && !diedLogged) {
      diedLogged = true;
      sim.diedLogged = true;
      ui.logMessage(clockLabel(sim), deathLine(sim.man.deathCause));
    }

    const cur = sim.man.renderPos();
    const vel =
      prevPos && dt > 1e-4
        ? { x: (cur.x - prevPos.x) / dt, y: (cur.y - prevPos.y) / dt }
        : { x: 0, y: 0 };
    prevPos = { x: cur.x, y: cur.y };
    // Read-only sim inputs for the environment: clock + weather flags.
    // The sim treats a storm as the only rain; snow is not simulated.
    const simStorm = sim.weather.isStorming(sim.gameHours);
    const weather = viewSettings.weather;
    const storming =
      weather === 'auto'
        ? simStorm
        : weather === 'storm';
    const raining =
      weather === 'auto'
        ? simStorm
        : weather === 'rain' || weather === 'storm';
    view.sync(
      sim.man,
      dt,
      tilesDirty,
      vel,
      {
        gameHours: sim.gameHours,
        raining,
        storming,
        snowing: false,
        ...extrasOverride,
      },
      paused ? 0 : speed,
    );
    view.render();

    const stats = view.getStats();
    video.tick(dt, stats.fps);

    hudAcc += dt;
    if (hudAcc >= 0.25) {
      hudAcc = 0;
      pushHud(ui, sim);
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
}

function noteEvent(
  ui: Ui,
  sim: SimCore,
  ev: SimStepEvent,
  video?: VideoCapture,
): void {
  const clock = clockLabel(sim);
  if (ev.kind === 'lightning') {
    ui.logEvent(clock, ev.message ?? 'Lightning struck a tree.');
    video?.noteEvent('lightning', clock, true);
    return;
  }
  if (ev.kind === 'discovery') {
    if (ev.message) ui.logMessage(clock, ev.message);
    else if (ev.type) ui.logDiscovery(clock, ev.type);
    video?.noteEvent(ev.type ? `discover_${ev.type}` : 'discovery', clock, true);
    return;
  }
  if (ev.message) ui.logMessage(clock, ev.message);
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
  url.searchParams.set('r', '3d');
  history.replaceState(null, '', url.toString());
}

function rollSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] ?? 1;
}
