import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  color,
  float,
  normalView,
  positionViewDirection,
  pow,
  vec4,
} from 'three/tsl'

/** Soft rim only (kept under bloom threshold 1). No soft fill — that read as a highlight blob. */
const RIM_HEX = '#fff2e8'
const RIM_ALPHA = 0.85

/**
 * Occlusion X-ray for the man: duplicate meshes sharing the same skeleton,
 * drawn only where solid scene depth is already closer (trunks / rocks / terrain).
 *
 * Foliage and grass do not write depth, so canopy shade / tree *shadows* never
 * turn this on — the man must be geometrically behind something solid.
 * Visible parts keep the normal lit material (GreaterDepth fails there).
 */
export class ManOutline {
  enabled = true

  private readonly root: THREE.Object3D
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly ghosts: THREE.Object3D[] = []
  private built = false

  constructor(manRoot: THREE.Object3D) {
    this.root = manRoot
    this.material = createOutlineMaterial()
  }

  /** Drop ghost meshes (call before clearing the man visual tree). */
  clear(): void {
    this.disposeGhosts()
  }

  /** Rebuild ghost meshes after the man visual is swapped (GLB / low-poly). */
  rebuild(): void {
    this.disposeGhosts()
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
      ghost.renderOrder = 50
      ghost.layers.set(0)

      // Same local transform as the source so non-skinned limbs stay locked.
      ghost.position.copy(mesh.position)
      ghost.quaternion.copy(mesh.quaternion)
      ghost.scale.copy(mesh.scale)

      mesh.parent?.add(ghost)
      this.ghosts.push(ghost)
    })
    this.built = true
    this.applyVisibility()
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    this.applyVisibility()
  }

  /** Keep non-skinned ghosts aligned if parents animate (low-poly limbs). */
  sync(): void {
    if (!this.built || !this.enabled) return
  }

  dispose(): void {
    this.disposeGhosts()
    this.material.dispose()
  }

  private applyVisibility(): void {
    for (const ghost of this.ghosts) ghost.visible = this.enabled
  }

  private disposeGhosts(): void {
    for (const ghost of this.ghosts) {
      ghost.removeFromParent()
    }
    this.ghosts.length = 0
    this.built = false
  }
}

function createOutlineMaterial(): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    // Strictly behind solid depth — never on the visible lit man, never from shadows.
    depthFunc: THREE.GreaterDepth,
    side: THREE.DoubleSide,
    fog: false,
  })
  // Thin fresnel rim only (no inner fill) so open ground / shade never reads as a glow.
  mat.outputNode = Fn(() => {
    const nDotV = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
    const rim = pow(float(1).sub(nDotV), float(3.2))
    const rimMask = rim.smoothstep(0.35, 0.85)
    const rgb = color(RIM_HEX)
    const alpha = rimMask.mul(RIM_ALPHA)
    // Discard the flat face fill so only the silhouette edge draws.
    rimMask.lessThan(0.02).discard()
    return vec4(rgb, alpha)
  })()
  return mat
}
