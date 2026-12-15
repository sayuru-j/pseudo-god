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

/** Keep the former blade density on small maps and share the budget on larger maps. */
const BLADES_PER_TILE: Record<EnvQuality, number> = { low: 6, high: 40 }
const BLADE_BUDGET: Record<EnvQuality, number> = { low: 220 ** 2, high: 576 ** 2 }
/** Bruno blade size at `surfaceIdeal` (no zoom overflow). */
const BLADE_WIDTH = 0.1
const BLADE_HEIGHT = 0.6
const BLADE_SEED_SALT = 0x6a55e5

export class Grass {
  readonly bladeWidth = uniform(BLADE_WIDTH)
  readonly bladeHeight = uniform(BLADE_HEIGHT)
  /** Bruno Grass.js. */
  readonly bladeHeightRandomness = uniform(0.6)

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
            const dx = (col + 0.05 + rng() * 0.9) / columns
            const dz = (row + 0.05 + rng() * 0.9) / rows
            // Keep one blade where even a narrow dry tile crest can support it.
            const centre = row === Math.floor(rows / 2) && col === Math.floor(columns / 2)
            const px = x + (centre ? 0.5 : dx)
            const pz = z + (centre ? 0.5 : dz)
            for (let vertex = 0; vertex < 3; vertex++) {
              const i = blade * 3 + vertex
              position[i * 2] = px
              position[i * 2 + 1] = pz
              heightRandomness[i] = rng()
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

    const terrainDataGrass = terrain.terrainNode(bladePosition).g.max(0.62)
    // Read the tile's own biome weight. The legacy density channel also clears
    // around props, the spawn and low ground, so use it only to shape blades.
    const tileUv = bladePosition.floor().add(0.5).div(terrain.worldSizeUniform)
    const grassTile = step(0.1, texture(terrain.biomeTexture, tileUv).r)
    const trample = ctx.tracks
      ? ctx.tracks.trampleNode(bladePosition).clamp(0, 1)
      : float(0)

    // Tips are lighter; the roots keep the core/drop shadow.
    const tipnessShadowMix = tipness.oneMinus().mul(terrainDataGrass)
    const bladeVariation = interleavedGradientNoise(bladePosition.mul(64).floor())

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: mix(terrain.groundColorNode(bladePosition), color(Palette.grassVariation), bladeVariation.mul(0.23)),
      normalNode: vec3(0, 1, 0),
      side: THREE.DoubleSide,
      hasLightBounce: false,
      hasDropShadows: true,
      hasCoreShadows: true,
      shadowNode: tipnessShadowMix,
      shadowTintNode: color(Palette.grassShadow).mul(ctx.lighting.shadowColor.b).rgb,
      depthWrite: false,
    })

    this.material.positionNode = Fn(() => {
      bladePosition.assign(attribute('position', 'vec2'))
      const elevation = terrain.elevationNode(bladePosition)
      const position3 = vec3(bladePosition.x, elevation.add(0.004), bladePosition.y)
      const visible = grassTile.mul(step(SEA_LEVEL + 0.003, elevation))

      const heightRand = attribute('heightRandomness', 'float')
      // Bruno: perlin * (randomness) * grass density. r+0.5 keeps the 0.5–1.5 band.
      const heightVariation = texture(ctx.noises.perlin, bladePosition.mul(0.0321)).r.add(0.5)
      const tramp = trample
      const height = this.bladeHeight
        .mul(this.bladeHeightRandomness.mul(heightRand).add(this.bladeHeightRandomness.oneMinus()))
        .mul(heightVariation)
        .mul(terrainDataGrass)
        .mul(mix(float(1), float(0.12), tramp))
        .mul(visible)

      const shapeIndex = vertexLoopIndex.mod(3).mul(2).toInt()
      const localX = shapeAt(shapeIndex)
        .mul(this.bladeWidth)
        .mul(terrainDataGrass)
        .mul(mix(1.05, 0.35, tipness))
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
        .mul(mix(float(2), float(0.35), tramp))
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
