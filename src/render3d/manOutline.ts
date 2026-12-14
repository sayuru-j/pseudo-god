import * as THREE from 'three/webgpu'
import {
  Fn,
  cameraPosition,
  color,
  float,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalLocal,
  positionLocal,
  time,
  vec4,
} from 'three/tsl'
import { Palette } from './palette'

/** Dim shadow body inside the line (cool purple-grey, `Palette.rockDark`). */
const FILL_HEX = Palette.rockDark
const FILL_ALPHA = 0.28
/** Light line around the hidden silhouette. */
const HULL_HEX = '#fff2e8'
/** Hull thickness along the vertex normal (world metres). */
const HULL_OFFSET_M = 0.018
/** Hull alpha pulses between these on a `HULL_PULSE_S` sine. */
const HULL_ALPHA_MIN = 0.75
const HULL_ALPHA_MAX = 1
const HULL_PULSE_S = 1.6
/**
 * Fill and hull are pulled this far towards the camera (along the view ray,
 * so the silhouette does not move). An occluder has to be at least this far
 * in front of him to count: soles sunk in the ground and the hull skirt
 * under his feet do not.
 */
const GHOST_PULL_M = 0.15

/**
 * Draw order. Fill and the real man are opaque-list (after every scenery
 * depth writer, which all sit at renderOrder ≤ 2); mask and hull are
 * transparent-list, so they follow the whole opaque list.
 */
const ORDER_FILL = 1000
const ORDER_MAN = 1000.5
const ORDER_MASK = 1000.75
const ORDER_HULL = 1001

const DEBUG_FILL_HEX = '#ff00ff'
const DEBUG_FILL_ALPHA = 0.6
const DEBUG_HULL_HEX = '#ffe600'
const DEBUG_HULL_ALPHA = 0.35

/** `?debugOutline=1` — no depth test: magenta body + yellow hull halo, to verify binding. */
function debugOutlineEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugOutline') === '1'
  } catch {
    return false
  }
}

/**
 * In-scene occlusion X-ray for the man: a light line around a dim shadow body
 * wherever a solid occluder hides him.
 *
 * Three ghost layers per source mesh, all sharing its skeleton (or local
 * transform), all GreaterDepth so they only pass behind closer depth
 * (foliage alphaTest 0.35, trunks, rocks, terrain). Grass and the
 * contact-shadow blob keep depthWrite false and never trigger this.
 *
 * The man must never count as his own occluder (an arm in front of the
 * chest, a hem over the shorts), so the order is:
 *
 * 1. fill (1000)    — FrontSide body, flat dim colour. Drawn BEFORE the real
 *    man, so the depth buffer holds scenery only: it passes behind a tree,
 *    never behind another part of him.
 * 2. real man (1000.5) — his meshes are moved to the end of the opaque list.
 * 3. mask (1000.75) — after the man has already been drawn. Writes the far
 *    plane over his whole silhouette and leaves the colour buffer alone, so
 *    his own body (an arm over the chest, a hem over the shorts) is no longer
 *    "something in front". Pixels outside the silhouette keep the tree's depth.
 * 4. hull (1001)    — BackSide body inflated along the normal. GreaterDepth
 *    now fails inside him and passes only on the ring, where a tree or rock
 *    is still the closer depth.
 */
export class ManOutline {
  enabled = true

  private readonly root: THREE.Object3D
  private readonly debug = debugOutlineEnabled()
  private readonly fillMaterial: THREE.MeshBasicNodeMaterial
  private readonly hullMaterial: THREE.MeshBasicNodeMaterial
  /** Null in debug mode (nothing is depth tested there). */
  private readonly maskMaterial: THREE.MeshBasicNodeMaterial | null
  private readonly ghosts: THREE.Object3D[] = []
  /** Real man meshes moved behind the fill -> their original renderOrder. */
  private readonly sourceOrders = new Map<THREE.Object3D, number>()
  /** Source geometry -> clone with position-welded normals (crack-free hull). */
  private readonly hullGeometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()

  constructor(manRoot: THREE.Object3D) {
    this.root = manRoot
    this.fillMaterial = createFillMaterial(this.debug)
    this.hullMaterial = createHullMaterial(this.debug)
    this.maskMaterial = this.debug ? null : createMaskMaterial()
    if (this.debug) {
      console.info(
        '[render3d] manOutline debug mode (?debugOutline=1): magenta body + yellow hull, depthTest off',
      )
    }
  }

  /** Drop ghost meshes (call before clearing the man visual tree). */
  clear(): void {
    this.disposeGhosts()
    this.disposeHullGeometries()
  }

