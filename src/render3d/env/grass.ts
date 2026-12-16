import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  atan,
  attribute,
  cameraPosition,
  color,
  float,
  interleavedGradientNoise,
  mix,
  rotateUV,
  smoothstep,
  step,
  texture,
  uniform,
  uniformArray,
  varying,
  vec2,
  vec3,
  vertexIndex,
} from 'three/tsl'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import { SEA_LEVEL } from './terrain'

const BLADES_PER_TILE: Record<EnvQuality, number> = { low: 24, high: 84 }
const BLADE_BUDGET: Record<EnvQuality, number> = { low: 380 ** 2, high: 960 ** 2 }
const BLADE_WIDTH = 0.055
const BLADE_HEIGHT = 0.23
const BLADE_SEED_SALT = 0x6a55e5

export class Grass {
  readonly bladeWidth = uniform(BLADE_WIDTH)
  readonly bladeHeight = uniform(BLADE_HEIGHT)
  readonly bladeHeightRandomness = uniform(0.32)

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
  private mapSize = 1
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.quality = ctx.quality
    this.seed = seed

    this.setGeometry()
    this.setMaterial()
    this.setMesh()

    this.update()
    this.ctx.ticker.events.on('tick', this.onTick, 10)
  }

  private setGeometry(): void {
    const size = this.mapSize
    const tileCount = size * size
    const bladesPerTile = Math.min(
      BLADES_PER_TILE[this.quality],
      Math.floor(BLADE_BUDGET[this.quality] / tileCount),
    )
    const bladeCount = tileCount * bladesPerTile
    const position = new Float32Array(bladeCount * 3 * 2)
    const heightRandomness = new Float32Array(bladeCount * 3)
    const rows = Math.round(Math.sqrt(bladesPerTile))

    let blade = 0
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const seed = this.seed ^ BLADE_SEED_SALT ^
          Math.imul(x + 1, 0x85ebca6b) ^ Math.imul(z + 1, 0xc2b2ae35)
        const rng = createRng(seed >>> 0)
        for (let row = 0; row < rows; row++) {
          const first = Math.floor(row * bladesPerTile / rows)
          const columns = Math.floor((row + 1) * bladesPerTile / rows) - first
          for (let col = 0; col < columns; col++) {
            // Keep jitter inside its cell after conversion to Float32.
            const dx = (col + 0.12 + rng() * 0.76) / columns
            const dz = (row + 0.12 + rng() * 0.76) / rows
            // Keep one blade where even a narrow dry tile crest can support it.
            const centre = row === Math.floor(rows / 2) && col === Math.floor(columns / 2)
            const px = x + (centre ? 0.5 : dx)
            const pz = z + (centre ? 0.5 : dz)
            const heightRand = rng()
            for (let vertex = 0; vertex < 3; vertex++) {
              const i = blade * 3 + vertex
              position[i * 2] = px
              position[i * 2 + 1] = pz
              heightRandomness[i] = heightRand
            }
            blade++
          }
        }
      }
    }

    this.geometry = new THREE.BufferGeometry()
    this.geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(size * 0.5, 0, size * 0.5),
      Math.hypot(size * 0.5, size * 0.5, 4),
    )
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 2))
    this.geometry.setAttribute('heightRandomness', new THREE.Float32BufferAttribute(heightRandomness, 1))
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

    const terrainDataGrass = mix(0.8, 1, terrain.terrainNode(bladePosition).g)
    const trample = ctx.tracks
      ? ctx.tracks.trampleNode(bladePosition).clamp(0, 1)
      : float(0)

    // Keep root shading close to the ground color and ease into lighter tips.
    const tipLight = smoothstep(0, 1, tipness)
    const bladeVariation = interleavedGradientNoise(bladePosition.mul(64).floor())
    const tint = bladeVariation.mul(0.08).add(tipLight.mul(0.16))

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: mix(terrain.groundColorNode(bladePosition), color(Palette.grassVariation), tint),
      normalNode: vec3(0, 1, 0),
      side: THREE.DoubleSide,
      hasLightBounce: false,
      hasDropShadows: true,
      hasCoreShadows: false,
      shadowNode: tipLight.oneMinus().mul(0.18),
      shadowTintNode: color(Palette.grassShadow).mul(ctx.lighting.shadowColor.b).rgb,
      depthWrite: false,
    })

    this.material.positionNode = Fn(() => {
      bladePosition.assign(attribute('position', 'vec2'))
      const elevation = terrain.elevationNode(bladePosition)
      const position3 = vec3(bladePosition.x, elevation.add(0.004), bladePosition.y)
      const biomeUv = bladePosition.div(terrain.worldSizeUniform)
      const grassWeight = texture(terrain.biomeTexture, biomeUv).r
      const biomeCover = smoothstep(0.10, 0.82, grassWeight)
      const fringe = terrain.grassFringeNode(bladePosition, elevation.sub(SEA_LEVEL))
      const cover = biomeCover.mul(fringe)
      // Thin the meadow gradually at its edge with a stable per-blade sample.
      const visible = step(bladeVariation.mul(0.98).add(0.02), cover)

      const heightRand = attribute('heightRandomness', 'float')
      const heightVariation = mix(0.84, 1.16, texture(ctx.noises.perlin, bladePosition.mul(0.0321)).r)
      const tramp = trample
      const height = this.bladeHeight
        .mul(this.bladeHeightRandomness.mul(heightRand).add(this.bladeHeightRandomness.oneMinus()))
        .mul(heightVariation)
        .mul(terrainDataGrass)
        .mul(mix(0.45, 1, cover))
        .mul(mix(float(1), float(0.12), tramp))
        .mul(visible)

      const shapeIndex = vertexLoopIndex.mod(3).mul(2).toInt()
      const tipLean = heightRand.sub(0.5).mul(tipness).mul(2.2)
      const localX = shapeAt(shapeIndex).add(tipLean)
        .mul(this.bladeWidth)
        .mul(terrainDataGrass)
        .mul(mix(0.28, 1, cover))
        .mul(visible)
      const localY = shapeAt(shapeIndex.add(1)).mul(height)

      // Bruno: one sheet facing the camera, so blades stay thin instead of fat wedges.
      const vertexPosition = position3.add(vec3(localX, localY, float(0))).toVar()
      const angleToCamera = atan(
        bladePosition.y.sub(cameraPosition.z),
        bladePosition.x.sub(cameraPosition.x),
      ).add(float(-Math.PI * 0.5))
      vertexPosition.xz.assign(rotateUV(vertexPosition.xz, angleToCamera, bladePosition))

      // Wind sway (stronger at tip); eased on trampled path.
      const phase = heightRand.mul(6.283)
      const wind = ctx.wind
        .offsetNode(bladePosition.add(vec2(phase, phase.mul(0.7))))
        .mul(tipness)
        .mul(height)
        .mul(mix(float(0.9), float(0.28), tramp))
      vertexPosition.addAssign(vec3(wind.x, 0, wind.y))

      // Man push / flatten, plus lasting path flatten from the trample map.
      const rootToMan = bladePosition.sub(this.manPosition.xz)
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
    this.geometry.dispose()
    this.setGeometry()
    this.mesh.geometry = this.geometry
  }

  setQuality(quality: EnvQuality): void {
    if (quality === this.quality) return
    this.quality = quality
    this.rebuildGeometry()
  }

  setWorld(size: number, seed: number): void {
    if (size === this.mapSize && seed === this.seed) return
    this.mapSize = size
    this.seed = seed
    this.rebuildGeometry()
  }

  update(): void {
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
