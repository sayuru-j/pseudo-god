import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  attribute,
  float,
  mix,
  mod,
  modelWorldMatrix,
  cos,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uniformArray,
  varying,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl'
import { createRng } from '../../worldgen'
import type { EnvContext, EnvQuality } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import { SEA_LEVEL } from './terrain'

/**
 * Ankle-to-shin grass carpet. Positions are baked once; each frame only the
 * wrap window (`sizeUniform`) and `center` move. Blade colour varies with
 * low-frequency noise (yellow-green → warm yellow). Wind sway is always on.
 */
const SUBDIVISIONS: Record<EnvQuality, number> = { low: 240, high: 320 }
/** ~60% of the previous blade count so the man's feet stay visible. */
const BLADES_PER_CELL: Record<EnvQuality, number> = { low: 2, high: 2 }
/** Bake extent — covers zoom-out / overview. */
const MAX_CARPET_RADIUS = 95
const MIN_CARPET_RADIUS = 20
/** Thin blades, 0.15–0.3 m (ankle–shin on a ~1.75 m man). */
const BLADE_WIDTH = 0.05
const BLADE_HEIGHT = 0.22
const BLADE_SEED_SALT = 0x6a55e5

export class Grass {
  subdivisions: number
  bladesPerCell: number
  size: number
  count: number
  fragmentSize: number

  readonly center = uniform(new THREE.Vector2())
  readonly sizeUniform = uniform(1)
  readonly bladeWidth = uniform(BLADE_WIDTH)
  readonly bladeHeight = uniform(BLADE_HEIGHT)
  /** Keeps final height roughly in the 0.15–0.3 m band with noise. */
  readonly bladeHeightRandomness = uniform(0.35)

  readonly manPosition = uniform(new THREE.Vector3(0, -1000, 0))
  readonly manVelocity = uniform(new THREE.Vector3())
  readonly bendRadius = uniform(0.85)
  readonly bendStrength = uniform(0.35)
  readonly velocityPush = uniform(0.22)
  readonly flatten = uniform(0.4)

  geometry!: THREE.BufferGeometry
  material!: MeshDefaultMaterial
  mesh!: THREE.Mesh

  private readonly ctx: EnvContext
  private quality: EnvQuality
  private seed: number
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.quality = ctx.quality
    this.seed = seed

    this.subdivisions = SUBDIVISIONS[this.quality]
    this.bladesPerCell = BLADES_PER_CELL[this.quality]
    this.size = MAX_CARPET_RADIUS * 2
    this.count = this.subdivisions * this.subdivisions * this.bladesPerCell
    this.fragmentSize = this.size / this.subdivisions
    this.sizeUniform.value = this.carpetSizeForView()
    this.bladeWidth.value = BLADE_WIDTH
    this.bladeHeight.value = BLADE_HEIGHT

    this.setGeometry()
    this.setMaterial()
    this.setMesh()

