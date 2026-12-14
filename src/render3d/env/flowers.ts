import * as THREE from 'three/webgpu'
import { Fn, color, positionGeometry, positionLocal, uniform, vec3 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import type { FlowerRefOffset } from './models'

/** Salt mixed into the world seed for flower scatter (folio: alea('flowers')). */
export const FLOWER_SEED_SALT = 0xf10e5

/** A candidate position: tile centre on the ground. */
export interface FlowerSite {
  x: number
  y: number
  z: number
}

/** Low density — these caps were the pink/mauve clouds and purple specks. */
const CLUSTER_CHANCE = 0.004

/**
 * Port of folio Flowers.js. Each flower is a small cap of 8 tiny double-sided
 * planes; clusters of them are scattered over grass tiles with `createRng`.
 * Petal tint comes from the scene palette; wind sways the tips.
 * Optional `flowerOffsets` come from flowersReferences GLB when present.
 */
export class Flowers {
  readonly baseColor = uniform(color(Palette.flowerPink))
  readonly shadowOffset = uniform(0.25)
  readonly geometry: THREE.BufferGeometry
  readonly material: MeshDefaultMaterial
  mesh: THREE.InstancedMesh | null = null

  private readonly ctx: EnvContext
  private flowerOffsets: readonly FlowerRefOffset[] = []

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.geometry = this.createGeometry(seed)
    this.material = this.createMaterial()
  }

  /** Wire folio reference offsets (centroid-relative) when the GLB loaded. */
  setOffsets(offsets: readonly FlowerRefOffset[]): void {
    this.flowerOffsets = offsets
  }

  private createGeometry(seed: number): THREE.BufferGeometry {
    const rng = createRng((seed ^ FLOWER_SEED_SALT) >>> 0)
    const count = 8
    const planes: THREE.PlaneGeometry[] = []

    for (let i = 0; i < count; i++) {
      const plane = new THREE.PlaneGeometry(0.14, 0.14)

      // Position
      const spherical = new THREE.Spherical(1, Math.PI * 0.2 * rng(), Math.PI * 2 * rng())
      const direction = new THREE.Vector3().setFromSpherical(spherical)
      const position = direction.clone().setLength(1 + (rng() - 0.5) * 0.5)
      position.y -= 0.75

      const matrix = new THREE.Matrix4()
      matrix.lookAt(direction, new THREE.Vector3(), new THREE.Vector3(0, 1, 0))
      matrix.setPosition(position)
      matrix.scale(new THREE.Vector3(1, 1, 1).setScalar(1 + (rng() - 0.5)))

      plane.applyMatrix4(matrix)
      planes.push(plane)
    }

    // Merge all planes
    const merged = mergeGeometries(planes)
    for (const plane of planes) plane.dispose()
    if (!merged) throw new Error('Flowers: failed to merge plane geometries')

    // Remove unused attributes
    merged.deleteAttribute('uv')
    return merged
  }

  private createMaterial(): MeshDefaultMaterial {
    const ctx = this.ctx
    const material = new MeshDefaultMaterial(ctx, {
      side: THREE.DoubleSide,
      colorNode: this.baseColor,
      // Core shadow × #6d3fff was turning these caps into mauve specks.
      hasCoreShadows: false,
      hasLightBounce: false,
    })

    // Received shadow position
    material.receivedShadowPositionNode = positionLocal.add(
      ctx.lighting.directionUniform.mul(this.shadowOffset),
    )

    // Position: wind sways the tips (geometry-space height), instancing is already applied.
    material.positionNode = Fn(() => {
      const wind = ctx.wind.offsetNode(positionLocal.xz)
      const multiplier = positionGeometry.y.clamp(0, 1)
      return positionLocal.add(vec3(wind.x, 0, wind.y).mul(multiplier))
    })()

    return material
  }

  /**
   * Scatter clusters over `sites` (grass tile centres, y = ground).
   * Deterministic: depends only on `seed` and the site list.
   * When flowerOffsets exist, each cluster stamps a few GLB-relative offsets.
   */
  rebuild(sites: readonly FlowerSite[], seed: number): void {
    this.mesh?.removeFromParent()
    this.mesh?.dispose()
    this.mesh = null

    const rng = createRng((seed ^ FLOWER_SEED_SALT) >>> 0)
    const matrices: THREE.Matrix4[] = []
    const object = new THREE.Object3D()
    const offsets = this.flowerOffsets

    for (const site of sites) {
      // Per-site randoms first, so the pattern only depends on the site order.
      const chance = rng()
      // Small groups of 3–7 flowers (folio: 3 + floor(rng*8)).
      const clusterCount = 3 + Math.floor(rng() * 5)
      if (chance > CLUSTER_CHANCE) continue

      if (offsets.length) {
        const start = Math.floor(rng() * offsets.length)
        const take = Math.min(clusterCount, offsets.length)
        const yaw = Math.PI * 2 * rng()
        const cos = Math.cos(yaw)
        const sin = Math.sin(yaw)
        for (let j = 0; j < take; j++) {
          const ref = offsets[(start + j) % offsets.length]!
          const lx = ref.x * (0.55 + rng() * 0.45)
          const lz = ref.z * (0.55 + rng() * 0.45)
          object.rotation.y = Math.PI * 2 * rng()
          object.position.set(
            site.x + lx * cos - lz * sin + (rng() - 0.5) * 0.1,
            site.y + 0.04,
            site.z + lx * sin + lz * cos + (rng() - 0.5) * 0.1,
          )
          object.scale.setScalar(0.12 + rng() * 0.08)
          object.updateMatrix()
          matrices.push(object.matrix.clone())
        }
      } else {
        for (let j = 0; j < clusterCount; j++) {
          object.rotation.y = Math.PI * 2 * rng()
          object.position.set(
            site.x + (rng() - 0.5) * 0.55,
            site.y + 0.04,
            site.z + (rng() - 0.5) * 0.55,
          )
          object.scale.setScalar(0.12 + rng() * 0.08)
          object.updateMatrix()
          matrices.push(object.matrix.clone())
        }
      }
    }

    if (import.meta.env.DEV) {
      console.info(
        `[render3d] pink/mauve blobs: Flowers instanced caps (Palette.flowerPink #ed719f + core shadow #6d3fff), not rocks or a ground decal — ${matrices.length} small flowers`,
      )
    }
    if (!matrices.length) return

    const mesh = new THREE.InstancedMesh(this.geometry, this.material, matrices.length)
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]!)
    mesh.instanceMatrix.needsUpdate = true

    this.ctx.scene.add(mesh)
    this.mesh = mesh
  }

  dispose(): void {
    this.mesh?.removeFromParent()
    this.mesh?.dispose()
    this.mesh = null
    this.geometry.dispose()
    this.material.dispose()
  }
}
