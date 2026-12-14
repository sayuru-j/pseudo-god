import type { Application } from 'pixi.js';
import { gameAudio } from './audio';

export const CAPTURE_W = 1920;
export const CAPTURE_H = 1080;
export const CAPTURE_FPS = 60;
export const CAPTURE_BITRATE = 12_000_000;
export const BUFFER_SEC = 20;
export const CLIP_PAST_SEC = 12;
export const CLIP_FUTURE_SEC = 8;
export const CHUNK_MS = 500;

export interface CaptureMeta {
  seed: number;
  episode: number;
  dayStart: number;
}

export interface CaptureMarker {
  /** Seconds since recording start (real time). */
  t: number;
  name: string;
  clock: string;
}

interface RingChunk {
  t: number;
  blob: Blob;
}

interface PendingClip {
  name: string;
  clock: string;
  eventAt: number;
  past: RingChunk[];
  future: RingChunk[];
  doneAt: number;
}

function pickMime(): string {
  const choices = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const m of choices) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return 'video/webm';
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function slugEvent(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'EVENT';
}

export interface VideoCaptureOptions {
  /** Live canvas to capture (Pixi or three.js). */
  getCanvas: () => HTMLCanvasElement;
  host: HTMLElement;
  parent: HTMLElement;
  getMeta: () => CaptureMeta;
  getClock: () => string;
  onLog: (msg: string) => void;
  /**
   * Optional Pixi 1080p lock. When omitted (three.js), capture uses the live
   * canvas size — WebGPU streams whatever is on screen.
   */
  pixi?: Application;
}

/**
 * Full-session recorder + rolling highlight buffer.
 * Pixi path locks to 1080p; three.js path captures the live WebGPU canvas.
 */
export class VideoCapture {
  private readonly getCanvas: () => HTMLCanvasElement;
  private readonly pixi: Application | null;
  private readonly host: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly getMeta: () => CaptureMeta;
  private readonly onLog: (msg: string) => void;

  private mainRec: MediaRecorder | null = null;
  private bufRec: MediaRecorder | null = null;
  private mainChunks: Blob[] = [];
  private bufferRing: RingChunk[] = [];
  private bufferInit: Blob | null = null;
  private mixedStream: MediaStream | null = null;
  private markers: CaptureMarker[] = [];
  private pendingClips: PendingClip[] = [];
  private recording = false;
  private clipsOn = false;
  private startedAt = 0;
  private meta: CaptureMeta | null = null;
  private dayEnd = 1;
  private prevResizeTo: HTMLElement | Window | null = null;
  private fpsWarnAt = 0;
  private badgeTimer = 0;

  constructor(opts: VideoCaptureOptions) {
    this.getCanvas = opts.getCanvas;
    this.pixi = opts.pixi ?? null;
    this.host = opts.host;
    this.getMeta = opts.getMeta;
    this.onLog = opts.onLog;
    void opts.getClock;

    this.badge = document.createElement('div');
    this.badge.id = 'vid-rec-badge';
    this.badge.hidden = true;
    this.badge.textContent = '● REC 00:00';
    opts.parent.appendChild(this.badge);
  }

  get isRecording(): boolean {
    return this.recording;
  }

  get clipsEnabled(): boolean {
    return this.clipsOn;
  }

  setClipsEnabled(on: boolean): void {
    this.clipsOn = on;
    this.onLog(on ? 'Highlight clips ON (F10)' : 'Highlight clips OFF (F10)');
  }

  /** F9 toggle. Returns true if state changed. */
  async toggle(): Promise<boolean> {
    if (this.recording) {
      await this.stop();
      return true;
    }
    await this.start();
    return true;
  }

