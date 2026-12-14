import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  attribute,
  color,
  cross,
  float,
  positionGeometry,
  positionWorld,
  rotateUV,
  texture,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
} from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

const SUBDIVISIONS: Record<EnvQuality, number> = { low: 64, high: 128 }
/** Snow RT value (-1..1.5) -> world height above the ground. */
const SNOW_SCALE = 0.25
/** Seconds of snowfall to reach full cover / seconds of melt to clear it. */
const ACCUMULATE_SECONDS = 45
const MELT_SECONDS = 20

const remapClamp = (v: number, a: number, b: number, c: number, d: number): number =>
  c + (d - c) * Math.min(1, Math.max(0, (v - a) / (b - a)))

/**
 * Port of folio Snow.js: a snow carpet built from a grid of quads whose
 * heights come from a small baked elevation render target (noise, the man's
 * footprints, no snow over water). The mesh and the RT pass only run while
 * there is cover; `strength` stays 0 unless `setSnowing(true)` is called, so
 * the default cost is zero.
 *
 * Adapted to our heightfield: the quads sit on `terrain.elevationNode` plus a
 * short snow depth instead of a flat floor, and vehicle wheel tracks are
 * replaced by the man's foot track (`ctx.tracks`). Weather values and the
 * achievement hook are dropped (no sim state).
 */
export class Snow {
  subdivisions: number
  size: number
  subdivisionSize: number

  /** 0..1 accumulated cover. Stays 0 unless snowing. */
  strength = 0
  private snowing = false

  readonly roundedPosition = uniform(new THREE.Vector2())
  readonly sizeUniform = uniform(1)
  readonly subdivisionSizeUniform = uniform(1)
  readonly elevation = uniform(-1)
  readonly noiseMultiplier = uniform(1)
  readonly noise1Frequency = uniform(0.1)
  readonly noise2Frequency = uniform(0.07)
  readonly waterDropEdgeLow = uniform(0.185)
  readonly waterDropEdgeHigh = uniform(0.235)
  readonly waterDropAmplitude = uniform(0.25)
  readonly fadeEdgeLow = uniform(0.022)
  readonly fadeEdgeHigh = uniform(0.5)
  readonly normalNeighbourShift = uniform(0.2)
  readonly focus = uniform(new THREE.Vector2())
  readonly glitterVariation = uniform(0)
  readonly glitterScarcity = uniform(1000)
  readonly glitterIntensity = uniform(1.5)
  readonly glitterPerlinFrequency = uniform(0.05)
  readonly glitterHashFrequency = uniform(0.2)

  mesh: THREE.Mesh | null = null
  material: MeshDefaultMaterial | null = null
  geometry: THREE.BufferGeometry | null = null

