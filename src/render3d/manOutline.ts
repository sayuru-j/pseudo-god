import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  color,
  float,
  mix,
  normalView,
  positionViewDirection,
  vec4,
} from 'three/tsl'

const FILL_HEX = '#c8c2c1'
const RIM_HEX = '#fff2e8'
const FILL_ALPHA = 0.4
const RIM_ALPHA = 0.95

/**
 * Occlusion X-ray for the man.
 *
 * Ghost meshes share the man's skeleton (or local transform), live in the
 * same scene graph, and use GreaterDepth so they only draw where solid
 * occluders (foliage with depthWrite, trunks, rocks, terrain) already wrote
 * closer depth. Grass keeps depthWrite false and never triggers this.
 *
 * Drawn in-scene (renderOrder 1000) rather than a post composite — the
 * two-pass viewZ mix broke the beauty buffer (cyan void) on three@0.187.
 */
export class ManOutline {
  enabled = true

  /** Kept for Environment API compat; ghosts are not in a separate scene. */
  readonly outlineScene = new THREE.Scene()

  private readonly root: THREE.Object3D
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly ghosts: THREE.Object3D[] = []
  private built = false
  private onEnabledChange: ((on: boolean) => void) | null = null

  constructor(manRoot: THREE.Object3D) {
    this.root = manRoot
    this.outlineScene.background = null
    this.material = createOutlineMaterial()
  }

  setOnEnabledChange(cb: ((on: boolean) => void) | null): void {
    this.onEnabledChange = cb
  }

  clear(): void {
    this.disposeGhosts()
  }

  rebuild(): void {
    this.disposeGhosts()
    if (!this.enabled) {
      this.built = false
      return
    }

    this.root.updateMatrixWorld(true)
    this.root.traverse((obj) => {
      const mesh = obj as THREE.SkinnedMesh
      if (!(mesh as THREE.Mesh).isMesh) return
      if (mesh.name === 'man-contact-shadow') return
      if (mesh.userData['manOutlineGhost']) return

      let ghost: THREE.Mesh | THREE.SkinnedMesh
      if (mesh.isSkinnedMesh && mesh.skeleton) {
        const skinned = new THREE.SkinnedMesh(mesh.geometry, this.material)
        skinned.bind(mesh.skeleton, mesh.bindMatrix)
        ghost = skinned
      } else {
        ghost = new THREE.Mesh(mesh.geometry, this.material)
      }

      ghost.name = `${mesh.name || 'man'}-outline`
      ghost.userData['manOutlineGhost'] = true
      ghost.frustumCulled = false
      ghost.castShadow = false
      ghost.receiveShadow = false
      ghost.renderOrder = 1000
      ghost.layers.set(0)

      ghost.position.copy(mesh.position)
      ghost.quaternion.copy(mesh.quaternion)
      ghost.scale.copy(mesh.scale)

      mesh.parent?.add(ghost)
      this.ghosts.push(ghost)
    })
    this.built = true
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (on) this.rebuild()
    else this.disposeGhosts()
    this.onEnabledChange?.(on)
  }

  sync(): void {
    if (!this.built || !this.enabled) return
  }

  dispose(): void {
    this.disposeGhosts()
    this.material.dispose()
    this.onEnabledChange = null
  }

  private disposeGhosts(): void {
    for (const ghost of this.ghosts) ghost.removeFromParent()
    this.ghosts.length = 0
    this.built = false
  }
}

function createOutlineMaterial(): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.GreaterDepth,
    side: THREE.FrontSide,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  })
  mat.toneMapped = false
  // Solid fill + crisp fresnel rim (no discard).
  mat.outputNode = Fn(() => {
    const nDotV = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
    const rim = float(1).sub(nDotV).smoothstep(0.25, 0.75)
    const rgb = mix(color(FILL_HEX), color(RIM_HEX), rim)
    const alpha = mix(float(FILL_ALPHA), float(RIM_ALPHA), rim)
    return vec4(rgb, alpha)
  })()
  return mat
}