  async start(): Promise<void> {
    if (this.recording) return;
    await gameAudio.unlock();

    this.meta = this.getMeta();
    this.dayEnd = this.meta.dayStart;
    this.markers = [];
    this.mainChunks = [];
    this.bufferRing = [];
    this.bufferInit = null;
    this.pendingClips = [];
    this.startedAt = performance.now();

    this.lock1080();

    const canvas = this.getCanvas();
    if (!canvas || typeof canvas.captureStream !== 'function') {
      this.unlockResolution();
      this.onLog('Video capture failed: canvas stream unavailable');
      return;
    }
    let videoStream: MediaStream;
    try {
      videoStream = canvas.captureStream(CAPTURE_FPS);
    } catch (err) {
      this.unlockResolution();
      console.warn('[video] captureStream failed', err);
      this.onLog('Video capture failed: captureStream error');
      return;
    }
    if (!videoStream.getVideoTracks().length) {
      this.unlockResolution();
      this.onLog('Video capture failed: no video track');
      return;
    }
    const audioStream = gameAudio.stream;
    const tracks: MediaStreamTrack[] = [
      ...videoStream.getVideoTracks(),
      ...(audioStream?.getAudioTracks() ?? []),
    ];
    this.mixedStream = new MediaStream(tracks);

    const mime = pickMime();
    const opts: MediaRecorderOptions = {
      mimeType: mime,
      videoBitsPerSecond: CAPTURE_BITRATE,
      audioBitsPerSecond: 192_000,
    };

    try {
      this.mainRec = new MediaRecorder(this.mixedStream, opts);
      this.mainRec.ondataavailable = (e) => {
        if (e.data.size > 0) this.mainChunks.push(e.data);
      };
      this.mainRec.start(CHUNK_MS);

      this.bufRec = new MediaRecorder(this.mixedStream, opts);
      this.bufRec.ondataavailable = (e) => {
        if (e.data.size <= 0) return;
        const t = (performance.now() - this.startedAt) / 1000;
        if (!this.bufferInit) this.bufferInit = e.data;
        this.bufferRing.push({ t, blob: e.data });
        this.trimBuffer(t);
        this.feedPendingClips(t, e.data);
      };
      this.bufRec.start(CHUNK_MS);
    } catch (err) {
      this.unlockResolution();
      this.mixedStream.getTracks().forEach((t) => {
        if (t.kind === 'video') t.stop();
      });
      this.mixedStream = null;
      console.warn('[video] MediaRecorder failed', err);
      this.onLog('Video capture failed: MediaRecorder unsupported');
      return;
    }

    this.recording = true;
    this.badge.hidden = false;
    this.updateBadge(0);
    this.onLog('Video capture started (F9 to stop)');
    gameAudio.playClick();
  }

  async stop(): Promise<void> {
    if (!this.recording) return;
    this.recording = false;
    this.badge.hidden = true;

    const mainBlob = await this.stopRecorder(this.mainRec);
    await this.stopRecorder(this.bufRec);
    this.mainRec = null;
    this.bufRec = null;
    this.mixedStream?.getTracks().forEach((t) => {
      // Don't stop the audio context track permanently — only video.
      if (t.kind === 'video') t.stop();
    });
    this.mixedStream = null;

    this.unlockResolution();

    const meta = this.meta ?? this.getMeta();
    const dayA = meta.dayStart;
    const dayB = Math.max(dayA, this.dayEnd);
    const base = `pseudo-god_ep${String(meta.episode).padStart(2, '0')}_seed${meta.seed}_day${dayA}-day${dayB}`;

    if (mainBlob && mainBlob.size > 0) {
      downloadBlob(mainBlob, `${base}.webm`);
      const markersJson = JSON.stringify(
        {
          seed: meta.seed,
          episode: meta.episode,
          dayStart: dayA,
          dayEnd: dayB,
          durationSec: (performance.now() - this.startedAt) / 1000,
          markers: this.markers,
        },
        null,
        2,
      );
      downloadBlob(
        new Blob([markersJson], { type: 'application/json' }),
        `${base}.markers.json`,
      );
      this.onLog(`Saved ${base}.webm`);
    } else {
      this.onLog('Video capture stopped (no data)');
    }

    // Flush any pending clips that already have enough future.
    for (const clip of this.pendingClips) {
      this.finalizeClip(clip);
    }
    this.pendingClips = [];
    gameAudio.playClick();
  }

  /**
   * Record a named marker (real-time seconds). Optionally queue a highlight clip.
   */
  noteEvent(name: string, clockLabel: string, triggerClip = true): void {
    if (!this.recording) return;
    const t = (performance.now() - this.startedAt) / 1000;
    this.markers.push({ t, name, clock: clockLabel });
    const day = parseDay(clockLabel);
    if (day !== null) this.dayEnd = Math.max(this.dayEnd, day);

    if (!this.clipsOn || !triggerClip) return;
    this.queueClip(name, clockLabel, t);
  }

