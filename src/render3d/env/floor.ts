import * as THREE from 'three/webgpu'
import { Fn, color, mix, texture, uniform } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'

const SLABS_URL = '/models/env/floor/slabs.png'

/**
 * Port of the material approach of folio Floor.js (slab texture + perlin
 * mask mixed into the ground colour). Folio's floor is a displaced plane tied
 * to its playground mesh and heightfield physics; here the island heightfield
 * already is the ground, so instead of a second mesh (which would fight it)
 * the slab texture is used as a splat detail that `IslandTerrain.groundColorNode`
 * mixes into the rock biome. The terrain mesh and the grass blades share that
 * node, so they stay in sync. Without the texture the strength is 0 (no-op).
 */
export class Floor {
  readonly slabTextureFrequency = uniform(0.175)
  readonly slabNoiseFrequency = uniform(0.03)
  readonly strength = uniform(1)
  // Folio Floor.js slab colours (warm sand / terracotta), not rock grey.
  readonly slabHighColor = uniform(color(Palette.groundWarm))
  readonly slabLowColor = uniform(color(Palette.rockShaded))

  readonly slabTexture: THREE.Texture | null

  private readonly ctx: EnvContext

  constructor(ctx: EnvContext, slabTexture: THREE.Texture | null) {
    this.ctx = ctx
    this.slabTexture = slabTexture
    this.strength.value = slabTexture ? 1 : 0
  }

  /** Fetch + configure the slab texture. Resolves null when it is missing. */
  static async loadTexture(): Promise<THREE.Texture | null> {
    try {
      const tex = await new THREE.TextureLoader().loadAsync(SLABS_URL)
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.RepeatWrapping
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = true
      tex.colorSpace = THREE.NoColorSpace
      tex.needsUpdate = true
      return tex
    } catch (err) {
      console.info('[render3d] floor/slabs.png unavailable, no slab detail', err)
      return null
    }
  }

  /**
   * Slab-tinted version of `baseColor` at a world xz. `amount` (0..1) is how
   * much rock the spot has; slabs fade in with it and with a large perlin mask.
   */
  slabColor = Fn(
    ([position, baseColor, amount]: [THREE.Node<'vec2'>, THREE.Node<'vec3'>, THREE.Node<'float'>]) => {
      const slabTexture = this.slabTexture
      if (!slabTexture) return baseColor

      const noise = texture(this.ctx.noises.perlin, position.mul(this.slabNoiseFrequency)).r
      const slabs = texture(slabTexture, position.mul(this.slabTextureFrequency)).r
      const slabColor = mix(this.slabLowColor, this.slabHighColor, slabs)
      const slab = amount.mul(noise.mul(1.4).min(1)).mul(this.strength)
      return mix(baseColor, slabColor, slab)
    },
  ) as unknown as (
    position: THREE.Node<'vec2'>,
    baseColor: THREE.Node<'vec3'>,
    amount: THREE.Node<'float'>,
  ) => THREE.Node<'vec3'>

  dispose(): void {
    this.slabTexture?.dispose()
  }
}
