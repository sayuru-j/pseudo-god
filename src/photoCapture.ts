/** Cinematic still capture: hide chrome, letterbox, overlay preview, download. */

export interface PhotoMeta {
  seed: number;
  day: number;
  clock: string;
}

export interface PhotoCaptureOptions {
  parent: HTMLElement;
  /** Live game canvas (Pixi or three.js). */
  getCanvas: () => HTMLCanvasElement | null;
  getMeta: () => PhotoMeta;
  /** Hide HUD / stats before the frame is grabbed. */
  beforeCapture?: () => void;
  afterCapture?: () => void;
  onLog?: (msg: string) => void;
}

const CINEMASCOPE = 2.39;
const BAR_RATIO = 0.09;
const FLASH_MS = 180;

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function waitFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function sampleNonBlack(ctx: CanvasRenderingContext2D, w: number, h: number): boolean {
  const pts = [
    [0.5, 0.5],
    [0.25, 0.35],
    [0.75, 0.4],
    [0.4, 0.7],
  ] as const;
  for (const [nx, ny] of pts) {
    const x = Math.min(w - 1, Math.max(0, Math.floor(w * nx)));
    const y = Math.min(h - 1, Math.max(0, Math.floor(h * ny)));
    const d = ctx.getImageData(x, y, 1, 1).data;
    if ((d[0] ?? 0) + (d[1] ?? 0) + (d[2] ?? 0) > 12) return true;
  }
  return false;
}

async function copyCanvas(source: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const w = Math.max(1, source.width);
  const h = Math.max(1, source.height);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('2d canvas unavailable');

  try {
    ctx.drawImage(source, 0, 0);
    if (sampleNonBlack(ctx, w, h)) return out;
  } catch {
    // WebGPU / tainted — try ImageCapture.
  }

  if (typeof ImageCapture !== 'undefined' && typeof source.captureStream === 'function') {
    const stream = source.captureStream(0);
    const track = stream.getVideoTracks()[0];
    if (track) {
      try {
        const bitmap = await new ImageCapture(track).grabFrame();
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
      } finally {
        track.stop();
        stream.getTracks().forEach((t) => t.stop());
      }
    }
  }

  return out;
}

