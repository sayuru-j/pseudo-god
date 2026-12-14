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

interface GhostPair {
  source: THREE.Mesh | THREE.SkinnedMesh
  ghost: THREE.Mesh | THREE.SkinnedMesh
}

/**
 * Occlusion X-ray for the man.
 *
 * Ghost meshes live in a dedicated `outlineScene` (not the main beauty pass),
 * share the man's skeleton / local transforms, and are composited after DOF +
 * bloom where their viewZ is farther than the scene by ≥ 0.05 m. Visible body
 * fails that test; foliage / trunks / rocks pass. Grass does not write depth,
 * so blades never trigger the rim.
 */
export class ManOutline {
  enabled = true

  /** Separate scene for the post outline pass (no fog / background). */
  readonly outlineScene = new THREE.Scene()

  private readonly root: THREE.Object3D
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly pairs: GhostPair[] = []
  private built = false
  private onEnabledChange: ((on: boolean) => void) | null = null

  constructor(manRoot: THREE.Object3D) {
    this.root = manRoot
    this.outlineScene.background = null
    this.material = createOutlineMaterial()
  }

  /** Environment rebuilds the post graph when the toggle flips. */
  setOnEnabledChange(cb: ((on: boolean) => void) | null): void {
    this.onEnabledChange = cb
  }

  /** Drop ghost meshes (call before clearing the man visual tree). */
  clear(): void {
    this.disposeGhosts()
  }

  /** Rebuild ghost meshes after the man visual is swapped (GLB / low-poly). */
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
      ghost.matrixAutoUpdate = false

      this.outlineScene.add(ghost)
      this.pairs.push({ source: mesh, ghost })
    })
    this.built = true
    this.sync()
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (on) this.rebuild()
    else this.disposeGhosts()
    this.onEnabledChange?.(on)
  }

  /**
   * Copy source world matrices onto ghosts so skinned / low-poly limbs stay
   * locked to the man without living in the beauty scene.
   */
  sync(): void {
    if (!this.built || !this.enabled) return
    for (const { source, ghost } of this.pairs) {
      source.updateWorldMatrix(true, false)
      ghost.matrix.copy(source.matrix)
      ghost.matrixWorld.copy(source.matrixWorld)
    }
  }

  dispose(): void {
    this.disposeGhosts()
    this.material.dispose()
    this.onEnabledChange = null
  }

  private disposeGhosts(): void {
    for (const { ghost } of this.pairs) {
      ghost.removeFromParent()
    }
    this.pairs.length = 0
    this.built = false
  }
}

function createOutlineMaterial(): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: true,
    side: THREE.FrontSide,
    fog: false,
  })
  mat.toneMapped = false
  // Solid fill + crisp fresnel rim (no discard). Composited after DOF/bloom.
  mat.outputNode = Fn(() => {
    const nDotV = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
    const rim = float(1).sub(nDotV).smoothstep(0.25, 0.75)
    const rgb = mix(color(FILL_HEX), color(RIM_HEX), rim)
    const alpha = mix(float(FILL_ALPHA), float(RIM_ALPHA), rim)
    return vec4(rgb, alpha)
  })()
  return mat
}
