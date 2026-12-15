/**
 * Full-screen boot loader shown while renderer + GLB packs load.
 * Markup lives in index.html so it paints before the Vite module graph.
 */

export type BootReport = (ratio: number, label: string) => void;

const FILL_ID = 'boot-fill';
const PCT_ID = 'boot-pct';
const LABEL_ID = 'boot-label';
const ROOT_ID = 'boot-loader';

let lastRatio = 0;

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/** Update bar + label. Ratio is clamped and never moves backward. */
export function setBootProgress(ratio: number, label?: string): void {
  const next = Math.min(1, Math.max(lastRatio, Math.max(0, ratio)));
  lastRatio = next;
  const pct = Math.round(next * 100);
  const fill = el<HTMLDivElement>(FILL_ID);
  const pctEl = el<HTMLElement>(PCT_ID);
  const labelEl = el<HTMLElement>(LABEL_ID);
  if (fill) fill.style.width = `${pct}%`;
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (label && labelEl) labelEl.textContent = label;
  const bar = el<HTMLElement>('boot-bar');
  if (bar) bar.setAttribute('aria-valuenow', String(pct));
  const root = el<HTMLElement>(ROOT_ID);
  if (root) root.setAttribute('aria-busy', next < 1 ? 'true' : 'false');
}

/** Fade out and remove the boot overlay. */
export async function hideBootLoader(): Promise<void> {
  setBootProgress(1, 'Ready');
  const root = el<HTMLElement>(ROOT_ID);
  if (!root) return;
  root.classList.add('is-done');
  root.setAttribute('aria-busy', 'false');
  await new Promise<void>((resolve) => {
    window.setTimeout(() => {
      root.remove();
      resolve();
    }, 420);
  });
}

/** Convenience reporter bound to {@link setBootProgress}. */
export function bootReport(ratio: number, label: string): void {
  setBootProgress(ratio, label);
}