function applyCinematic(
  source: HTMLCanvasElement,
  meta: PhotoMeta,
): HTMLCanvasElement {
  const sw = source.width;
  const sh = source.height;
  const out = document.createElement('canvas');
  // Prefer 1080p-wide export while preserving source aspect inside the frame.
  const targetW = Math.max(sw, 1920);
  const targetH = Math.round(targetW / (16 / 9));
  out.width = targetW;
  out.height = targetH;
  const ctx = out.getContext('2d')!;

  ctx.fillStyle = '#050608';
  ctx.fillRect(0, 0, targetW, targetH);

  // Letterbox: keep a cinemascope window inside 16:9.
  const barH = Math.round(targetH * BAR_RATIO);
  const frameH = targetH - barH * 2;
  const frameW = Math.min(targetW, Math.round(frameH * CINEMASCOPE));
  const frameX = Math.round((targetW - frameW) / 2);
  const frameY = barH;

  // Cover-fit source into the cinemascope window.
  const srcAspect = sw / sh;
  const winAspect = frameW / frameH;
  let sx = 0;
  let sy = 0;
  let sW = sw;
  let sH = sh;
  if (srcAspect > winAspect) {
    sW = Math.round(sh * winAspect);
    sx = Math.round((sw - sW) / 2);
  } else {
    sH = Math.round(sw / winAspect);
    sy = Math.round((sh - sH) / 2);
  }
  ctx.drawImage(source, sx, sy, sW, sH, frameX, frameY, frameW, frameH);

  // Soft vignette inside the frame.
  const vg = ctx.createRadialGradient(
    targetW * 0.5,
    targetH * 0.5,
    frameH * 0.2,
    targetW * 0.5,
    targetH * 0.5,
    Math.max(frameW, frameH) * 0.72,
  );
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(0.7, 'rgba(0,0,0,0.08)');
  vg.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = vg;
  ctx.fillRect(frameX, frameY, frameW, frameH);

  // Hairline frame.
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = Math.max(1, Math.round(targetW / 960));
  ctx.strokeRect(frameX + 0.5, frameY + 0.5, frameW - 1, frameH - 1);

  // Caption in the lower bar.
  const label = `Tales of the Pseudo God  ·  Day ${meta.day} ${meta.clock}  ·  seed ${meta.seed}`;
  ctx.fillStyle = 'rgba(230,237,243,0.82)';
  ctx.font = `${Math.max(14, Math.round(targetW / 90))}px "Segoe UI", "Trebuchet MS", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, targetW / 2, targetH - barH / 2);

  return out;
}

function photoFilename(meta: PhotoMeta): string {
  const clock = meta.clock.replace(/[^\d]/g, '').slice(0, 4) || '0000';
  return `pseudo-god_seed${meta.seed}_day${meta.day}_${clock}.png`;
}

/**
 * One-shot cinematic photo: shutter flash, preview overlay, download to browser Downloads.
 * Hotkeys (wired by caller): P snap · Enter / D download · Esc close.
 */
export class PhotoCapture {
  private readonly parent: HTMLElement;
  private readonly getCanvas: () => HTMLCanvasElement | null;
  private readonly getMeta: () => PhotoMeta;
  private readonly beforeCapture?: () => void;
  private readonly afterCapture?: () => void;
  private readonly onLog?: (msg: string) => void;

  private readonly overlay: HTMLElement;
  private readonly img: HTMLImageElement;
  private readonly flash: HTMLElement;
  private readonly dlBtn: HTMLButtonElement;
  private blob: Blob | null = null;
  private objectUrl: string | null = null;
  private busy = false;
  private open = false;

  constructor(opts: PhotoCaptureOptions) {
    this.parent = opts.parent;
    this.getCanvas = opts.getCanvas;
    this.getMeta = opts.getMeta;
    this.beforeCapture = opts.beforeCapture;
    this.afterCapture = opts.afterCapture;
    this.onLog = opts.onLog;

    this.flash = document.createElement('div');
    this.flash.id = 'photo-flash';
    this.flash.hidden = true;
    this.parent.appendChild(this.flash);

    this.overlay = document.createElement('div');
    this.overlay.id = 'photo-overlay';
    this.overlay.hidden = true;
    this.overlay.innerHTML = `
      <div class="photo-card" role="dialog" aria-label="Cinematic photo">
        <img class="photo-img" alt="Captured still" />
        <div class="photo-actions">
          <button type="button" data-photo-dl title="Save PNG to Downloads (Enter)">⬇ Downloads</button>
          <button type="button" data-photo-close title="Close (Esc)">Close</button>
        </div>
        <p class="photo-hint">P · new shot &nbsp;·&nbsp; Enter / D · download &nbsp;·&nbsp; Esc · close</p>
      </div>
    `;
    this.parent.appendChild(this.overlay);
    this.img = this.overlay.querySelector('.photo-img')!;
    this.dlBtn = this.overlay.querySelector('[data-photo-dl]')!;
    this.dlBtn.addEventListener('click', () => this.download());
    this.overlay
      .querySelector('[data-photo-close]')!
      .addEventListener('click', () => this.close());
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.close();
    });
  }

  get isOpen(): boolean {
    return this.open;
  }

  async snap(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const canvas = this.getCanvas();
      if (!canvas || canvas.width < 2 || canvas.height < 2) {
        this.onLog?.('Photo failed: no canvas');
        return;
      }

      this.beforeCapture?.();
      await waitFrame();
      await waitFrame();

      this.flash.hidden = false;
      this.flash.classList.remove('photo-flash-on');
      void this.flash.offsetWidth;
      this.flash.classList.add('photo-flash-on');

      const raw = await copyCanvas(canvas);
      const meta = this.getMeta();
      const framed = applyCinematic(raw, meta);

      const blob = await new Promise<Blob | null>((resolve) =>
        framed.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!blob) {
        this.onLog?.('Photo failed: encode error');
        return;
      }

      this.show(blob);
      this.onLog?.(`Photo ready — Enter to save (${photoFilename(meta)})`);
      await new Promise((r) => setTimeout(r, FLASH_MS));
    } catch (err) {
      console.warn('[photo]', err);
      this.onLog?.('Photo capture failed');
    } finally {
      this.flash.hidden = true;
      this.flash.classList.remove('photo-flash-on');
      this.afterCapture?.();
      this.busy = false;
    }
  }

  download(): void {
    if (!this.blob) return;
    const meta = this.getMeta();
    downloadBlob(this.blob, photoFilename(meta));
    this.onLog?.(`Saved ${photoFilename(meta)} to Downloads`);
  }

  close(): void {
    this.open = false;
    this.overlay.hidden = true;
    this.clearUrl();
    this.blob = null;
  }

  dispose(): void {
    this.close();
    this.overlay.remove();
    this.flash.remove();
  }

  private show(blob: Blob): void {
    this.clearUrl();
    this.blob = blob;
    this.objectUrl = URL.createObjectURL(blob);
    this.img.src = this.objectUrl;
    this.open = true;
    this.overlay.hidden = false;
    this.dlBtn.focus();
  }

  private clearUrl(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.img.removeAttribute('src');
  }
}