  /** Call each frame with ticker FPS while recording. */
  tick(dtSec: number, fps: number): void {
    if (!this.recording) return;
    this.badgeTimer += dtSec;
    if (this.badgeTimer >= 0.25) {
      this.badgeTimer = 0;
      const elapsed = (performance.now() - this.startedAt) / 1000;
      this.updateBadge(elapsed);
    }
    // Finalize clips whose future window closed.
    const now = (performance.now() - this.startedAt) / 1000;
    for (let i = this.pendingClips.length - 1; i >= 0; i--) {
      const c = this.pendingClips[i]!;
      if (now >= c.doneAt) {
        this.finalizeClip(c);
        this.pendingClips.splice(i, 1);
      }
    }
    if (fps > 0 && fps < 50) {
      const wall = performance.now();
      if (wall - this.fpsWarnAt > 2000) {
        this.fpsWarnAt = wall;
        this.onLog(`Recording FPS low: ${fps.toFixed(0)}`);
        console.warn(`[video] FPS dropped to ${fps.toFixed(1)}`);
      }
    }
  }

  destroy(): void {
    void this.stop();
    this.badge.remove();
  }

  private queueClip(name: string, clock: string, eventAt: number): void {
    const past = this.bufferRing.filter(
      (c) => c.t >= eventAt - CLIP_PAST_SEC && c.t <= eventAt,
    );
    this.pendingClips.push({
      name,
      clock,
      eventAt,
      past,
      future: [],
      doneAt: eventAt + CLIP_FUTURE_SEC,
    });
  }

  private feedPendingClips(t: number, blob: Blob): void {
    for (const clip of this.pendingClips) {
      if (t > clip.eventAt && t <= clip.doneAt) {
        clip.future.push({ t, blob });
      }
    }
  }

  private finalizeClip(clip: PendingClip): void {
    const parts: Blob[] = [];
    if (this.bufferInit) parts.push(this.bufferInit);
    const seen = new Set<Blob>();
    for (const c of [...clip.past, ...clip.future]) {
      if (c.blob === this.bufferInit) continue;
      if (seen.has(c.blob)) continue;
      seen.add(c.blob);
      parts.push(c.blob);
    }
    if (parts.length === 0) return;
    const blob = new Blob(parts, { type: 'video/webm' });
    const dayMm = clockToClipStamp(clip.clock);
    const slug = slugEvent(clip.name);
    const filename = `clip_${dayMm}_${slug}.webm`;
    downloadBlob(blob, filename);
    this.onLog(`Saved highlight ${filename}`);
  }

  private trimBuffer(now: number): void {
    const cut = now - BUFFER_SEC;
    while (this.bufferRing.length > 0 && this.bufferRing[0]!.t < cut) {
      this.bufferRing.shift();
    }
  }

  private stopRecorder(rec: MediaRecorder | null): Promise<Blob | null> {
    if (!rec || rec.state === 'inactive') {
      return Promise.resolve(
        rec === this.mainRec && this.mainChunks.length
          ? new Blob(this.mainChunks, { type: 'video/webm' })
          : null,
      );
    }
    const isMain = rec === this.mainRec;
    return new Promise((resolve) => {
      rec.onstop = () => {
        if (isMain) {
          resolve(
            this.mainChunks.length
              ? new Blob(this.mainChunks, { type: 'video/webm' })
              : null,
          );
        } else {
          resolve(null);
        }
      };
      try {
        // Flush a final chunk into ondataavailable before stop settles.
        rec.requestData();
        rec.stop();
      } catch {
        resolve(
          isMain && this.mainChunks.length
            ? new Blob(this.mainChunks, { type: 'video/webm' })
            : null,
        );
      }
    });
  }

  private lock1080(): void {
    const pixi = this.pixi;
    if (!pixi) return;
    this.prevResizeTo = pixi.resizeTo ?? null;
    pixi.resizeTo = null!;
    pixi.renderer.resize(CAPTURE_W, CAPTURE_H);
    const canvas = pixi.canvas;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.objectFit = 'contain';
  }

  private unlockResolution(): void {
    const pixi = this.pixi;
    if (!pixi) return;
    pixi.resizeTo = this.prevResizeTo ?? this.host;
    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    pixi.renderer.resize(w, h);
    pixi.resize();
    const canvas = pixi.canvas;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.objectFit = '';
  }

  private updateBadge(elapsedSec: number): void {
    const m = Math.floor(elapsedSec / 60);
    const s = Math.floor(elapsedSec % 60);
    this.badge.textContent = `● REC ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
}

function parseDay(clock: string): number | null {
  const m = /^Day\s+(\d+)/i.exec(clock);
  return m ? Number(m[1]) : null;
}

/** "Day 3 16:55" → "day3_1655" */
function clockToClipStamp(clock: string): string {
  const m = /^Day\s+(\d+)\s+(\d{2}):(\d{2})/i.exec(clock);
  if (!m) return 'day0_0000';
  return `day${m[1]}_${m[2]}${m[3]}`;
}
