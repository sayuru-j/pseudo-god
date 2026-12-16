import { GAME_MINUTE_HOURS, REAL_SECONDS_PER_GAME_HOUR, realMsToGameHours } from '../iso';
import { stepSimMinute, type SimCore, type SimStepEvent } from '../simCore';
import type { Renderer3D } from '../render3d/Renderer3D';
import type { EnvSyncExtras } from '../render3d/env/environment';
import type { StoryDirector } from '../story/storyDirector';
import type { CinematicDialogue } from './cinematicDialogue';
import type { TabCapture } from './tabCapture';
import {
  CINE_RESOLUTIONS,
  type CineProgress,
  type CineRecordOptions,
  type CineCancelCheck,
  type CineSource,
} from './types';
import { WebCodecsVideoRecorder } from './webCodecsEncoder';

export interface OfflineCaptureHooks {
  view: Renderer3D;
  sim: SimCore;
  source: CineSource;
  storyDirector?: StoryDirector | null;
  dialogue?: CinematicDialogue;
  tab?: TabCapture;
  tabDialogueActive?: () => boolean;
  setTabVisible?: (capturing: boolean) => void;
  setTabPlayback?: (running: boolean) => Promise<void>;
  onTabFrame?: (gameHours: number, extras: EnvSyncExtras, dt: number) => void;
  onTabMinute?: (previousSickness: number) => void;
  shouldStop?: () => boolean;
  dayRange?: CineDayRange;
  clockRemainder?: number;
  onClockRemainder?: (hours: number) => void;
  beforeManualFrame?: () => void;
  getExtras: (gameHours: number) => EnvSyncExtras;
  /** Wall sim speed multiplier during capture (usually 1). */
  simSpeed?: number;
  /** Hide HUD / debug that could paint into the canvas. */
  beginCleanOutput: () => void;
  endCleanOutput: () => void;
  onProgress?: (p: CineProgress) => void;
  isCancelled?: CineCancelCheck;
  publishSimEvent?: (event: SimStepEvent) => void;
  savePart?: (blob: Blob, filename: string, part: number) => Promise<void>;
  onPartSaved?: (filename: string, part: number) => void;
}

export interface CineDayRange {
  startHours: number;
  endHours: number;
  frames: number;
}

const CLOCK_EPSILON = 1e-7;

// Bound each in-memory muxer, with smaller parts at higher bitrates.
export const CINE_PART_FRAMES: Record<CineRecordOptions['resolution'], number> = {
  '1080p': 18_000,
  '2k': 10_000,
  '4k': 6_000,
};

export function planCineDayRange(opts: CineRecordOptions, initialHours: number): CineDayRange {
  const from = opts.fromDay ?? 1;
  const to = opts.toDay ?? 2;
  const speed = opts.simSpeed ?? 240;
  if (!Number.isSafeInteger(to * 1440) || !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 1 || to < from) {
    throw new Error('Enter whole days with 1 ≤ From day ≤ To day.');
  }
  if (!Number.isFinite(speed) || speed < 1 || speed > 3600) {
    throw new Error('Record speed must be between 1× and 3600×.');
  }
  const startHours = Math.max((from - 1) * 24, initialHours);
  const endHours = to * 24;
  if (startHours >= endHours) throw new Error('This day range ends before the run starts.');
  const frames = Math.ceil((endHours - startHours) * REAL_SECONDS_PER_GAME_HOUR * opts.fps / speed);
  if (!Number.isSafeInteger(frames)) throw new Error('The day range is too large to count its frames.');
  return { startHours, endHours, frames };
}

function checkCancelled(hooks: OfflineCaptureHooks): void {
  if (hooks.isCancelled?.()) throw new DOMException('Cinematic capture cancelled', 'AbortError');
}

