import * as THREE from 'three/webgpu'
import { positionWorld } from 'three/tsl'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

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
    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: ctx.terrain.groundColorNode(positionWorld.xz),
      // Mesh normals (from heightfield) so slopes catch the sun / violet core shadow.
      hasLightBounce: false,
      hasCoreShadows: true,
      hasDropShadows: true,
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
