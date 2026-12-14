import type { Application, Container } from 'pixi.js';
import { gridToScreen } from './iso';
import type { Man } from './man';

/** Wheel zoom limits — wide range for surveying the island vs close detail. */
export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 4;
const FOLLOW_LERP = 0.12;

export interface CameraController {
  /** Call when the user pans — disables follow until F. */
  breakFollow(): void;
  /** Snap camera to the man and resume follow. */
  snapToMan(man: Man, pixi: Application, worldLayer: Container): void;
  /** Smoothly chase the man while following. */
  tick(man: Man, pixi: Application, worldLayer: Container): void;
  setZoom(
    next: number,
    host: HTMLElement,
    worldLayer: Container,
    clientX: number,
    clientY: number,
  ): void;
}

export function createCameraController(): CameraController {
  let following = true;

  const centerOn = (
    man: Man,
    pixi: Application,
    layer: Container,
    instant: boolean,
  ): void => {
    const p = man.renderPos();
    const s = gridToScreen(p.x, p.y);
    const scale = layer.scale.x;
    const targetX = pixi.screen.width / 2 - s.x * scale;
    const targetY = pixi.screen.height / 2 - (s.y - 12) * scale;
    if (instant) {
      layer.x = targetX;
      layer.y = targetY;
    } else {
      layer.x += (targetX - layer.x) * FOLLOW_LERP;
      layer.y += (targetY - layer.y) * FOLLOW_LERP;
    }
  };

  return {
    breakFollow() {
      following = false;
    },
    snapToMan(man, pixi, layer) {
      following = true;
      centerOn(man, pixi, layer, true);
    },
    tick(man, pixi, layer) {
      if (!following) return;
      centerOn(man, pixi, layer, false);
    },
    setZoom(next, host, layer, clientX, clientY) {
      const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
      const prev = layer.scale.x;
      if (z === prev) return;
      const rect = host.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const wx = (mx - layer.x) / prev;
      const wy = (my - layer.y) / prev;
      layer.scale.set(z);
      layer.x = mx - wx * z;
      layer.y = my - wy * z;
    },
  };
}

export function setupCameraControls(
  worldLayer: Container,
  host: HTMLElement,
  cam: CameraController,
  getMan: () => Man,
  pixi: Application,
): void {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let moved = false;

  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    lastX = e.clientX;
    lastY = e.clientY;
    host.setPointerCapture(e.pointerId);
  });
  host.addEventListener('pointerup', () => {
    dragging = false;
  });
  host.addEventListener('pointercancel', () => {
    dragging = false;
  });
  host.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (dx !== 0 || dy !== 0) {
      moved = true;
      cam.breakFollow();
      worldLayer.x += dx;
      worldLayer.y += dy;
    }
    lastX = e.clientX;
    lastY = e.clientY;
  });

  host.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      cam.setZoom(worldLayer.scale.x * factor, host, worldLayer, e.clientX, e.clientY);
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      e.preventDefault();
      cam.snapToMan(getMan(), pixi, worldLayer);
    }
  });

  // Avoid unused warning if we track click-without-drag later.
  void moved;
}
