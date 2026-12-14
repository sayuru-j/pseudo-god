import type { Application, Container } from 'pixi.js';
import { gridToScreen, TILE_H, TILE_W } from './iso';
import type { Man } from './man';
import { mapScreenBounds } from './tilesRender';

export const ZOOM_MAX = 4;
/** How far past the map edge (in tiles) the view centre may travel. */
export const CAM_EDGE_TILES = 15;
const FOLLOW_LERP = 0.12;
const REC_FOLLOW_LERP = 0.045;

export interface CameraController {
  breakFollow(): void;
  /** Enable or disable follow; enabling recentres on the man. */
  setFollow(
    on: boolean,
    man?: Man,
    pixi?: Application,
    worldLayer?: Container,
    mapSize?: number,
  ): void;
  isFollowing(): boolean;
  snapToMan(
    man: Man,
    pixi: Application,
    worldLayer: Container,
    mapSize: number,
  ): void;
  tick(
    man: Man,
    pixi: Application,
    worldLayer: Container,
    mapSize: number,
  ): void;
  setZoom(
    next: number,
    host: HTMLElement,
    worldLayer: Container,
    clientX: number,
    clientY: number,
    pixi: Application,
    mapSize: number,
  ): void;
  /** Min zoom so the finite map at least fills the screen. */
  minZoomFor(pixi: Application, mapSize: number): number;
  clamp(worldLayer: Container, pixi: Application, mapSize: number): void;
  /** Recording: lock follow + smooth lerp; ignore pan break. */
  setRecording(on: boolean): void;
  isRecording(): boolean;
  /** Pulse zoom toward `target` for `durationSec`, then ease back to base. */
  pulseZoom(target: number, durationSec: number, base: number): void;
  /** Ease worldLayer.scale toward current zoom target (call each frame). */
  tickZoom(worldLayer: Container, dtSec: number): void;
}

