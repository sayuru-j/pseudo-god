import { ArrayBufferTarget, Muxer as Mp4Muxer } from 'mp4-muxer';
import { ArrayBufferTarget as WebmTarget, Muxer as WebmMuxer } from 'webm-muxer';
import type { CineCancelCheck } from './types';

export type EncodedVideo = {
  blob: Blob;
  mime: string;
  extension: 'mp4' | 'webm';
  codec: string;
};

type MuxHandle =
  | {
      kind: 'mp4';
      muxer: Mp4Muxer<ArrayBufferTarget>;
      target: ArrayBufferTarget;
    }
  | {
      kind: 'webm';
      muxer: WebmMuxer<WebmTarget>;
      target: WebmTarget;
    };

/**
 * WebCodecs VideoEncoder + mp4/webm muxer.
 * Prefers H.264/AVC → MP4; falls back to VP9 → WebM.
 */
export class WebCodecsVideoRecorder {
  private encoder: VideoEncoder | null = null;
  private mux: MuxHandle | null = null;
  private frameIndex = 0;
  private readonly fps: number;
  private readonly width: number;
  private readonly height: number;
  private codecLabel = '';
  private extension: 'mp4' | 'webm' = 'mp4';
  private mime = 'video/mp4';
  private lastError: Error | null = null;
  private config: VideoEncoderConfig | null = null;

  constructor(width: number, height: number, fps: number) {
    this.width = width;
    this.height = height;
    this.fps = fps;
  }

  async start(): Promise<void> {
    if (typeof VideoEncoder === 'undefined') {
      throw new Error('WebCodecs VideoEncoder is not supported in this browser');
    }

    this.frameIndex = 0;
    const bitrate = bitrateFor(this.width, this.height, this.fps);
    const avc = this.config
      ? (this.extension === 'mp4' ? this.config : null)
      : await tryConfigureAvc(this.width, this.height, this.fps, bitrate);
    if (avc) {
      this.config = avc;
      this.codecLabel = avc.codec;
      this.extension = 'mp4';
      this.mime = 'video/mp4';
      const target = new ArrayBufferTarget();
      const muxer = new Mp4Muxer({
        target,
        video: {
          codec: 'avc',
          width: this.width,
          height: this.height,
          frameRate: this.fps,
        },
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      });
      this.mux = { kind: 'mp4', muxer, target };
      this.encoder = new VideoEncoder({
        output: (chunk, meta) => {
          try {
            muxer.addVideoChunk(chunk, meta);
          } catch (e) {
            this.lastError = toError(e, 'mp4 muxer failed');
          }
        },
        error: (e) => {
          this.lastError = toError(e, 'VideoEncoder error');
          console.error('[cinematic] encoder', e);
        },
      });
      this.encoder.configure(avc);
      return;
    }

    const vp9 = this.config ?? await tryConfigureVp9(this.width, this.height, this.fps, bitrate);
    if (!vp9) {
      throw new Error('No WebCodecs video codec available (tried H.264 and VP9)');
    }
    this.config = vp9;
    this.codecLabel = vp9.codec;
    this.extension = 'webm';
    this.mime = 'video/webm';
    const target = new WebmTarget();
    const muxer = new WebmMuxer({
      target,
      video: {
        codec: 'V_VP9',
        width: this.width,
        height: this.height,
        frameRate: this.fps,
      },
      firstTimestampBehavior: 'offset',
    });
    this.mux = { kind: 'webm', muxer, target };
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer.addVideoChunk(chunk, meta);
        } catch (e) {
          this.lastError = toError(e, 'webm muxer failed');
        }
      },
      error: (e) => {
        this.lastError = toError(e, 'VideoEncoder error');
        console.error('[cinematic] encoder', e);
      },
    });
    this.encoder.configure(vp9);
  }

  /**
   * Encode pixels from a 2D canvas snapshot (not the live WebGPU canvas).
   */
  async encodeCanvas(canvas: HTMLCanvasElement, isCancelled?: CineCancelCheck): Promise<void> {
    if (!this.encoder) throw new Error('encoder not started');
    this.throwIfFailed();
    if (canvas.width !== this.width || canvas.height !== this.height) {
      throw new Error(
        `Frame size ${canvas.width}x${canvas.height} != encoder ${this.width}x${this.height}`,
      );
    }

    // Backpressure before creating the next VideoFrame.
    while (this.encoder.encodeQueueSize > 2) {
      await waitEncoderDequeue(this.encoder, isCancelled);
      if (isCancelled?.()) throw new DOMException('Cinematic capture cancelled', 'AbortError');
      this.throwIfFailed();
    }

    const timestamp = Math.round((this.frameIndex * 1_000_000) / this.fps);
    const duration = Math.round(1_000_000 / this.fps);
    // Snapshot to ImageBitmap so closing/reusing the canvas cannot race the encoder.
    const bitmap = await createImageBitmap(canvas);
    const frame = new VideoFrame(bitmap, { timestamp, duration });
    bitmap.close();
    const keyFrame =
      this.frameIndex === 0 ||
      this.frameIndex % Math.max(1, Math.round(this.fps)) === 0;
    try {
      this.encoder.encode(frame, { keyFrame });
    } catch (e) {
      frame.close();
      throw toError(e, 'encode() failed');
    }
    frame.close();
    this.frameIndex += 1;
    this.throwIfFailed();
  }

  async finish(isCancelled?: CineCancelCheck): Promise<EncodedVideo> {
    if (!this.encoder || !this.mux) throw new Error('encoder not started');
    this.throwIfFailed();
    const encoder = this.encoder;
    const cancelPoll = isCancelled && setInterval(() => {
      if (isCancelled()) this.close();
    }, 40);
    try {
      await encoder.flush();
    } finally {
      if (cancelPoll !== undefined) clearInterval(cancelPoll);
    }
    this.throwIfFailed();
    if (isCancelled?.()) throw new DOMException('Cinematic capture cancelled', 'AbortError');
    encoder.close();
    this.encoder = null;
    const mux = this.mux;
    this.mux = null;
    mux.muxer.finalize();
    const buffer = mux.target.buffer;
    if (!buffer) throw new Error('muxer produced no buffer');
    const blob = new Blob([buffer], { type: this.mime });
    return {
      blob,
      mime: this.mime,
      extension: this.extension,
      codec: this.codecLabel,
    };
  }

  close(): void {
    try {
      this.encoder?.close();
    } catch {
      /* ignore */
    }
    this.encoder = null;
    this.mux = null;
  }

  private throwIfFailed(): void {
    if (this.lastError) {
      const err = this.lastError;
      this.lastError = null;
      throw err;
    }
  }
}

