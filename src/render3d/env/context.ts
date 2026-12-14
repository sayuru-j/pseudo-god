import type * as THREE from 'three/webgpu'
import type { DayCycles } from './dayCycles'
import type { Floor } from './floor'
import type { EnvFog } from './fog'
import type { EnvLighting } from './lighting'
import type { Noises } from './noises'
import type { IslandTerrain } from './terrain'
import type { Tracks } from './tracks'
import type { Wind } from './wind'

export type EnvQuality = 'low' | 'high'

/** Folio View.optimalArea — ground footprint of the camera frustum. */
export interface OptimalArea {
  position: THREE.Vector3
  radius: number
  nearDistance: number
  farDistance: number
}

export interface EnvTicker {
  delta: number
  deltaScaled: number
  elapsed: number
  elapsedScaled: number
  events: {
    on(name: string, cb: () => void, order?: number): void
    off(name: string, cb?: () => void): void
    trigger(name: string): void
  }
}

/**
 * Shared state handed to every environment system (replaces folio's
 * `Game.getInstance()`). It is a mutable object: `Environment` creates it
 * first, then fills `noises → wind → dayCycles → lighting → fog → terrain`
 * (then the optional polish systems) in that order.
 */
export interface EnvContext {
  scene: THREE.Scene
  camera: THREE.Camera
  renderer: THREE.Renderer // WebGPURenderer
  ticker: EnvTicker
  wind: Wind
  noises: Noises
  terrain: IslandTerrain
  lighting: EnvLighting
  fog: EnvFog
  quality: EnvQuality
  /** Man interaction for grass push / foliage see-through. */
  manWorld: THREE.Vector3 // x,y,z feet
  manVelocity: THREE.Vector3
  /** 0-1 screen UV, x right, y DOWN (same as TSL `screenUV`). */
  manScreen: THREE.Vector2
  /** Camera follow target, world xz. */
  focusXZ: THREE.Vector2
  /** Half extent of the grass carpet / shadow frustum (≈ optimalArea.radius). */
  viewRadius: number
  /** Camera ground footprint; fog and lighting prefer this over viewRadius. */
  optimalArea?: OptimalArea
  foliageTexture: THREE.Texture
  /** Day / night keyframes from game hours. Lighting and fog sample it each tick when set. */
  dayCycles?: DayCycles
  /** Man footprint render target (grass wear, snow dents). */
  tracks?: Tracks
  /** Slab detail splat for the rock biome. */
  floor?: Floor
  /** World seed (placement RNG for the polish systems). */
  seed?: number
}
