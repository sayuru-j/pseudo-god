import * as THREE from 'three/webgpu'
import type { EnvContext } from './context'

/** Reference objects may flag themselves dirty (folio convention). */
export type InstancedReference = THREE.Object3D & { needsUpdate?: boolean }

interface InstancedPart {
  localMatrix: THREE.Matrix4
  instance: THREE.InstancedMesh
}

/**
 * Port of folio InstancedGroup: instances every mesh of `group` once per
 * reference Object3D (position / rotation / scale).
 */
export class InstancedGroup {
  readonly references: InstancedReference[]
  readonly group: THREE.Object3D
  readonly count: number
  readonly meshes: InstancedPart[] = []
  needsUpdate = false

  private readonly ctx: EnvContext
  private readonly autoUpdate: boolean
  private readonly onTick = (): void => this.update()

  constructor(
    ctx: EnvContext,
    references: InstancedReference[],
    group: THREE.Object3D,
    autoUpdate = true,
  ) {
    this.ctx = ctx
    this.references = references
    this.group = group
    this.count = references.length
    this.autoUpdate = autoUpdate

    this.setMeshes()

    if (autoUpdate) this.ctx.ticker.events.on('tick', this.onTick, 13)

    // First pass: every reference needs its matrix written once.
    this.needsUpdate = true
    this.update()
  }

  private setMeshes(): void {
    this.group.traverse((child) => {
      const source = child as THREE.Mesh
      if (!source.isMesh) return

      source.updateMatrix()
      source.updateWorldMatrix(true, false)

      const instance = new THREE.InstancedMesh(source.geometry, source.material, this.count)
      instance.name = source.name
      instance.castShadow = source.castShadow
      instance.receiveShadow = source.receiveShadow
      instance.frustumCulled = source.frustumCulled
      this.ctx.scene.add(instance)

      this.meshes.push({ localMatrix: source.matrix.clone(), instance })
    })
  }

  static getReferencesFromChildren(children: THREE.Object3D[]): InstancedReference[] {
    const references: InstancedReference[] = []
    for (const child of children) {
      const reference: InstancedReference = new THREE.Object3D()
      reference.position.copy(child.position)
      reference.rotation.copy(child.rotation)
      reference.scale.copy(child.scale)
      reference.needsUpdate = true
      references.push(reference)
    }
    return references
  }

  static getBaseAndReferencesFromInstances(
    instances: THREE.Object3D[],
  ): [THREE.Object3D, InstancedReference[]] {
    const first = instances[0]
    if (!first) throw new Error('InstancedGroup: no instances')

    const base = first.clone()
    base.position.set(0, 0, 0)
    base.rotation.set(0, 0, 0)

    return [base, InstancedGroup.getReferencesFromChildren(instances)]
  }

  updateBoundings(): void {
    for (const part of this.meshes) part.instance.computeBoundingSphere()
  }

  update(): void {
    let updated = 0
    let i = 0
    const matrix = new THREE.Matrix4()
    for (const reference of this.references) {
      if (this.needsUpdate || reference.needsUpdate) {
        updated++
        reference.needsUpdate = false
        reference.updateMatrixWorld()

        for (const part of this.meshes) {
          matrix.copy(part.localMatrix).premultiply(reference.matrixWorld)
          part.instance.setMatrixAt(i, matrix)
        }
      }
      i++
    }

    if (updated) {
      for (const part of this.meshes) part.instance.instanceMatrix.needsUpdate = true
    }

    this.needsUpdate = false
  }

  /** Remove the instanced meshes. Geometry / materials belong to `group`. */
  dispose(): void {
    if (this.autoUpdate) this.ctx.ticker.events.off('tick', this.onTick)
    for (const part of this.meshes) {
      part.instance.removeFromParent()
      part.instance.dispose()
    }
    this.meshes.length = 0
  }
}