  /** Rebuild ghosts after the man visual is swapped (GLB / low-poly). */
  rebuild(): void {
    this.disposeGhosts()
    if (!this.enabled) return

    const sources: THREE.Mesh[] = []
    this.root.updateMatrixWorld(true)
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return
      if (mesh.name === 'man-contact-shadow') return
      if (mesh.userData['manOutlineGhost']) return
      sources.push(mesh)
    })

    const live = new Set<THREE.BufferGeometry>()
    for (const mesh of sources) {
      live.add(mesh.geometry)
      if (!this.debug) {
        // Fill has to see scenery depth only, so the man draws after it.
        this.sourceOrders.set(mesh, mesh.renderOrder)
        mesh.renderOrder = ORDER_MAN
      }
      this.addGhost(mesh, mesh.geometry, this.fillMaterial, ORDER_FILL, 'fill')
      if (this.maskMaterial) {
        this.addGhost(mesh, mesh.geometry, this.maskMaterial, ORDER_MASK, 'mask')
      }
      this.addGhost(mesh, this.hullGeometryFor(mesh.geometry), this.hullMaterial, ORDER_HULL, 'hull')
    }
    for (const [source, hull] of this.hullGeometries) {
      if (live.has(source)) continue
      hull.dispose()
      this.hullGeometries.delete(source)
    }

    if (import.meta.env.DEV) {
      console.info(
        `[render3d] manOutline ghosts ×${this.ghosts.length} (${sources.length} meshes)${this.debug ? ' (debug)' : ''}`,
      )
    }
  }

  /** "Show man when hidden": adds / removes fill, mask and hull together. */
  setEnabled(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (on) this.rebuild()
    else this.disposeGhosts()
  }

  dispose(): void {
    this.disposeGhosts()
    this.disposeHullGeometries()
    this.fillMaterial.dispose()
    this.hullMaterial.dispose()
    this.maskMaterial?.dispose()
  }

  /** One ghost layer locked to `source`: same skeleton, parent and local transform. */
  private addGhost(
    source: THREE.Mesh,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    renderOrder: number,
    layer: string,
  ): void {
    let ghost: THREE.Mesh
    const skinnedSource = source as THREE.SkinnedMesh
    if (skinnedSource.isSkinnedMesh && skinnedSource.skeleton) {
      const skinned = new THREE.SkinnedMesh(geometry, material)
      skinned.bindMode = skinnedSource.bindMode
      skinned.bind(skinnedSource.skeleton, skinnedSource.bindMatrix)
      ghost = skinned
    } else {
      ghost = new THREE.Mesh(geometry, material)
    }
    if (source.morphTargetInfluences) {
      ghost.morphTargetInfluences = source.morphTargetInfluences
      ghost.morphTargetDictionary = source.morphTargetDictionary
    }

    ghost.name = `${source.name || 'man'}-outline-${layer}`
    ghost.userData['manOutlineGhost'] = true
    ghost.frustumCulled = false
    ghost.castShadow = false
    ghost.receiveShadow = false
    ghost.renderOrder = renderOrder

    // Same parent + local transform as the source so pose stays locked.
    ghost.position.copy(source.position)
    ghost.quaternion.copy(source.quaternion)
    ghost.scale.copy(source.scale)

    source.parent?.add(ghost)
    this.ghosts.push(ghost)
  }

  private hullGeometryFor(source: THREE.BufferGeometry): THREE.BufferGeometry {
    let hull = this.hullGeometries.get(source)
    if (!hull) {
      hull = createHullGeometry(source)
      this.hullGeometries.set(source, hull)
    }
    return hull
  }

  private disposeGhosts(): void {
    for (const ghost of this.ghosts) ghost.removeFromParent()
    this.ghosts.length = 0
    for (const [mesh, order] of this.sourceOrders) mesh.renderOrder = order
    this.sourceOrders.clear()
  }

  private disposeHullGeometries(): void {
    for (const hull of this.hullGeometries.values()) hull.dispose()
    this.hullGeometries.clear()
  }
}

/**
 * Clone of `source` whose normals are averaged across every vertex sharing a
 * position. Hard edges and UV seams duplicate vertices with different
 * normals; pushing those apart would crack the hull open along the edge.
 */
function createHullGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = source.clone()
  const position = geometry.getAttribute('position')
  if (!position) return geometry
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  const normal = geometry.getAttribute('normal')

  geometry.computeBoundingBox()
  const size = geometry.boundingBox?.getSize(new THREE.Vector3()).length() ?? 1
  const cell = Math.max(size * 1e-5, 1e-9)

  const count = position.count
  const sums = new Map<string, [number, number, number]>()
  const keys = new Array<string>(count)
  for (let i = 0; i < count; i++) {
    const key = `${Math.round(position.getX(i) / cell)},${Math.round(position.getY(i) / cell)},${Math.round(position.getZ(i) / cell)}`
    keys[i] = key
    const sum = sums.get(key)
    if (sum) {
      sum[0] += normal.getX(i)
      sum[1] += normal.getY(i)
      sum[2] += normal.getZ(i)
    } else {
      sums.set(key, [normal.getX(i), normal.getY(i), normal.getZ(i)])
    }
  }

  const welded = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const sum = sums.get(keys[i]!)!
    const len = Math.hypot(sum[0], sum[1], sum[2])
    if (len > 1e-6) {
      welded[i * 3] = sum[0] / len
      welded[i * 3 + 1] = sum[1] / len
      welded[i * 3 + 2] = sum[2] / len
    } else {
      // Opposing normals cancelled out: keep the vertex's own.
      welded[i * 3] = normal.getX(i)
      welded[i * 3 + 1] = normal.getY(i)
      welded[i * 3 + 2] = normal.getZ(i)
    }
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(welded, 3))
  return geometry
}

/**
 * Local position moved in world space: `normalOffset` metres along the
 * normal, then `rayOffset` metres along the camera ray (positive = away).
 *
 * NodeMaterial.setupPosition runs skinning before `positionNode`, so
 * `positionLocal` / `normalLocal` here are already posed — the offsets ride
 * the animation. Moving along the camera ray changes depth only, never the
 * silhouette.
 */
function offsetPosition(normalOffset: number, rayOffset: number) {
  return Fn(() => {
    const world = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz.toVar()
    if (normalOffset !== 0) {
      const normalWorld = modelWorldMatrix.mul(vec4(normalLocal, 0)).xyz.normalize()
      world.addAssign(normalWorld.mul(normalOffset))
    }
    if (rayOffset !== 0) {
      world.addAssign(world.sub(cameraPosition).normalize().mul(rayOffset))
    }
    return modelWorldMatrixInverse.mul(vec4(world, 1)).xyz
  })()
}

/**
 * Dim body. Opaque-list (so it can draw before the real man) with explicit
 * alpha blending; depth test unchanged from the working occlusion pass.
 */
function createFillMaterial(debug: boolean): THREE.MeshBasicNodeMaterial {
  if (debug) {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
      fog: false,
    })
    mat.toneMapped = false
    mat.outputNode = Fn(() => vec4(color(DEBUG_FILL_HEX), float(DEBUG_FILL_ALPHA)))()
    return mat
  }

  const mat = new THREE.MeshBasicNodeMaterial({
    // false = opaque render list. Blending still applies because it is not
    // NormalBlending (three skips blending only for opaque NormalBlending).
    transparent: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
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
  mat.positionNode = offsetPosition(0, -GHOST_PULL_M)
  // Flat #7c7691 @ 0.28, no rim. Values stay ≤ 1 (no bloom).
  mat.outputNode = Fn(() => vec4(color(FILL_HEX), float(FILL_ALPHA)))()
  return mat
}

/**
 * After the man is drawn, stamp the far plane over every pixel of his
 * silhouette. Colour is left untouched (src 0 + dst 1). The hull then fails
 * GreaterDepth inside the body and can only survive outside it.
 *
 * A GreaterDepth mask can't do this: it sits on the same surface as the man,
 * so the test ties and nothing is written, and his back faces still pass.
 */
function createMaskMaterial(): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
    side: THREE.DoubleSide,
    fog: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.OneFactor,
  })
  mat.forceSinglePass = true
  mat.toneMapped = false
  // Window depth 1 = far plane (reversed depth is off). Farther than any hull fragment.
  mat.depthNode = float(1)
  mat.outputNode = Fn(() => vec4(float(0), float(0), float(0), float(0)))()
  return mat
}

/** Inverted hull: the line. */
function createHullMaterial(debug: boolean): THREE.MeshBasicNodeMaterial {
  if (debug) {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.BackSide,
      fog: false,
    })
    mat.toneMapped = false
    mat.positionNode = offsetPosition(HULL_OFFSET_M, 0)
    mat.outputNode = Fn(() => vec4(color(DEBUG_HULL_HEX), float(DEBUG_HULL_ALPHA)))()
    return mat
  }

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.GreaterDepth,
    side: THREE.BackSide,
    fog: false,
    // Bias the ring closer so the ground under his soles does not count.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  })
  mat.toneMapped = false
  mat.positionNode = offsetPosition(HULL_OFFSET_M, -GHOST_PULL_M)
  // #fff2e8, alpha 0.75–1.0 on a 1.6 s sine. Values stay ≤ 1 (no bloom).
  mat.outputNode = Fn(() => {
    const wave = time.mul((Math.PI * 2) / HULL_PULSE_S).sin().mul(0.5).add(0.5)
    const alpha = float(HULL_ALPHA_MIN).add(wave.mul(HULL_ALPHA_MAX - HULL_ALPHA_MIN))
    return vec4(color(HULL_HEX), alpha)
  })()
  return mat
}