  private renderTarget: THREE.RenderTarget | null = null
  private quadMesh: THREE.QuadMesh | null = null
  private quadMaterial: THREE.MeshBasicNodeMaterial | null = null
  private builtRadius = 0
  private builtQuality: EnvQuality
  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext) {
    this.ctx = ctx
    this.builtQuality = ctx.quality
    this.subdivisions = SUBDIVISIONS[ctx.quality]
    this.size = ctx.viewRadius * 2
    this.subdivisionSize = this.size / this.subdivisions
    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  /** Optional weather flag; cover builds while true and melts when false. */
  setSnowing(snowing: boolean): void {
    this.snowing = snowing
  }

  /** 0..1 smoothed snow cover (for particle systems that want to follow it). */
  get cover(): number {
    return this.strength
  }

  setQuality(quality: EnvQuality): void {
    if (quality === this.builtQuality) return
    this.builtQuality = quality
    this.teardown()
  }

  private build(): void {
    const ctx = this.ctx
    const terrain = ctx.terrain
    const tracks = ctx.tracks

    this.subdivisions = SUBDIVISIONS[this.builtQuality]
    this.size = ctx.viewRadius * 2
    this.builtRadius = ctx.viewRadius
    this.subdivisionSize = this.size / this.subdivisions
    this.sizeUniform.value = this.size
    this.subdivisionSizeUniform.value = this.subdivisionSize

    // Relative snow elevation (before scaling), baked around the focus.
    const elevationNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const elevation = this.elevation.toVar()

      const terrainData = terrain.terrainNode(position)

      const noise1 = texture(ctx.noises.perlin, position.mul(this.noise1Frequency)).r
      const noise2 = texture(ctx.noises.perlin, position.mul(this.noise2Frequency)).r
      elevation.addAssign(noise1.mul(noise2).smoothstep(0, 1).mul(this.noiseMultiplier))

      // Footprints: the man's track digs the cover down to the ground
      if (tracks) {
        const tracksHeight = texture(tracks.renderTarget.texture, tracks.worldToUv(position)).r.oneMinus()
        elevation.mulAssign(tracksHeight)
      }

      // No cover over water
      elevation.addAssign(terrainData.b.remap(0, 1, 0, -2))
      return elevation
    })

    // Elevation render target
    const textureSize = this.subdivisions + 1
    const quadMaterial = new THREE.MeshBasicNodeMaterial({ wireframe: false })
    quadMaterial.outputNode = Fn(() => {
      const position = uv().sub(0.5).mul(this.sizeUniform.add(this.subdivisionSizeUniform)).add(this.roundedPosition)
      return vec4(elevationNode(position as unknown as THREE.Node<'vec2'>), 0, 0, 1)
    })()
    this.quadMaterial = quadMaterial
    this.renderTarget = new THREE.RenderTarget(textureSize, textureSize, {
      depthBuffer: false,
      type: THREE.HalfFloatType,
      format: THREE.RedFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    })
    this.quadMesh = new THREE.QuadMesh(quadMaterial)
    const snowTexture = this.renderTarget.texture

    // Geometry: `subdivisions²` quads (6 vertices each) with a pivot attribute.
    const subs = this.subdivisions
    const positionArray = new Float32Array(subs * subs * 3 * 3 * 2)
    const pivotArray = new Float32Array(subs * subs * 2 * 3 * 2)
    const half = this.subdivisionSize * 0.5
    const quad = [
      half, -half,
      -half, -half,
      -half, half,
      -half, half,
      half, half,
      half, -half,
    ]
    let i = 0
    for (let xIndex = 0; xIndex < subs; xIndex++) {
      for (let zIndex = 0; zIndex < subs; zIndex++) {
        const iPosition = i * 3 * 3 * 2
        const iPivot = i * 2 * 3 * 2
        const pivotX = (xIndex / (subs - 1) - 0.5) * (this.size - this.subdivisionSize)
        const pivotZ = (zIndex / (subs - 1) - 0.5) * (this.size - this.subdivisionSize)
        for (let v = 0; v < 6; v++) {
          positionArray[iPosition + v * 3] = pivotX + quad[v * 2]!
          positionArray[iPosition + v * 3 + 1] = 0
          positionArray[iPosition + v * 3 + 2] = pivotZ + quad[v * 2 + 1]!
          pivotArray[iPivot + v * 2] = pivotX
          pivotArray[iPivot + v * 2 + 1] = pivotZ
        }
        i++
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positionArray, 3))
    geometry.setAttribute('pivot', new THREE.BufferAttribute(pivotArray, 2))
    this.geometry = geometry

    // Material
    const deltaY = varying(float())
    const edgeFade = varying(float())
    const computeNormal = varying(vec3())
    const pivot = attribute('pivot', 'vec2')
    const flipRotation = Math.PI * 0.5

    const snowDepth = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const newUv = position.sub(this.roundedPosition).div(this.sizeUniform).add(0.5)
      return texture(snowTexture, newUv).r
    })
    const elevationFromTexture = Fn(([position]: [THREE.Node<'vec2'>]) => {
      return terrain.elevationNode(position).add(snowDepth(position).mul(SNOW_SCALE))
    })

    const material = new MeshDefaultMaterial(ctx, {
      colorNode: color(Palette.foam),
      normalNode: computeNormal,
      alphaNode: deltaY.smoothstep(this.fadeEdgeLow, this.fadeEdgeHigh).mul(edgeFade),
      transparent: true,
      alphaTest: 0.1,
    })
    this.material = material

    material.positionNode = Fn(() => {
      // Offset position
      const newPosition = positionGeometry.toVar()
      newPosition.x.addAssign(this.roundedPosition.x)
      newPosition.z.addAssign(this.roundedPosition.y)

      // Rotate quad so the diagonal follows the surface
      const pivotCenter = vec3(pivot.x, 0, pivot.y).toVar()
      pivotCenter.x.addAssign(this.roundedPosition.x)
      pivotCenter.z.addAssign(this.roundedPosition.y)

      const cornerA = pivotCenter.add(vec3(this.subdivisionSizeUniform.negate(), 0, this.subdivisionSizeUniform.negate())).toVar()
      const cornerB = pivotCenter.add(vec3(this.subdivisionSizeUniform, 0, this.subdivisionSizeUniform.negate())).toVar()
      const cornerC = pivotCenter.add(vec3(this.subdivisionSizeUniform, 0, this.subdivisionSizeUniform)).toVar()
      const cornerD = pivotCenter.add(vec3(this.subdivisionSizeUniform.negate(), 0, this.subdivisionSizeUniform)).toVar()

      pivotCenter.y.assign(elevationFromTexture(pivotCenter.xz))
      cornerA.y.assign(elevationFromTexture(cornerA.xz).sub(pivotCenter.y))
      cornerB.y.assign(elevationFromTexture(cornerB.xz).sub(pivotCenter.y))
      cornerC.y.assign(elevationFromTexture(cornerC.xz).sub(pivotCenter.y))
      cornerD.y.assign(elevationFromTexture(cornerD.xz).sub(pivotCenter.y))

      const acDelta = cornerA.y.sub(cornerC.y).abs()
      const bdDelta = cornerB.y.sub(cornerD.y).abs()

      const rotation = float(0).toVar()
      If(acDelta.lessThan(bdDelta), () => {
        rotation.assign(flipRotation)
      })

      newPosition.xz.assign(rotateUV(newPosition.xz, rotation, pivotCenter.xz))

      // Position / normal
      const positionA = newPosition
      const positionB = positionA.add(vec3(this.normalNeighbourShift, 0, 0)).toVar()
      const positionC = positionA.add(vec3(0, 0, this.normalNeighbourShift.negate())).toVar()

      positionA.y.assign(elevationFromTexture(positionA.xz))
      positionB.y.assign(elevationFromTexture(positionB.xz))
      positionC.y.assign(elevationFromTexture(positionC.xz))

      const terrainData = terrain.terrainNode(positionA.xz)
      const depth = snowDepth(positionA.xz)

      // World-space normal from three neighbouring heights
      const newNormal = cross(positionA.sub(positionB), positionA.sub(positionC)).normalize()
      computeNormal.assign(newNormal)

      // Push down further in water (after the normal)
      const waterDrop = terrainData.b.remapClamp(
        this.waterDropEdgeLow,
        this.waterDropEdgeHigh,
        0,
        this.waterDropAmplitude.negate(),
      )
      positionA.y.addAssign(waterDrop)

      // Snow depth over the ground (alpha fades the thin edges away)
      deltaY.assign(depth.add(waterDrop.mul(4)))

      // Fade out at the edge of the carpet
      const edgeDistance = positionA.xz.sub(this.focus).length()
      edgeFade.assign(edgeDistance.remapClamp(this.sizeUniform.mul(0.4), this.sizeUniform.mul(0.5), 1, 0))

      return positionA
    })()

    // Sparkles on top of the base output
    const baseOutput = material.outputNode as THREE.Node<'vec4'>
    material.outputNode = Fn(() => {
      const glitter = float(0).toVar()

      const hashUv = positionWorld.xz.mul(this.glitterHashFrequency)
      const hashValue = texture(ctx.noises.hash, hashUv).r.mul(2).add(this.glitterVariation).mod(2).sub(1).abs()
      glitter.addAssign(hashValue)

      const perlinUv = positionWorld.xz.mul(this.glitterPerlinFrequency)
      const perlin = texture(ctx.noises.perlin, perlinUv).r
      glitter.mulAssign(perlin.remapClamp(0, 0.5, 0, 1))

      glitter.assign(glitter.pow(this.glitterScarcity))
      glitter.mulAssign(this.glitterIntensity)

      return vec4(baseOutput.rgb.add(glitter), baseOutput.a)
    })()

    const mesh = new THREE.Mesh(geometry, material)
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.name = 'env-snow'
    ctx.scene.add(mesh)
    this.mesh = mesh
  }

  update(): void {
    const ctx = this.ctx
    const dt = ctx.ticker.deltaScaled

    // Accumulate while snowing, melt otherwise.
    if (this.snowing) this.strength = Math.min(1, this.strength + dt / ACCUMULATE_SECONDS)
    else this.strength = Math.max(0, this.strength - dt / MELT_SECONDS)

    this.elevation.value = remapClamp(this.strength, 0, 1, -1, 0.5)
    const active = this.elevation.value > -0.9

    if (!active) {
      if (this.mesh) this.mesh.visible = false
      return
    }

    // Lazy build: zero cost until the first snowfall; rebuild on zoom changes.
    if (!this.mesh || Math.abs(ctx.viewRadius - this.builtRadius) > 0.5) {
      this.teardown()
      this.build()
    }
    const mesh = this.mesh
    const quadMesh = this.quadMesh
    const renderTarget = this.renderTarget
    if (!mesh || !quadMesh || !renderTarget) return
    mesh.visible = true

    this.glitterVariation.value += dt * 0.0004
    this.focus.value.copy(ctx.focusXZ)
    this.roundedPosition.value.set(
      Math.round(ctx.focusXZ.x / this.subdivisionSize) * this.subdivisionSize,
      Math.round(ctx.focusXZ.y / this.subdivisionSize) * this.subdivisionSize,
    )

    const renderer = ctx.renderer as THREE.WebGPURenderer
    const state = THREE.RendererUtils.resetRendererState(renderer, {} as never)
    renderer.setRenderTarget(renderTarget)
    quadMesh.render(renderer)
    renderer.setRenderTarget(null)
    THREE.RendererUtils.restoreRendererState(renderer, state)
  }

  private teardown(): void {
    this.mesh?.removeFromParent()
    this.mesh = null
    this.geometry?.dispose()
    this.geometry = null
    this.material?.dispose()
    this.material = null
    this.quadMaterial?.dispose()
    this.quadMaterial = null
    this.renderTarget?.dispose()
    this.renderTarget = null
    this.quadMesh = null
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.teardown()
  }
}
