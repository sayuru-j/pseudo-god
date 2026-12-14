/**
 * Renderer selection via the `r` URL parameter.
 *
 * - `?r=3d`   → three.js client (WebGPU, WebGL2 fallback).
 * - `?r=pixi` → Pixi 2D client (explicit; same as the default).
 * - absent / anything else → Pixi.
 */

function readRenderer(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('r');
  } catch {
    return null;
  }
}

/** True only for `?r=3d`. */
export function read3dFlag(): boolean {
  return readRenderer() === '3d';
}

/** True for an explicit `?r=pixi`. Pixi is also the default when `r` is absent. */
export function readPixiFlag(): boolean {
  return readRenderer() === 'pixi';
}

/** Reload the page on the other client, keeping seed and other params. */
export function switchRenderer(next: 'pixi' | '3d'): void {
  const url = new URL(window.location.href);
  url.searchParams.set('r', next);
  window.location.assign(url.toString());
}
