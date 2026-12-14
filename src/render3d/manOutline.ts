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
const DEBUG_HEX = '#ff00ff'
const DEBUG_ALPHA = 0.6

/** `?debugOutline=1` — magenta overlay, no depth test, to verify ghost binding. */
function debugOutlineEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugOutline') === '1'
  } catch {
    return false
  }
}

/**
 * In-scene occlusion X-ray for the man.
 *
 * Ghost meshes share each source's skeleton (or local transform) and use
 * GreaterDepth so they only draw where solid occluders already wrote closer
 * depth (foliage alphaTest 0.35, trunks, rocks, terrain). Grass and the
 * contact-shadow blob keep depthWrite false and never trigger this.
 */
export class ManOutline {
  enabled = true

  private readonly root: THREE.Object3D
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly ghosts: THREE.Object3D[] = []
  private readonly debug = debugOutlineEnabled()

  constructor(manRoot: THREE.Object3D) {
    this.root = manRoot
    this.material = createOutlineMaterial(this.debug)
    if (this.debug) {
      console.info('[render3d] manOutline debug mode (?debugOutline=1): magenta, depthTest off')
    }
  }

  /** Drop ghost meshes (call before clearing the man visual tree). */
  clear(): void {
    this.disposeGhosts()
  }

  /** Rebuild ghosts after the man visual is swapped (GLB / low-poly). */
  rebuild(): void {
    this.disposeGhosts()
    if (!this.enabled) return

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

      // Same parent + local transform as the source so pose stays locked.
      ghost.position.copy(mesh.position)
      ghost.quaternion.copy(mesh.quaternion)
      ghost.scale.copy(mesh.scale)

      mesh.parent?.add(ghost)
      this.ghosts.push(ghost)
    })
    if (import.meta.env.DEV) {
      console.info(
        `[render3d] manOutline ghosts ×${this.ghosts.length}${this.debug ? ' (debug)' : ''}`,
      )
    }
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (on) this.rebuild()
    else this.disposeGhosts()
  }

  dispose(): void {
    this.disposeGhosts()
    this.material.dispose()
  }

  private disposeGhosts(): void {
    for (const ghost of this.ghosts) ghost.removeFromParent()
    this.ghosts.length = 0
  }
}

function createOutlineMaterial(debug: boolean): THREE.MeshBasicNodeMaterial {
  if (debug) {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
      fog: false,
    })
    mat.toneMapped = false
    mat.outputNode = Fn(() => vec4(color(DEBUG_HEX), float(DEBUG_ALPHA)))()
    return mat
  }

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
  // Fill #c8c2c1 @ 0.40 + rim #fff2e8 up to 0.95. Values stay ≤ 1 (no bloom).
  mat.outputNode = Fn(() => {
    const nDotV = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
    const rim = float(1).sub(nDotV).smoothstep(0.25, 0.75)
    const rgb = mix(color(FILL_HEX), color(RIM_HEX), rim)
    const alpha = mix(float(FILL_ALPHA), float(RIM_ALPHA), rim)
    return vec4(rgb, alpha)
  })()
  return mat
}
