import * as THREE from 'three/webgpu'
import { color, mix, normalWorld, positionWorld, vec3 } from 'three/tsl'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import { SEA_LEVEL } from './terrain'
import { Palette } from '../palette'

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
    const shadowViz = vec3(
      normalWorld
        .dot(light.directionUniform)
        .smoothstep(light.coreShadowEdgeHigh, light.coreShadowEdgeLow),
    )
    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: debug ? shadowViz : ctx.terrain.groundColorNode(positionWorld.xz),
      // Bruno MeshDefaultMaterial defaults: sun × intensity, core shadow
      // (normal · light), cast shadow, bounce, fog.
      hasLightBounce: !debug,
      hasCoreShadows: true,
      hasDropShadows: true,
      shadowTintNode: mix(
        light.shadowColor,
        color(Palette.sandShadow).mul(light.shadowColor.b),
        shore,
      ).rgb,
    })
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