    this.update()
    this.ctx.ticker.events.on('tick', this.onTick, 10)
  }

  private carpetSizeForView(): number {
    const view = this.ctx.viewRadius
    const half = Math.min(MAX_CARPET_RADIUS, Math.max(MIN_CARPET_RADIUS, view * 1.25))
    return half * 2
  }

  private setGeometry(): void {
    const rng = createRng((this.seed ^ BLADE_SEED_SALT) >>> 0)
    const position = new Float32Array(this.count * 3 * 2)
    const heightRandomness = new Float32Array(this.count * 3)
    const yaw = new Float32Array(this.count * 3)

    let blade = 0
    for (let iX = 0; iX < this.subdivisions; iX++) {
      const fragmentX = (iX / this.subdivisions - 0.5) * this.size + this.fragmentSize * 0.5

      for (let iZ = 0; iZ < this.subdivisions; iZ++) {
        const fragmentZ = (iZ / this.subdivisions - 0.5) * this.size + this.fragmentSize * 0.5

        for (let b = 0; b < this.bladesPerCell; b++) {
          const i3 = blade * 3
          const i6 = blade * 6
          const positionX = fragmentX + (rng() - 0.5) * this.fragmentSize
          const positionZ = fragmentZ + (rng() - 0.5) * this.fragmentSize
          // Fixed yaw (not camera-billboard) so isometric view stays thin blades.
          const angle = rng() * Math.PI * 2 + (b % 2 === 1 ? Math.PI * 0.5 : 0)

          position[i6] = positionX
          position[i6 + 1] = positionZ
          position[i6 + 2] = positionX
          position[i6 + 3] = positionZ
          position[i6 + 4] = positionX
          position[i6 + 5] = positionZ

          heightRandomness[i3] = rng()
          heightRandomness[i3 + 1] = rng()
          heightRandomness[i3 + 2] = rng()

          yaw[i3] = angle
          yaw[i3 + 1] = angle
          yaw[i3 + 2] = angle
          blade += 1
        }
      }
    }

    this.geometry = new THREE.BufferGeometry()
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1)
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 2))
    this.geometry.setAttribute('heightRandomness', new THREE.Float32BufferAttribute(heightRandomness, 1))
    this.geometry.setAttribute('bladeYaw', new THREE.Float32BufferAttribute(yaw, 1))
  }

  private setMaterial(): void {
    const ctx = this.ctx
    const terrain = ctx.terrain

    const vertexLoopIndex = varying(vertexIndex.toFloat().mod(3))
    const tipness = varying(step(vertexLoopIndex, 0.5))
    const bladePosition = varying(vec2())

    const bladeShape = uniformArray(
      [
        0, 1,
        1, 0,
        -1, 0,
      ],
      'float',
    )

    const shapeAt = (index: THREE.Node<'int'>): THREE.Node<'float'> =>
      bladeShape.element(index) as unknown as THREE.Node<'float'>

    const terrainData = terrain.terrainNode(bladePosition)
    const terrainDataGrass = terrainData.g
    const grassField = terrain.grassPaletteNode(bladePosition)
    const biome = texture(terrain.biomeTexture, bladePosition.div(terrain.worldSizeUniform))
    const trample = ctx.tracks
      ? ctx.tracks.trampleNode(bladePosition).clamp(0, 1)
      : float(0)

    // Hide: low grass density, underwater, sand/rock biome, bare dirt weight.
    const hidden = step(terrainDataGrass.sub(0.4), 0.1)
      .max(step(terrain.elevationNode(bladePosition), SEA_LEVEL + 0.06))
      .max(step(0.45, biome.y))
      .max(step(0.55, biome.z))
      .max(step(0.72, biome.w))

    const tipnessShadowMix = tipness.oneMinus().mul(terrainDataGrass)

    // Terrain colour beneath; slightly darker base, lighter tip — never near-black.
    const bladeColor = mix(grassField.mul(0.9), grassField.mul(1.1), tipness)

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: bladeColor,
      normalNode: vec3(0, 1, 0),
      side: THREE.DoubleSide,
      hasLightBounce: false,
      hasDropShadows: false,
      hasCoreShadows: true,
      shadowNode: tipnessShadowMix,
      // Thin blades must not occlude the man X-ray outline (or own feet).
      depthWrite: false,
    })

    this.material.positionNode = Fn(() => {
      const position = attribute('position', 'vec2')
      const yaw = attribute('bladeYaw', 'float')

      const loopPosition = position.sub(this.center).toVar()
      const halfSize = this.sizeUniform.mul(0.5)
      loopPosition.x.assign(mod(loopPosition.x.add(halfSize), this.sizeUniform).sub(halfSize))
      loopPosition.y.assign(mod(loopPosition.y.add(halfSize), this.sizeUniform).sub(halfSize))

      const position3 = vec3(loopPosition.x, 0, loopPosition.y)
        .add(vec3(this.center.x, 0, this.center.y))
        .toVar()
      const worldPosition = modelWorldMatrix.mul(vec4(position3, 1)).xyz
      bladePosition.assign(worldPosition.xz)

      const elevation = terrain.elevationNode(bladePosition)
      position3.y.assign(elevation.add(0.004))

      const heightRand = attribute('heightRandomness', 'float')
      // Mild low-freq scale so blades stay in ~0.15–0.3 m (not hip-deep).
      const heightNoise = texture(ctx.noises.perlin, bladePosition.mul(0.0321)).r
      const heightVariation = mix(float(0.92), float(1.32), heightNoise)
      // Trample shortens blades (keeps them) instead of cutting density to dirt.
      const tramp = trample
      const height = this.bladeHeight
        .mul(this.bladeHeightRandomness.mul(heightRand).add(this.bladeHeightRandomness.oneMinus()))
        .mul(heightVariation)
        .mul(terrainDataGrass)
        .mul(mix(float(1), float(0.12), tramp))

      const shapeIndex = vertexLoopIndex.mod(3).mul(2).toInt()
      const localX = shapeAt(shapeIndex)
        .mul(this.bladeWidth)
        .mul(terrainDataGrass)
        .mul(mix(1.05, 0.35, tipness))
      const localY = shapeAt(shapeIndex.add(1)).mul(height)

      const c = cos(yaw)
      const s = sin(yaw)
      const offset = vec3(localX.mul(c), localY, localX.mul(s))
      const vertexPosition = position3.add(offset).toVar()

      // Wind sway (stronger at tip); eased on trampled path.
      const phase = heightRand.mul(6.283)
      const wind = ctx.wind
        .offsetNode(worldPosition.xz.add(vec2(phase, phase.mul(0.7))))
        .mul(tipness)
        .mul(height)
        .mul(mix(float(2), float(0.35), tramp))
      vertexPosition.addAssign(vec3(wind.x, 0, wind.y))

      // Man push / flatten, plus lasting path flatten from the trample map.
      const rootToMan = worldPosition.xz.sub(this.manPosition.xz)
      const manDistance = rootToMan.length()
      const manFalloff = float(1).sub(smoothstep(0.06, this.bendRadius, manDistance))
      const sameLevel = step(abs(this.manPosition.y.sub(elevation)), 1.2)
      const influence = manFalloff.mul(sameLevel)
      const awayDirection = rootToMan.div(manDistance.max(0.0001))
      const push = awayDirection
        .mul(this.bendStrength)
        .add(this.manVelocity.xz.mul(this.velocityPush))
        .mul(influence)
      const tipHeight = tipness.mul(height)
      vertexPosition.addAssign(vec3(push.x.mul(tipHeight), 0, push.y.mul(tipHeight)))
      vertexPosition.y.subAssign(tipHeight.mul(influence).mul(this.flatten))
      vertexPosition.y.subAssign(tipHeight.mul(tramp).mul(0.85))

      vertexPosition.y.addAssign(hidden.mul(100))

      return vertexPosition
    })()
  }

  private setMesh(): void {
    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.frustumCulled = false
    this.mesh.receiveShadow = true
    this.mesh.name = 'env-grass'
    this.ctx.scene.add(this.mesh)
  }

  private rebuildGeometry(): void {
    this.subdivisions = SUBDIVISIONS[this.quality]
    this.bladesPerCell = BLADES_PER_CELL[this.quality]
    this.size = MAX_CARPET_RADIUS * 2
    this.count = this.subdivisions * this.subdivisions * this.bladesPerCell
    this.fragmentSize = this.size / this.subdivisions
    this.sizeUniform.value = this.carpetSizeForView()
    this.bladeWidth.value = BLADE_WIDTH
    this.bladeHeight.value = BLADE_HEIGHT

    this.geometry.dispose()
    this.setGeometry()
    this.mesh.geometry = this.geometry
  }

  setQuality(quality: EnvQuality): void {
    if (quality === this.quality) return
    this.quality = quality
    this.rebuildGeometry()
  }

  setSeed(seed: number): void {
    if (seed === this.seed) return
    this.seed = seed
    this.rebuildGeometry()
  }

  update(): void {
    const area = this.ctx.optimalArea
    if (area) this.center.value.set(area.position.x, area.position.z)
    else this.center.value.copy(this.ctx.focusXZ)
    this.sizeUniform.value = this.carpetSizeForView()
    this.manPosition.value.copy(this.ctx.manWorld)
    this.manVelocity.value.copy(this.ctx.manVelocity)
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
  }
}
