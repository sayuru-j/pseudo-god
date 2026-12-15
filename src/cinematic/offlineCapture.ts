import { GAME_MINUTE_HOURS, realMsToGameHours } from '../iso';
import { stepSimMinute, type SimCore, type SimStepEvent } from '../simCore';
import type { Renderer3D } from '../render3d/Renderer3D';
import {
  CINE_RESOLUTIONS,
  type CineProgress,
  type CineRecordOptions,
  type CineCancelCheck,
} from './types';
import { WebCodecsVideoRecorder } from './webCodecsEncoder';

export interface OfflineCaptureHooks {
  view: Renderer3D;
  sim: SimCore;
  /** Wall sim speed multiplier during capture (usually 1). */
  simSpeed?: number;
  /** Hide HUD / debug that could paint into the canvas. */
  beginCleanOutput: () => void;
  endCleanOutput: () => void;
  onProgress?: (p: CineProgress) => void;
  isCancelled?: CineCancelCheck;
  /** Drain floats / note events so sim stays clean (optional). */
  afterSimStep?: (events: SimStepEvent[]) => void;
}

export interface OfflineCaptureResult {
  kind: 'video' | 'still';
  blob: Blob;
  filename: string;
  frames: number;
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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function buildFilename(
  seed: number,
  kind: 'cine' | 'still',
  ext: string,
  res: string,
  fps?: number,
): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
  if (kind === 'still') return `pseudo-god_seed${seed}_${res}_still_${stamp}.${ext}`;
  return `pseudo-god_seed${seed}_${res}_${fps}fps_cine_${stamp}.${ext}`;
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
  hooks.beginCleanOutput();
  view.beginCaptureSize(res.width, res.height);

  try {
    if (opts.mode === 'still') {
      return await captureStill(opts, hooks, res.width, res.height, camState);
    }
    return await captureCinematic(opts, hooks, res, simSpeed, camState);
  } finally {
    view.endCaptureSize();
    view.restoreCameraState(camState);
    hooks.endCleanOutput();
  }
}

async function captureStill(
  opts: CineRecordOptions,
  hooks: OfflineCaptureHooks,
  _w: number,
  _h: number,
  _camState: ReturnType<Renderer3D['captureCameraState']>,
): Promise<OfflineCaptureResult> {
  const { view, sim } = hooks;
  // Keep the current camera; one clean frame.
  view.setFollow(view.isFollowing());
  const man = sim.man;
  view.sync(man, 1 / 60, false, { x: 0, y: 0 }, undefined, 0);
  const frame = await view.captureFrameCanvas();
  const blob = await new Promise<Blob>((resolve, reject) => {
    frame.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))),
      'image/png',
    );
  });
  const filename = buildFilename(opts.seed, 'still', 'png', opts.resolution);
  downloadBlob(blob, filename);
  hooks.onProgress?.({ frame: 1, totalFrames: 1, ratio: 1 });
  return { kind: 'still', blob, filename, frames: 1 };
}

async function captureCinematic(
  opts: CineRecordOptions,
  hooks: OfflineCaptureHooks,
  res: { width: number; height: number; label: string },
  simSpeed: number,
  _camState: ReturnType<Renderer3D['captureCameraState']>,
): Promise<OfflineCaptureResult> {
  const { view, sim } = hooks;
  const fps = opts.fps;
  const totalFrames = Math.max(1, Math.round(opts.durationSec * fps));
  const dt = 1 / fps;
  // Use the live camera as-is (follow + current angles); no director cuts.
  view.setOrbit(false);

  const recorder = new WebCodecsVideoRecorder(res.width, res.height, fps);
  await recorder.start();

  let hourAcc = 0;
  let prevPos: { x: number; y: number } | null = {
    x: sim.man.renderPos().x,
    y: sim.man.renderPos().y,
  };
  let encoded = 0;

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (hooks.isCancelled?.()) {
        recorder.close();
        throw new DOMException('Cinematic capture cancelled', 'AbortError');
      }

      // Fixed-timestep sim (same clock math as the live loop).
      hourAcc += realMsToGameHours(dt * 1000 * simSpeed);
      let steps = 0;
      let tilesDirty = false;
      while (hourAcc >= GAME_MINUTE_HOURS && steps < 120 && sim.man.alive) {
        hourAcc -= GAME_MINUTE_HOURS;
        steps += 1;
        const result = stepSimMinute(sim);
        if (result.tilesDirty) tilesDirty = true;
        for (const ev of result.events) {
          if (ev.kind === 'lightning' && ev.x !== undefined && ev.y !== undefined) {
            view.strikeLightning(ev.x + 0.5, ev.y + 0.5);
          }
        }
        hooks.afterSimStep?.(result.events);
      }

      const cur = sim.man.renderPos();
      const vel =
        prevPos && dt > 1e-6
          ? { x: (cur.x - prevPos.x) / dt, y: (cur.y - prevPos.y) / dt }
          : { x: 0, y: 0 };
      prevPos = { x: cur.x, y: cur.y };

      const simStorm = sim.weather.isStorming(sim.gameHours);
      view.sync(
        sim.man,
        dt,
        tilesDirty,
        vel,
        {
          // Same interpolated clock as the live loop (tick + hourAcc).
          gameHours: sim.gameHours + hourAcc,
          raining: simStorm,
          storming: simStorm,
          snowing: false,
        },
        simSpeed,
      );
      // 2D scratch copy (opaque RGB). Encoding the live WebGPU canvas /
      // createImageBitmap(webgpu) yields blank→green frames.
      const frameCanvas = await view.captureFrameCanvas();
      await recorder.encodeCanvas(frameCanvas);
      encoded += 1;

      if (i % 4 === 0 || i === totalFrames - 1) {
        hooks.onProgress?.({
          frame: i + 1,
          totalFrames,
          ratio: (i + 1) / totalFrames,
        });
        // Yield so Cancel clicks and progress paints.
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }

    const encodedFile = await recorder.finish();
    const filename = buildFilename(
      opts.seed,
      'cine',
      encodedFile.extension,
      opts.resolution,
      fps,
    );
    downloadBlob(encodedFile.blob, filename);
    return {
      kind: 'video',
      blob: encodedFile.blob,
      filename,
      frames: encoded,
      codec: encodedFile.codec,
    };
  } catch (err) {
    recorder.close();
    throw err;
  }
}

export { downloadBlob };
