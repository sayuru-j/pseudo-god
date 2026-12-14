import * as THREE from 'three/webgpu'
import {
  Fn,
  color,
  float,
  mix,
  normalWorld,
  positionLocal,
  rotateUV,
  screenSize,
  screenUV,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
} from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createRng } from '../../worldgen'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

type ColorNode = THREE.Node<'color'>

/** Geometry is shared by every world: fixed seed, like folio's alea('foliage'). */
const GEOMETRY_SEED = 0xf011a6e

/**
 * Near-man fade: dither foliage within ~2 m of the camera→man line
 * (screen UV scaled by view height). Floor opacity ~35%.
 */
const FADE_NEAR_METRES = 0.45
const FADE_FAR_METRES = 2.0

interface FoliageMaterial {
  threshold: THREE.UniformNode<'float'>
  seeThroughPosition: THREE.UniformNode<'vec2'>
  seeThroughEdgeMin: THREE.UniformNode<'float'>
  seeThroughEdgeMax: THREE.UniformNode<'float'>
  shadowOffset: THREE.UniformNode<'float'>
  instance: MeshDefaultMaterial
}

/**
 * Port of folio Foliage.js: clouds of camera-facing alpha-tested planes
 * (one InstancedMesh, 80 planes per instance) coloured by two nodes.
 * `references` supply position (+ uniform scale) per cluster.
 */
export class Foliage {
  readonly ctx: EnvContext
  readonly colorANode: ColorNode
  readonly colorBNode: ColorNode
  /** When > 0, dither-fade clusters near the camera→man line (View toggle). */
  seeThroughMultiplier = 1
  private readonly seeThroughStrength = uniform(0)

  geometry!: THREE.BufferGeometry
  material!: FoliageMaterial
  mesh: THREE.InstancedMesh | null = null

  private seed: number
  private references: THREE.Object3D[]
  private readonly towardCamera = new THREE.Vector3()
  private readonly viewHeightHelper = new THREE.Vector3()
  private readonly onTick = (): void => this.update()

  constructor(
    ctx: EnvContext,
    references: THREE.Object3D[],
    colorANode: ColorNode,
    colorBNode: ColorNode,
    _seeThrough = false,
    seed = 1,
  ) {
    this.ctx = ctx
    this.references = references
    this.colorANode = colorANode
    this.colorBNode = colorBNode
    this.seed = seed

    this.setGeometry()
    this.setMaterial()
    this.setInstancedMesh()

    this.ctx.ticker.events.on('tick', this.onTick, 10)
    this.update()
  }

  /** Enable / disable near-man foliage fade (0 = off, 1 = full). */
  setNearManFade(on: boolean): void {
    this.seeThroughStrength.value = on ? 1 : 0
  }

  private setGeometry(): void {
    const rng = createRng(GEOMETRY_SEED)
    // Folio Foliage.js: 80 planes per cluster.
    const count = 80
    const planes: THREE.PlaneGeometry[] = []

    for (let i = 0; i < count; i++) {
      const plane = new THREE.PlaneGeometry(0.8, 0.8)

      // Position
      const spherical = new THREE.Spherical(
        1 - Math.pow(rng(), 3),
        Math.PI * 2 * rng(),
        Math.PI * rng(),
      )
      const position = new THREE.Vector3().setFromSpherical(spherical)

      plane.rotateZ(rng() * 9999)
      plane.rotateY(0)
      plane.translate(position.x, position.y, position.z)

      // Normal: pulled toward the cluster's outward direction
      const normal = position.clone().normalize()
      const normalArray = new Float32Array(12)
      const planePositions = plane.attributes['position']!
      for (let j = 0; j < 4; j++) {
        const j3 = j * 3
        const vertex = new THREE.Vector3(
          planePositions.getX(j),
          planePositions.getY(j),
          planePositions.getZ(j),
        )

        const mixedNormal = vertex.lerp(normal, 0.85)

        normalArray[j3] = mixedNormal.x
        normalArray[j3 + 1] = mixedNormal.y
        normalArray[j3 + 2] = mixedNormal.z
      }

      plane.setAttribute('normal', new THREE.BufferAttribute(normalArray, 3))

      planes.push(plane)
    }

    // Merge all planes
    const merged = mergeGeometries(planes)
    for (const plane of planes) plane.dispose()
    if (!merged) throw new Error('Foliage: failed to merge plane geometries')
    this.geometry = merged
  }

