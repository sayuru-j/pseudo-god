import * as THREE from 'three/webgpu'
import { color, mix, texture, uniform, uv } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { Foliage } from './foliage'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import type { TreeModel } from './models'

export interface TreesOptions {
  name?: string
  colorA: string
  colorB: string
  /** Visual GLB (trunk + leaf clusters). Null -> procedural cylinder + clusters. */
  model?: TreeModel | null
  /** Flat trunk colour. Without it the model palette (or a brown) is used. */
  trunkColor?: string
  /** Burning: charcoal trunk glowing orange, no canopy, a small flame cluster. */
  burning?: boolean
  /** Leaf cluster enlargement (folio foliage reads small at this camera). */
  leafBoost?: number
  seed?: number
}

/** Fallback leaf layout in tree-local units (before the tree's scale). */
const FALLBACK_CLUSTERS: readonly { x: number; y: number; z: number; size: number }[] = [
  { x: 0, y: 1.3, z: 0, size: 0.44 },
  { x: 0.08, y: 1.78, z: -0.05, size: 0.3 },
]
const FALLBACK_TRUNK_HEIGHT = 1.15

/** Quality -> max leaf clusters per tree (folio uses every leaf node). */
const CLUSTERS_BY_QUALITY: Record<EnvQuality, number> = { high: 24, low: 8 }

/** Built once, used when the GLB is missing or fails to decode. */
export function createFallbackTreeModel(): TreeModel {
  const geometry = new THREE.CylinderGeometry(0.055, 0.1, FALLBACK_TRUNK_HEIGHT, 7, 1)
  geometry.translate(0, FALLBACK_TRUNK_HEIGHT / 2, 0)
  const leaves = FALLBACK_CLUSTERS.map((cluster) =>
    new THREE.Matrix4().compose(
      new THREE.Vector3(cluster.x, cluster.y, cluster.z),
      new THREE.Quaternion(),
      new THREE.Vector3(cluster.size, cluster.size, cluster.size),
    ),
  )
  return {
    bodyGeometry: geometry,
    bodyMatrix: new THREE.Matrix4(),
    palette: null,
    leaves,
    unitScale: 1,
  }
}

/**
 * Folio Trees.js: one InstancedMesh for the trunks (visual GLB body) and a
 * `Foliage` layer built from the GLB's leaf cluster transforms
 * (`leaf.matrix × tree.matrix`). References give position, y rotation and
 * a uniform scale; the model's `unitScale` converts folio metres to tiles.
 */
export class Trees {
  readonly name: string
  readonly leavesColorANode: THREE.UniformNode<'color'>
  readonly leavesColorBNode: THREE.UniformNode<'color'>
  leaves: Foliage

  private readonly ctx: EnvContext
  private readonly model: TreeModel
  private readonly ownsModel: boolean
  private readonly burning: boolean
  private readonly leafBoost: number
  /** Opaque bark — depthWrite true so man outline GreaterDepth can see trunks. */
  readonly trunkMaterial: MeshDefaultMaterial
  private readonly flicker = uniform(0)
  private bodies: THREE.InstancedMesh | null = null
  private references: THREE.Object3D[] = []
  private quality: EnvQuality
  private seed: number
  private readonly onTick = (): void => {
    const t = this.ctx.ticker.elapsedScaled
    this.flicker.value = 0.55 + 0.25 * Math.sin(t * 7.3) + 0.2 * Math.sin(t * 13.1 + 1.7)
  }