function toError(e: unknown, fallback: string): Error {
  if (e instanceof Error && e.message) return e;
  if (e instanceof Error) return new Error(`${fallback}: ${e.name || 'Error'}`);
  if (typeof e === 'string' && e) return new Error(e);
  if (e && typeof e === 'object' && 'message' in e) {
    const m = String((e as { message: unknown }).message ?? '');
    if (m) return new Error(m);
  }
  try {
    const s = JSON.stringify(e);
    if (s && s !== '{}' && s !== 'null') return new Error(`${fallback}: ${s}`);
  } catch {
    /* ignore */
  }
  return new Error(fallback);
}

function waitEncoderDequeue(encoder: VideoEncoder, isCancelled?: CineCancelCheck): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      encoder.removeEventListener('dequeue', done);
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    const timer = isCancelled && setTimeout(done, 40);
    encoder.addEventListener('dequeue', done);
  });
}

function bitrateFor(w: number, h: number, fps: number): number {
  const pixels = w * h;
  const base = pixels >= 3800 * 2100 ? 45e6 : pixels >= 2500 * 1400 ? 28e6 : 16e6;
  return Math.round(base * (fps / 60));
}

async function tryConfigureAvc(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> {
  // High profile Level 5.1 covers 4K60; fall back through common AVC strings.
  const codecs = ['avc1.640033', 'avc1.640028', 'avc1.4d4028', 'avc1.42001f'];
  for (const codec of codecs) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: 'avc' },
      latencyMode: 'quality',
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) {
        // Prefer the browser-normalized config; keep our avc format for mp4-muxer.
        const cfg = support.config ?? config;
        return {
          ...cfg,
          avc: { format: 'avc' },
          latencyMode: 'quality',
        };
      }
    } catch {
      /* try next */
    }
  }
  // Retry without latencyMode (some builds reject it in isConfigSupported).
  for (const codec of codecs) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      avc: { format: 'avc' },
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) {
        const cfg = support.config ?? config;
        return { ...cfg, avc: { format: 'avc' } };
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

async function tryConfigureVp9(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> {
  for (const withLatency of [true, false]) {
    const config: VideoEncoderConfig = {
      codec: 'vp09.00.10.08',
      width,
      height,
      bitrate,
      framerate: fps,
      ...(withLatency ? { latencyMode: 'quality' as const } : {}),
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) return support.config ?? config;
    } catch {
      /* unsupported */
    }
  }
  return null;
}
