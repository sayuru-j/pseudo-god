import type { CineRecordOptions } from './types';
import type { EncodedVideo } from './webCodecsEncoder';
import { CINE_RESOLUTIONS } from './types';

type CaptureDevices = MediaDevices & {
  setCaptureHandleConfig?: (config: { handle: string; permittedOrigins: string[] }) => void;
};
type CaptureTrack = MediaStreamTrack & { getCaptureHandle?: () => { handle: string } | null };

/** Capture the browser compositor, including DOM overlays and the tab's sound. */
export class TabCapture {
  private readonly stream: MediaStream;
  private readonly fps: number;
  private readonly bitrate: number;
  private readonly captureHandle: string;
  private recorder: MediaRecorder | null = null;
  private finished: Promise<EncodedVideo> | null = null;
  private startTime = 0;
  private mime = '';

  private constructor(stream: MediaStream, fps: number, bitrate: number, captureHandle: string) {
    this.stream = stream;
    this.fps = fps;
    this.bitrate = bitrate;
    this.captureHandle = captureHandle;
  }

  static async request(opts: CineRecordOptions): Promise<TabCapture> {
    const devices = navigator.mediaDevices as CaptureDevices | undefined;
    if (!devices?.getDisplayMedia || !devices.setCaptureHandleConfig) {
      throw new Error('Full game capture requires a browser that supports sharing this tab, such as Chrome or Edge.');
    }
    const res = CINE_RESOLUTIONS[opts.resolution];
    const handle = crypto.randomUUID();
    devices.setCaptureHandleConfig({ handle, permittedOrigins: [location.origin] });
    try {
      const options = {
        video: { displaySurface: 'browser', frameRate: { ideal: opts.fps, max: opts.fps },
          width: { ideal: res.width, max: res.width }, height: { ideal: res.height, max: res.height } },
        audio: opts.mode === 'cinematic',
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'exclude',
      } as DisplayMediaStreamOptions;
      const stream = await devices.getDisplayMedia(options);
      try {
        const track = stream.getVideoTracks()[0] as CaptureTrack | undefined;
        if (track?.getCaptureHandle?.()?.handle !== handle) {
          throw new Error('Choose This Tab to capture the game.');
        }
        if (opts.mode === 'cinematic' && !stream.getAudioTracks().length) {
          throw new Error('Turn on Share tab audio in the share dialog.');
        }
        const bitrate = { '1080p': 16e6, '2k': 28e6, '4k': 45e6 }[opts.resolution];
        return new TabCapture(stream, opts.fps, Math.round(bitrate * opts.fps / 60), handle);
      } catch (err) {
        for (const track of stream.getTracks()) track.stop();
        throw err;
      }
    } catch (err) {
      devices.setCaptureHandleConfig({ handle: '', permittedOrigins: [] });
      throw err;
    }
  }

  checkActive(): void {
    if (this.stream.getTracks().some((track) => track.readyState === 'ended')) {
      throw new Error('Tab sharing ended.');
    }
    const track = this.stream.getVideoTracks()[0] as CaptureTrack;
    if (track.getCaptureHandle?.()?.handle !== this.captureHandle) {
      throw new Error('The shared tab changed. Choose This Tab to capture the game.');
    }
  }

  start(): void {
    this.checkActive();
    // Use the browser's WebM/Opus recorder for tab capture. The scene-only
    // encoder still handles frame-exact MP4 exports.
    const types = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus'];
    this.mime ||= types.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    if (!this.mime) throw new Error('This browser cannot record tab video with audio.');
    const recorder = new MediaRecorder(this.stream, {
      mimeType: this.mime,
      videoBitsPerSecond: this.bitrate,
      audioBitsPerSecond: 192_000,
    });
    const chunks: Blob[] = [];
    this.recorder = recorder;
    this.finished = new Promise((resolve, reject) => {
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => reject(new Error('Tab recording failed.'));
      recorder.onstop = () => {
        if (!chunks.length) {
          reject(new Error('The browser returned an empty tab recording.'));
          return;
        }
        const mime = recorder.mimeType || this.mime;
        resolve({ blob: new Blob(chunks, { type: mime }), mime,
          extension: mime.startsWith('video/mp4') ? 'mp4' : 'webm', codec: mime });
      };
    });
    // A track can end while we're between frames, before finish awaits this.
    void this.finished.catch(() => {});
    recorder.start(1000);
    this.startTime = performance.now();
  }

  async pace(frames: number): Promise<void> {
    const delay = this.startTime + frames * 1000 / this.fps - performance.now();
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, delay)));
    this.checkActive();
  }

  async finish(): Promise<EncodedVideo> {
    const result = this.finished;
    if (!result) throw new Error('Tab recording has not started.');
    if (this.recorder?.state !== 'inactive') this.recorder?.stop();
    this.recorder = null;
    this.finished = null;
    return result;
  }

  async still(): Promise<HTMLCanvasElement> {
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = this.stream;
    try {
      await video.play();
      this.checkActive();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height) throw new Error('No tab image was received.');
      ctx.drawImage(video, 0, 0);
      return canvas;
    } finally {
      video.pause();
      video.srcObject = null;
    }
  }

  close(): void {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = null;
    this.finished = null;
    for (const track of this.stream.getTracks()) track.stop();
    (navigator.mediaDevices as CaptureDevices).setCaptureHandleConfig?.({ handle: '', permittedOrigins: [] });
  }
}
