import * as THREE from 'three/webgpu'
import { Fn, If, color, mix, normalWorld, normalWorldGeometry, positionWorld, smoothstep, texture, vec3, vec4 } from 'three/tsl'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import { SEA_LEVEL } from './terrain'
import { Palette } from '../palette'
import { debugWaterEnabled } from './waterSurface'

function debugLightOn(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugLight') === '1'
  } catch {
    return false
  }
}

/**
 * The island ground: ONE smooth heightfield mesh (no tile boxes, no walls).
 * Colour is evaluated per fragment from `IslandTerrain`'s biome weights, so the
 * grass blades (which use the same node) melt into it.
 */
export class TerrainMesh {
  mesh: THREE.Mesh | null = null
  readonly material: MeshDefaultMaterial

  private readonly ctx: EnvContext

  constructor(ctx: EnvContext) {
    this.ctx = ctx
    const debug = debugLightOn()
    if (debug) {
      console.info('[render3d] ?debugLight=1: terrain shows core-shadow mix (white = full shadow)')
    }
    const light = ctx.lighting
    const shore = positionWorld.y.sub(SEA_LEVEL).smoothstep(0.26, 0.72).oneMinus()
    const coreShadow = normalWorld.dot(light.directionUniform)
      .smoothstep(light.coreShadowEdgeHigh, light.coreShadowEdgeLow)
    // Shade the turf under the blades with the terrain's actual slope, with a
    // shallow falloff so the blades and the ground read as one surface.
    const biome = texture(ctx.terrain.biomeTexture, positionWorld.xz.div(ctx.terrain.worldSizeUniform))
    const turf = smoothstep(0.1, 0.85, biome.r).mul(shore.oneMinus())
    const turfShadow = normalWorldGeometry.dot(light.directionUniform)
      .smoothstep(light.coreShadowEdgeLow, light.coreShadowEdgeHigh).oneMinus().mul(0.28)
    const shadowMix = mix(coreShadow, turfShadow, turf)
    const shadowViz = vec3(shadowMix)
    const shoreTint = mix(
      light.shadowColor,
      color(Palette.sandShadow).mul(light.shadowColor.b),
      shore,
    )
    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: debug ? shadowViz : ctx.terrain.groundColorNode(positionWorld.xz),
      // Bruno MeshDefaultMaterial defaults: sun × intensity, core shadow
      // (normal · light), cast shadow, bounce, fog.
      hasLightBounce: !debug,
      hasCoreShadows: false,
      hasDropShadows: true,
      shadowNode: shadowMix,
      shadowTintNode: mix(shoreTint, color(Palette.grassShadow).mul(light.shadowColor.b), turf).rgb,
    })
    if (!debugWaterEnabled()) {
      const ground = this.material.outputNode as THREE.Node<'vec4'>
      const fog = ctx.fog
      this.material.outputNode = Fn(() => {
        const dry = ground.toVar()
        const aboveSea = positionWorld.y.sub(SEA_LEVEL)
        const surf = ctx.terrain.shoreWashNode(positionWorld.xz, aboveSea)
        const rgb = dry.rgb.toVar()
        If(surf.z.greaterThan(0.001).and(aboveSea.lessThan(0.48)), () => {
          const damp = smoothstep(0, 0.28, aboveSea).oneMinus().mul(surf.z)
          const sand = dry.rgb.mul(mix(1, 0.84, damp))
          const water = mix(ctx.terrain.waterColorNode(positionWorld.xz), fog.color, fog.strength)
          const foam = mix(color(Palette.seaFoam), fog.color, fog.strength)
          const opacity = mix(1, 0.66, smoothstep(0.02, 0.28, aboveSea))
          const wash = mix(sand, water, surf.x.mul(opacity))
          rgb.assign(mix(wash, foam, surf.y))
        })
        return vec4(rgb, dry.a)
      })()
    }
  }

  /** (Re)build the mesh from the terrain's current height field. */
  rebuild(): void {
    this.clear()
    const geometry = this.ctx.terrain.createGeometry()
    const mesh = new THREE.Mesh(geometry, this.material)
    mesh.name = 'env-terrain'
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.frustumCulled = true
    this.ctx.scene.add(mesh)
    this.mesh = mesh
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
  }

  private clear(): void {
    if (!this.mesh) return
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh = null
  }
}