  private setMaterial(): void {
    const ctx = this.ctx

    const threshold = uniform(0.3)
    const seeThroughPosition = uniform(new THREE.Vector2())
    const seeThroughEdgeMin = uniform(0.11)
    const seeThroughEdgeMax = uniform(0.57)
    const shadowOffset = uniform(1)

    // Alpha
    const foliageAlpha = Fn(() => {
      const rotatedUv = rotateUV(
        uv(),
        ctx.wind.offsetNode(positionLocal.xz).length().mul(2.2),
        vec2(0.5),
      )

      return texture(ctx.foliageTexture, rotatedUv).r
    })

    // Always compile the near-man fade path; strength 0 keeps full opacity.
    // Within ~2 m of the camera→man line, opacity eases down to 35%.
    const alphaNode = Fn(() => {
      const foliageSDF = foliageAlpha()
      const toMan = screenUV.sub(seeThroughPosition).toVar()
      toMan.mulAssign(vec2(screenSize.x.div(screenSize.y), 1))
      const distanceFade = smoothstep(seeThroughEdgeMin, seeThroughEdgeMax, toMan.length())
      const cover = float(1).sub(distanceFade).mul(this.seeThroughStrength)
      const opacityMul = mix(float(1), float(0.35), cover)
      const alpha = foliageSDF.mul(opacityMul).toVar()
      // Scale the cut so faded leaves still pass alphaTest at 35%.
      alpha.subAssign(threshold.mul(float(1).sub(cover.mul(0.65))))
      return alpha
    })()

    // Exact folio Foliage.js colours — A/B only, no saturation boost.
    const colorNode = Fn(() => {
      const mixStrength = normalWorld.dot(ctx.lighting.directionUniform).smoothstep(0, 1)
      return mix(this.colorANode, this.colorBNode, mixStrength)
    })()

    const mat = new MeshDefaultMaterial(ctx, {
      colorNode,
      alphaNode,
      // Harder cut so near-transparent leaf edges never claim depth.
      alphaTest: 0.35,
      // Cards face the camera; DoubleSide covers backfaces when clusters overlap.
      side: THREE.DoubleSide,
      // Bounce off dark ground was washing foliage toward purple/mud.
      hasLightBounce: false,
      // Leaf cards must not occlude the man X-ray — only trunks/rocks/terrain.
      // Canopy shade / soft foliage must not turn the rim on.
      depthWrite: false,
    })
    mat.emissiveNode = color(0x000000)

    // Instancing is applied by InstancedMesh + the node material.
    mat.positionNode = Fn(() => positionLocal)()

    // Received shadow position
    mat.receivedShadowPositionNode = positionLocal.add(
      ctx.lighting.directionUniform.mul(shadowOffset),
    )

    // Shadow pass: hard SDF cut so soft leaf blobs cast crisp silhouettes.
    mat.maskShadowNode = texture(ctx.foliageTexture).r.greaterThan(0.5)

    this.material = {
      threshold,
      seeThroughPosition,
      seeThroughEdgeMin,
      seeThroughEdgeMax,
      shadowOffset,
      instance: mat,
    }
  }

  private setInstancedMesh(): void {
    this.mesh?.removeFromParent()
    this.mesh?.dispose()
    this.mesh = null

    // A zero-sized instance buffer is invalid on WebGPU: draw nothing instead.
    const references = this.references
    if (!references.length) return

    const mesh = new THREE.InstancedMesh(this.geometry, this.material.instance, references.length)
    mesh.receiveShadow = true
    mesh.castShadow = true
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)

    // Rotate randomly but always facing the camera default angle
    this.ctx.camera.updateWorldMatrix(true, false)
    this.ctx.camera.getWorldDirection(this.towardCamera).negate()
    const rng = createRng(this.seed ^ 0xf01a6e)
    const object = new THREE.Object3D()

    for (let i = 0; i < references.length; i++) {
      const reference = references[i]!
      const size = reference.scale.x

      const angle = Math.PI * 2 * rng()
      object.position.set(0, 0, 0)
      object.up.set(Math.sin(angle), Math.cos(angle), 0)
      object.lookAt(this.towardCamera)

      object.position.copy(reference.position)
      object.scale.setScalar(size)
      object.updateMatrix()

      mesh.setMatrixAt(i, object.matrix)
    }

    mesh.instanceMatrix.needsUpdate = true
    this.ctx.scene.add(mesh)
    this.mesh = mesh
  }

  /** Swap the cluster list; geometry and material (shader) are reused. */
  setReferences(references: THREE.Object3D[], seed?: number): void {
    this.references = references
    if (seed !== undefined) this.seed = seed
    this.setInstancedMesh()
  }

  /** Visible world height at the man, used to scale the see-through radius. */
  private viewHeightWorld(): number {
    const camera = this.ctx.camera
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const ortho = camera as THREE.OrthographicCamera
      return Math.abs(ortho.top - ortho.bottom) / Math.max(1e-4, ortho.zoom)
    }
    const perspective = camera as THREE.PerspectiveCamera
    const distance = this.viewHeightHelper.copy(this.ctx.manWorld).distanceTo(camera.position)
    return 2 * Math.tan(THREE.MathUtils.degToRad((perspective.fov || 50) * 0.5)) * distance
  }

  update(): void {
    this.material.seeThroughPosition.value.copy(this.ctx.manScreen)

    const height = Math.max(1e-3, this.viewHeightWorld())
    const mult = this.seeThroughMultiplier
    this.material.seeThroughEdgeMin.value = (FADE_NEAR_METRES / height) * mult
    this.material.seeThroughEdgeMax.value = (FADE_FAR_METRES / height) * mult
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.mesh?.removeFromParent()
    this.mesh?.dispose()
    this.mesh = null
    this.geometry.dispose()
    this.material.instance.dispose()
  }
}