export function createCameraController(
  onFollowChange?: (following: boolean) => void,
): CameraController {
  let following = true;
  let recording = false;
  let zoomTarget = -1;
  let zoomBase = 1.5;
  let zoomPulseLeft = 0;
  let zoomPulseDur = 2;

  const setFollowing = (on: boolean): void => {
    if (recording && !on) return; // locked follow in recording mode
    if (following === on) return;
    following = on;
    onFollowChange?.(following);
  };

  const minZoomFor = (pixi: Application, mapSize: number): number => {
    const b = mapScreenBounds(mapSize);
    const mapW = Math.max(1, b.maxX - b.minX);
    const mapH = Math.max(1, b.maxY - b.minY);
    // Map fills the screen (covers viewport on the limiting axis).
    return Math.min(
      ZOOM_MAX,
      Math.max(0.15, Math.max(pixi.screen.width / mapW, pixi.screen.height / mapH)),
    );
  };

  const clamp = (
    layer: Container,
    pixi: Application,
    mapSize: number,
  ): void => {
    const zMin = minZoomFor(pixi, mapSize);
    if (layer.scale.x < zMin) layer.scale.set(zMin);

    const scale = layer.scale.x;
    const marginX = CAM_EDGE_TILES * (TILE_W / 2) * scale;
    const marginY = CAM_EDGE_TILES * (TILE_H / 2) * scale;
    const b = mapScreenBounds(mapSize);

    // Allowed range for the screen-centre in world space.
    const worldMinX = b.minX * scale - marginX;
    const worldMaxX = b.maxX * scale + marginX;
    const worldMinY = b.minY * scale - marginY;
    const worldMaxY = b.maxY * scale + marginY;

    // layer.x + worldX = screenX → worldX at screen centre = sw/2 - layer.x
    const cx = pixi.screen.width / 2 - layer.x;
    const cy = pixi.screen.height / 2 - layer.y;
    const ncx = Math.min(worldMaxX, Math.max(worldMinX, cx));
    const ncy = Math.min(worldMaxY, Math.max(worldMinY, cy));
    layer.x = pixi.screen.width / 2 - ncx;
    layer.y = pixi.screen.height / 2 - ncy;
  };

  const centerOn = (
    man: Man,
    pixi: Application,
    layer: Container,
    mapSize: number,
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
      const lerp = recording ? REC_FOLLOW_LERP : FOLLOW_LERP;
      layer.x += (targetX - layer.x) * lerp;
      layer.y += (targetY - layer.y) * lerp;
    }
    clamp(layer, pixi, mapSize);
  };

  const snapToMan = (
    man: Man,
    pixi: Application,
    layer: Container,
    mapSize: number,
  ): void => {
    const zMin = minZoomFor(pixi, mapSize);
    if (layer.scale.x < zMin) layer.scale.set(zMin);
    setFollowing(true);
    centerOn(man, pixi, layer, mapSize, true);
  };

  return {
    breakFollow() {
      if (recording) return;
      setFollowing(false);
    },
    setFollow(on, man, pixi, layer, mapSize) {
      if (on) {
        if (man && pixi && layer && mapSize !== undefined) {
          snapToMan(man, pixi, layer, mapSize);
        } else {
          setFollowing(true);
        }
      } else {
        setFollowing(false);
      }
    },
    isFollowing() {
      return following;
    },
    snapToMan,
    tick(man, pixi, layer, mapSize) {
      if (following || recording) centerOn(man, pixi, layer, mapSize, false);
      else clamp(layer, pixi, mapSize);
    },
    setZoom(next, host, layer, clientX, clientY, pixi, mapSize) {
      if (recording) return; // zoom only via pulse in recording mode
      const zMin = minZoomFor(pixi, mapSize);
      const z = Math.min(ZOOM_MAX, Math.max(zMin, next));
      const prev = layer.scale.x;
      if (Math.abs(z - prev) < 1e-6) return;
      const rect = host.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const wx = (mx - layer.x) / prev;
      const wy = (my - layer.y) / prev;
      layer.scale.set(z);
      layer.x = mx - wx * z;
      layer.y = my - wy * z;
      clamp(layer, pixi, mapSize);
    },
    minZoomFor,
    clamp,
    setRecording(on) {
      recording = on;
      if (on) setFollowing(true);
    },
    isRecording() {
      return recording;
    },
    pulseZoom(target, durationSec, base) {
      zoomBase = base;
      zoomTarget = target;
      zoomPulseDur = Math.max(0.1, durationSec);
      zoomPulseLeft = zoomPulseDur;
    },
    tickZoom(layer, dtSec) {
      if (zoomPulseLeft <= 0 && zoomTarget < 0) return;
      if (zoomPulseLeft > 0) {
        zoomPulseLeft -= dtSec;
        const u = 1 - Math.max(0, zoomPulseLeft) / zoomPulseDur;
        // Ease to target in first half, back in second.
        let z: number;
        if (u < 0.35) {
          const t = u / 0.35;
          z = zoomBase + (zoomTarget - zoomBase) * (t * t * (3 - 2 * t));
        } else {
          const t = (u - 0.35) / 0.65;
          z = zoomTarget + (zoomBase - zoomTarget) * (t * t * (3 - 2 * t));
        }
        layer.scale.set(z);
        if (zoomPulseLeft <= 0) {
          layer.scale.set(zoomBase);
          zoomTarget = -1;
        }
      }
    },
  };
}

export function setupCameraControls(
  worldLayer: Container,
  host: HTMLElement,
  cam: CameraController,
  getMan: () => Man,
  pixi: Application,
  getMapSize: () => number,
): void {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (cam.isRecording()) return;
    dragging = true;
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
    if (!dragging || cam.isRecording()) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (dx !== 0 || dy !== 0) {
      cam.breakFollow();
      worldLayer.x += dx;
      worldLayer.y += dy;
      cam.clamp(worldLayer, pixi, getMapSize());
    }
    lastX = e.clientX;
    lastY = e.clientY;
  });

  host.addEventListener(
    'wheel',
    (e) => {
      if (cam.isRecording()) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      cam.setZoom(
        worldLayer.scale.x * factor,
        host,
        worldLayer,
        e.clientX,
        e.clientY,
        pixi,
        getMapSize(),
      );
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (cam.isRecording()) return;
      e.preventDefault();
      if (cam.isFollowing()) {
        cam.setFollow(false);
      } else {
        cam.snapToMan(getMan(), pixi, worldLayer, getMapSize());
      }
    }
  });
}