  constructor(ctx: EnvContext, options: TreesOptions) {
    this.ctx = ctx
    this.name = options.name ?? 'Trees'
    this.quality = ctx.quality
    this.seed = options.seed ?? 1
    this.burning = options.burning ?? false
    this.leafBoost = options.leafBoost ?? 1.15
    this.ownsModel = !options.model
    this.model = options.model ?? createFallbackTreeModel()

    this.leavesColorANode = uniform(color(options.colorA))
    this.leavesColorBNode = uniform(color(options.colorB))

    // Trunk: source Materials.createPalette — MeshDefaultMaterial + sRGB palette.
    // Flat Palette.trunk when no map. Never emissive (bloom threshold is 1).
    let colorNode: THREE.Node<'vec3'>
    if (this.burning) {
      colorNode = mix(
        color(options.trunkColor ?? Palette.burntTrunk),
        color(Palette.fire),
        this.flicker.mul(0.65),
      ) as unknown as THREE.Node<'vec3'>
      ctx.ticker.events.on('tick', this.onTick, 10)
    } else if (options.trunkColor) {
      colorNode = color(options.trunkColor) as unknown as THREE.Node<'vec3'>
    } else if (this.model.palette) {
      colorNode = texture(this.model.palette, uv()).rgb as unknown as THREE.Node<'vec3'>
    } else {
      colorNode = color(Palette.trunk) as unknown as THREE.Node<'vec3'>
    }
    this.trunkMaterial = new MeshDefaultMaterial(ctx, {
      colorNode,
      side: THREE.DoubleSide,
      // Match source tree bodies: lit bark, no bounce fill that washes pink.
      hasLightBounce: false,
    })
    this.trunkMaterial.emissiveNode = color(0x000000)

    // Leaves (empty until `rebuild`). Folio trees use see-through around the vehicle;
    // we keep it off so walking under a canopy does not punch a hole.
    this.leaves = new Foliage(ctx, [], this.leavesColorANode, this.leavesColorBNode, false, this.seed)
  }

  rebuild(references: THREE.Object3D[], seed?: number): void {
    this.references = references
    if (seed !== undefined) this.seed = seed
    this.setBodies()
    this.setLeaves()
  }

  setQuality(quality: EnvQuality): void {
    if (quality === this.quality) return
    this.quality = quality
    this.setLeaves()
  }

  /** Tree matrix: reference position / y rotation, scale x model unit scale. */
  private treeMatrix(reference: THREE.Object3D, target: THREE.Matrix4): THREE.Matrix4 {
    const scale = reference.scale.x * this.model.unitScale
    return target.compose(
      reference.position,
      new THREE.Quaternion().setFromEuler(reference.rotation),
      new THREE.Vector3(scale, scale, scale),
    )
  }

  private setBodies(): void {
    if (this.bodies) {
      this.bodies.removeFromParent()
      this.bodies.dispose()
      this.bodies = null
    }
    if (!this.references.length) return

    const mesh = new THREE.InstancedMesh(
      this.model.bodyGeometry,
      this.trunkMaterial,
      this.references.length,
    )
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.frustumCulled = true
    mesh.name = `${this.name}-bodies`

    const tree = new THREE.Matrix4()
    const matrix = new THREE.Matrix4()
    for (let i = 0; i < this.references.length; i++) {
      this.treeMatrix(this.references[i]!, tree)
      matrix.multiplyMatrices(tree, this.model.bodyMatrix)
      mesh.setMatrixAt(i, matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    this.ctx.scene.add(mesh)
    this.bodies = mesh
  }

  private setLeaves(): void {
    const leafRefs: THREE.Object3D[] = []
    const tree = new THREE.Matrix4()
    const final = new THREE.Matrix4()
    const quaternion = new THREE.Quaternion()

    // Burning: no canopy, only one small flame cluster on the tallest crown.
    const clusterCount = this.burning
      ? Math.min(1, this.model.leaves.length)
      : Math.min(CLUSTERS_BY_QUALITY[this.quality], this.model.leaves.length)
    const boost = this.burning ? this.leafBoost * 0.55 : this.leafBoost

    for (const reference of this.references) {
      this.treeMatrix(reference, tree)
      for (let i = 0; i < clusterCount; i++) {
        final.multiplyMatrices(tree, this.model.leaves[i]!)
        const leaf = new THREE.Object3D()
        final.decompose(leaf.position, quaternion, leaf.scale)
        leaf.scale.multiplyScalar(boost)
        leafRefs.push(leaf)
      }
    }

    this.leaves.setReferences(leafRefs, this.seed)
  }

  dispose(): void {
    if (this.burning) this.ctx.ticker.events.off('tick', this.onTick)
    if (this.bodies) {
      this.bodies.removeFromParent()
      this.bodies.dispose()
      this.bodies = null
    }
    this.leaves.dispose()
    this.trunkMaterial.dispose()
    if (this.ownsModel) this.model.bodyGeometry.dispose()
  }
}