function yieldCapture(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function paintSharedTab(hooks: OfflineCaptureHooks): Promise<void> {
  hooks.setTabVisible?.(true);
  hooks.view.render();
  // Give the compositor time to paint the scene with the recorder hidden.
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  checkCancelled(hooks);
}

function advanceMinute(hooks: OfflineCaptureHooks, publish: boolean): boolean {
  const previousSickness = hooks.sim.man.sickRemainingHours;
  const result = stepSimMinute(hooks.sim);
  const story = hooks.storyDirector?.afterSimMinute(hooks.sim);
  if (publish) {
    for (const event of result.events) hooks.publishSimEvent?.(event);
    for (const event of story?.events ?? []) hooks.publishSimEvent?.(event);
    hooks.onTabMinute?.(previousSickness);
  }
  hooks.sim.brain.takePendingFloats();
  return result.tilesDirty || !!story?.tilesDirty;
}

async function seekStart(hooks: OfflineCaptureHooks, range: CineDayRange): Promise<void> {
  const { sim, view } = hooks;
  let dirty = false;
  let steps = 0;
  try {
    while (sim.man.alive && sim.gameHours < range.startHours - CLOCK_EPSILON) {
      if (steps++ % 60 === 0) {
        hooks.onProgress?.({ frame: 0, totalFrames: range.frames, ratio: 0, gameHours: sim.gameHours, seeking: true });
        await yieldCapture();
        checkCancelled(hooks);
      }
      dirty = advanceMinute(hooks, false) || dirty;
    }
    if (!sim.man.alive) throw new Error('The man died before the requested day range began.');
  } finally {
    if (dirty) {
      const camera = view.captureCameraState();
      view.setWorld(sim.world);
      view.restoreCameraState(camera);
    }
  }
}

export interface OfflineCaptureResult {
  kind: 'video' | 'still';
  filename: string;
  frames: number;
  parts: number;
  codec?: string;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function writeCinePart(directory: FileSystemDirectoryHandle, blob: Blob, filename: string): Promise<void> {
  try {
    await directory.getFileHandle(filename);
    throw new Error(`A file named ${filename} already exists in the export folder.`);
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotFoundError')) throw err;
  }
  const file = await directory.getFileHandle(filename, { create: true });
  const writer = await file.createWritable();
  try {
    await writer.write(blob);
    await writer.close();
  } catch (err) {
    await writer.abort().catch(() => {});
    throw err;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildFileStem(opts: CineRecordOptions, source: CineSource): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}_${String(d.getMilliseconds()).padStart(3, '0')}`;
  const range = opts.mode !== 'still' && opts.captureKind === 'dayRange'
    ? `_day${opts.fromDay ?? 1}-${opts.toDay ?? 2}` : '';
  const kind = opts.mode === 'still' ? 'still' : opts.includeHudAndAudio ? 'full-game' : `${opts.fps}fps_cine`;
  return `pseudo-god_${source}_seed${opts.seed}${range}_${opts.resolution}_${kind}_${stamp}`;
}

/**
 * Offline cinematic / still capture at a fixed timestep and resolution.
 * Does not depend on wall-clock smoothness.
 */
export async function runOfflineCapture(
  opts: CineRecordOptions,
  hooks: OfflineCaptureHooks,
): Promise<OfflineCaptureResult> {
  const res = CINE_RESOLUTIONS[opts.resolution];
  const simSpeed = hooks.simSpeed ?? 1;
  const view = hooks.view;

  const camState = view.captureCameraState();
  try {
    hooks.beginCleanOutput();
    if (opts.mode === 'still') {
      if (!hooks.tab) view.beginCaptureSize(res.width, res.height);
      return await captureStill(opts, hooks);
    }
    if (hooks.dayRange) await seekStart(hooks, hooks.dayRange);
    checkCancelled(hooks);
    if (!hooks.tab) view.beginCaptureSize(res.width, res.height);
    return await captureCinematic(opts, hooks, res, simSpeed);
  } finally {
    if (hooks.tab) {
      hooks.tab.close();
      hooks.setTabVisible?.(false);
      await hooks.setTabPlayback?.(false);
    } else {
      view.endCaptureSize();
    }
    view.restoreCameraState(camState);
    hooks.endCleanOutput();
  }
}

async function captureStill(
  opts: CineRecordOptions,
  hooks: OfflineCaptureHooks,
): Promise<OfflineCaptureResult> {
  const { view, sim } = hooks;
  checkCancelled(hooks);
  if (hooks.tab) await paintSharedTab(hooks);
  const frame = hooks.tab ? await hooks.tab.still() : await view.captureFrameCanvas();
  const blob = await new Promise<Blob>((resolve, reject) => {
    frame.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))),
      'image/png',
    );
  });
  checkCancelled(hooks);
  const filename = `${buildFileStem(opts, hooks.source)}.png`;
  downloadBlob(blob, filename);
  hooks.onProgress?.({ frame: 1, totalFrames: 1, ratio: 1, gameHours: hooks.source === 'manual' ? view.getEmptyPlayGameHours() : sim.gameHours });
  return { kind: 'still', filename, frames: 1, parts: 1 };
}

async function captureCinematic(
  opts: CineRecordOptions,
  hooks: OfflineCaptureHooks,
  res: { width: number; height: number; label: string },
  simSpeed: number,
): Promise<OfflineCaptureResult> {
  const { view, sim, dayRange, dialogue, tab } = hooks;
  const manual = hooks.source === 'manual';
  const fps = opts.fps;
  const baseFrames = dayRange?.frames ?? Math.max(1, Math.round(opts.durationSec * fps));
  const partLimit = CINE_PART_FRAMES[opts.resolution];
  const stem = buildFileStem(opts, hooks.source);
  const dt = 1 / fps;
  const frameHours = realMsToGameHours(dt * 1000 * simSpeed);
  const beforeEnd = () => !dayRange || (sim.man.alive && sim.gameHours < dayRange.endHours - CLOCK_EPSILON);

  const recorder = tab ? null : new WebCodecsVideoRecorder(res.width, res.height, fps);
  let hourAcc = hooks.clockRemainder ?? 0;
  let tilesDirty = false;
  let encoded = 0;
  let beatFrames = 0;
  let advanceClock = false;
  let partFrames = 0;
  let parts = 0;
  let filename = '';
  let codec: string | undefined;
  const renderTabFrame = (gameHours: number, extras: EnvSyncExtras, dt: number) => {
    hooks.onTabFrame?.(gameHours, extras, dt);
    view.render();
  };
  const startPart = async (): Promise<void> => {
    if (tab) {
      await paintSharedTab(hooks);
      tab.start();
      await hooks.setTabPlayback?.(true);
    } else {
      await recorder!.start();
    }
  };

  const savePart = async (numbered: boolean): Promise<void> => {
    checkCancelled(hooks);
    const finishing = tab ? tab.finish() : recorder!.finish(hooks.isCancelled);
    if (tab) {
      await hooks.setTabPlayback?.(false);
    }
    const file = await finishing;
    if (tab) hooks.setTabVisible?.(false);
    checkCancelled(hooks);
    const part = parts + 1;
    const suffix = numbered ? `_part-${String(part).padStart(4, '0')}` : '';
    const name = `${stem}${suffix}.${file.extension}`;
    if (numbered && hooks.savePart) await hooks.savePart(file.blob, name, part);
    else downloadBlob(file.blob, name);
    if (parts === 0) filename = name;
    codec = file.codec;
    parts = part;
    partFrames = 0;
    hooks.onPartSaved?.(name, part);
  };

  try {
    if (tab) {
      const initialHours = manual ? view.getEmptyPlayGameHours() : sim.gameHours;
      const extras = hooks.getExtras(initialHours);
      view.sync(sim.man, 0, false, undefined, extras, 0);
      renderTabFrame(initialHours, extras, 0);
    }
    await startPart();
    while (true) {
      checkCancelled(hooks);
      if (encoded > 0 && hooks.shouldStop?.()) break;
      if (advanceClock) hourAcc += frameHours;
      let steps = 0;
      while (!manual && hourAcc + CLOCK_EPSILON >= GAME_MINUTE_HOURS && sim.man.alive &&
          beforeEnd() && !dialogue?.pendingFrames && !hooks.tabDialogueActive?.()) {
        hourAcc = Math.max(0, hourAcc - GAME_MINUTE_HOURS);
        tilesDirty = advanceMinute(hooks, true) || tilesDirty;
        if (++steps % 120 === 0) {
          await yieldCapture();
          checkCancelled(hooks);
        }
      }
      if ((!beforeEnd() && encoded > 0) || (!dayRange && encoded >= baseFrames)) break;

      // Start a new encoder only when there is another frame to write. Clock,
      // dialogue, camera and world state belong to the uninterrupted capture.
      if (partFrames === partLimit) {
        await savePart(true);
        checkCancelled(hooks);
        await startPart();
      }
      const inBeat = hooks.tabDialogueActive?.() ?? dialogue?.step() ?? false;
      if (inBeat) beatFrames++;
      const totalFrames = dayRange ? baseFrames + beatFrames + (dialogue?.pendingFrames ?? 0) : baseFrames;

      if (manual) hooks.beforeManualFrame?.();
      // Manual sync reads the renderer-owned man and clock.
      const gameHours = manual ? view.getEmptyPlayGameHours()
        : sim.gameHours + (inBeat || !sim.man.alive ? 0 : hourAcc);
      const extras = hooks.getExtras(gameHours);
      view.sync(sim.man, dt, tilesDirty, undefined, extras, inBeat || manual ? 1 : simSpeed);
      tilesDirty = false;
      advanceClock = !manual && !inBeat && sim.man.alive;

      if (tab) {
        renderTabFrame(manual ? view.getEmptyPlayGameHours() : gameHours, extras, dt);
        await tab.pace(partFrames + 1);
        checkCancelled(hooks);
      } else {
        const frameCanvas = await view.captureFrameCanvas();
        checkCancelled(hooks);
        await recorder!.encodeCanvas(frameCanvas, hooks.isCancelled);
      }
      encoded++;
      partFrames++;
      if (encoded % 4 === 1 || encoded === totalFrames) {
        const clock = manual ? view.getEmptyPlayGameHours() : gameHours;
        const planned = Math.max(encoded, totalFrames);
        hooks.onProgress?.({ frame: encoded, totalFrames: planned, ratio: encoded / planned, gameHours: clock });
        await yieldCapture();
      }
    }

    await savePart(parts > 0 || baseFrames > partLimit);
    return {
      kind: 'video',
      filename,
      frames: encoded,
      parts,
      codec,
    };
  } finally {
    recorder?.close();
    if (!manual) hooks.onClockRemainder?.(beforeEnd() && sim.man.alive ? hourAcc : 0);
    if (tilesDirty) view.sync(sim.man, 0, true, undefined, hooks.getExtras(sim.gameHours), 0);
  }
}

export { downloadBlob };
