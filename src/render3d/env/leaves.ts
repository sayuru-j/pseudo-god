import * as THREE from 'three/webgpu'
import {
  Fn,
  color,
  float,
  hash,
  instanceIndex,
  instancedArray,
  max,
  mix,
  mod,
  positionGeometry,
  rotateUV,
  sin,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

/** Cap drifting leaves ~15 on screen (folio power-of-two counts were far denser). */
const COUNTS: Record<EnvQuality, number> = { low: 12, high: 16 }
const LEAF_SEED_SALT = 0x1ea7e5
/** Terrain water-depth channel above this → leaf is hidden (no sea litter). */
const WATER_HIDE = 0.04

/**
 * Port of folio Leaves.js: leaves drifting over the ground, simulated in a
 * compute shader (WebGPU backend only; a silent no-op on the WebGL2 fallback).
 *
 * Changes from folio: the leaves are pushed away from the man (walk
 * velocity + radial shove) instead of the vehicle, they rest on the island
 * heightfield instead of a flat plane, and placement uses `createRng` so
 * it is deterministic per seed. Folio's tornado push is dropped; the
 * explosion hook stays and is used by lightning strikes.
 */
export class Leaves {
  count: number
  enabled = false

  readonly focusPoint = uniform(new THREE.Vector2())
  readonly manPosition = uniform(new THREE.Vector3(0, -1000, 0))
  readonly manVelocity = uniform(new THREE.Vector3())
  readonly scale = uniform(0.2)
  readonly rotationFrequency = uniform(3)
  readonly rotationElevationMultiplier = uniform(1)
  readonly pushSidewaysMultiplier = uniform(6)
  readonly pushMultiplier = uniform(3)
  readonly windFrequency = uniform(0.005)
  readonly windMultiplier = uniform(0.5)
  readonly upwardMultiplier = uniform(1)
  readonly defaultDamping = uniform(1.5)
  readonly waterDamping = uniform(0.75)
  readonly gravity = uniform(9.807)
  readonly size = uniform(1)
  readonly dt = uniform(1 / 60)
  /** xy: world xz centre, z: radius, w: strength (reset every frame). */
  readonly explosion = uniform(new THREE.Vector4())

  mesh: THREE.Mesh | null = null
  material: MeshDefaultMaterial | null = null
  geometry: THREE.BufferGeometry | null = null

  private updateCompute: THREE.ComputeNode | null = null
  private seed: number
  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.seed = seed
    this.count = COUNTS[ctx.quality]

    const backend = (ctx.renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
    this.enabled = backend?.isWebGPUBackend === true
    if (!this.enabled) {
      console.info('[render3d] leaves: compute needs the WebGPU backend, skipped')
      return
    }

    try {
      this.build()
    } catch (err) {
      console.warn('[render3d] leaves disabled', err)
      this.teardown()
      this.enabled = false
      return
    }
    this.ctx.ticker.events.on('tick', this.onTick, 10)
  }

  setSeed(seed: number): void {
    if (seed === this.seed || !this.enabled) return
    this.seed = seed
    this.rebuild()
  }

  setQuality(quality: EnvQuality): void {
    const count = COUNTS[quality]
    if (count === this.count || !this.enabled) return
    this.count = count
    this.rebuild()
  }

  /** Blow leaves away from a point (lightning strike). Resets after one frame. */
  explode(x: number, z: number, radius: number, strength = 20): void {
    this.explosion.value.set(x, z, radius, strength)
  }

  private rebuild(): void {
    this.teardown()
    try {
      this.build()
    } catch (err) {
      console.warn('[render3d] leaves rebuild failed', err)
      this.teardown()
      this.enabled = false
      this.ctx.ticker.events.off('tick', this.onTick)
    }
  }

  private build(): void {
    const ctx = this.ctx
    const terrain = ctx.terrain
    const count = this.count
    const rng = createRng((this.seed ^ LEAF_SEED_SALT) >>> 0)

    this.size.value = ctx.viewRadius * 2

    // Plane lying in xz, slightly skewed so leaves are not plain squares.
    const geometry = new THREE.PlaneGeometry(1, 1)
    const positionsArray = geometry.attributes['position']!.array as Float32Array
    positionsArray[0]! += 0.15
    positionsArray[3]! += 0.15
    positionsArray[6]! -= 0.15
    positionsArray[9]! -= 0.15
    geometry.rotateX(-Math.PI * 0.5)
    this.geometry = geometry

    // Buffers
    const startPositions = new Float32Array(count * 3)
    const baseRotationArray = new Float32Array(count)
    const scaleArray = new Float32Array(count)
    const weightArray = new Float32Array(count)
    const normalArray = new Float32Array(count * 3)
    const normal = new THREE.Vector3()
    const xAxis = new THREE.Vector3(1, 0, 0)
    const zAxis = new THREE.Vector3(0, 0, 1)
    for (let i = 0; i < count; i++) {
      const i3 = i * 3
      startPositions[i3] = (rng() - 0.5) * this.size.value
      startPositions[i3 + 1] = 0
      startPositions[i3 + 2] = (rng() - 0.5) * this.size.value
      baseRotationArray[i] = rng() * Math.PI * 2
      scaleArray[i] = rng() * 0.5 + 0.5
      weightArray[i] = rng() * 0.1 + 0.1
      normal.set(0, 1, 0)
      normal.applyAxisAngle(xAxis, (rng() - 0.5) * 2)
      normal.applyAxisAngle(zAxis, (rng() - 0.5) * 2)
      normal.toArray(normalArray, i3)
    }

    const positionBuffer = instancedArray(startPositions, 'vec3')
    const velocityBuffer = instancedArray(count, 'vec3')
    const baseRotationBuffer = instancedArray(baseRotationArray, 'float')
    const scaleBuffer = instancedArray(scaleArray, 'float')
    const weightBuffer = instancedArray(weightArray, 'float')
    const normalBuffer = instancedArray(normalArray, 'vec3')

    // Colour: two warm palette tints per leaf
    const colorA = uniform(color(Palette.grassDry))
    const colorB = uniform(color(Palette.bark))
    const colorNode = Fn(() => {
      const mixStrength = hash(instanceIndex.add(99))
      return vec3(mix(colorA, colorB, mixStrength))
    })()

    const material = new MeshDefaultMaterial(ctx, {
      side: THREE.DoubleSide,
      colorNode,
      normalNode: normalBuffer.toAttribute(),
      hasDropShadows: false,
    })
    this.material = material

    // Position — collapse to a point over water so leaves never litter the sea.
    const scaleAttribute = scaleBuffer.toAttribute()
    const baseRotationAttribute = baseRotationBuffer.toAttribute()
    material.positionNode = Fn(() => {
      const leavePosition = positionBuffer.toAttribute()
      const data = terrain.terrainNode(leavePosition.xz)
      // Hide over water and outside the island (UV clamps make open ocean look like shore).
      const inBounds = step(float(0), leavePosition.x)
        .mul(step(leavePosition.x, terrain.worldSizeUniform))
        .mul(step(float(0), leavePosition.z))
        .mul(step(leavePosition.z, terrain.worldSizeUniform))
      const land = step(data.b, float(WATER_HIDE)).mul(inBounds)

      const newPosition = positionGeometry
        .mul(scaleAttribute)
        .mul(this.scale)
        .mul(land)
        .toVar()

      const rotationMultiplier = max(leavePosition.y.mul(this.rotationElevationMultiplier), 0)

      const rotationZ = sin(leavePosition.x.mul(this.rotationFrequency)).mul(rotationMultiplier)
      const rotationX = sin(leavePosition.z.mul(this.rotationFrequency)).mul(rotationMultiplier)
      const rotationY = baseRotationAttribute

      newPosition.xy.assign(rotateUV(newPosition.xy, rotationZ, vec2(0)))
      newPosition.yz.assign(rotateUV(newPosition.yz, rotationX, vec2(0)))
      newPosition.xz.assign(rotateUV(newPosition.xz, rotationY, vec2(0)))

      return newPosition.add(leavePosition)
    })()

    // Update
    const update = Fn(() => {
      const position = positionBuffer.element(instanceIndex)
      const velocity = velocityBuffer.element(instanceIndex)
      const weight = weightBuffer.element(instanceIndex)

      // Terrain (water depth in .b)
      const terrainData = terrain.terrainNode(position.xz)
      const overWater = step(float(WATER_HIDE), terrainData.b)

      // Wind (no man shove — leaves stay put when he walks through)
      const noiseUv = position.xz
        .mul(this.windFrequency)
        .add(ctx.wind.direction.mul(ctx.wind.localTime))
      const noise = texture(ctx.noises.perlin, noiseUv).r

      const windStrength = ctx.wind.strength.sub(noise).mul(weight).mul(this.windMultiplier).max(0)
      velocity.x.addAssign(ctx.wind.direction.x.mul(windStrength).mul(float(1).sub(overWater)))
      velocity.z.addAssign(ctx.wind.direction.y.mul(windStrength).mul(float(1).sub(overWater)))

      // Explosion (lightning)
      const explosionDelta = position.xz.sub(this.explosion.xy)
      const distanceToExplosion = explosionDelta.length()
      const explosionMultiplier = distanceToExplosion.remapClamp(
        this.explosion.z.mul(0.5),
        this.explosion.z.mul(1),
        0.2,
        0,
      )
      const explosionPush = explosionDelta.mul(explosionMultiplier).mul(this.explosion.w)
      velocity.addAssign(vec3(explosionPush.x, 0, explosionPush.y).mul(float(1).sub(overWater)))

      // Upward fly
      const upwardDim = position.y.remapClamp(0, 6, 1, 0)
      velocity.y.assign(
        velocity.xz.length().min(2).mul(this.upwardMultiplier).mul(upwardDim).mul(float(1).sub(overWater)),
      )

      // Damping — stronger over water so strays settle instead of skating
      const groundDamping = terrainData.b.remapClamp(0.4, 0, this.waterDamping, this.defaultDamping)
      const inTheAirDamping = step(0.05, position.y).mul(this.defaultDamping)
      const damping = max(groundDamping, inTheAirDamping).mul(this.dt)
      velocity.mulAssign(float(1).sub(damping))

      // Gravity
      velocity.y.assign(velocity.y.sub(this.gravity.mul(weight).mul(float(1).sub(overWater))))

      // Apply velocity
      position.addAssign(velocity.mul(this.dt).mul(float(1).sub(overWater)))

      // Rest on the heightfield only (never on the sea plane)
      const floorY = terrain.elevationNode(position.xz).add(0.02)
      position.y.assign(max(position.y, floorY))

      // Loop around the focus point
      const halfSize = this.size.mul(0.5)
      position.x.assign(
        mod(position.x.add(halfSize).sub(this.focusPoint.x), this.size).sub(halfSize).add(this.focusPoint.x),
      )
      position.z.assign(
        mod(position.z.add(halfSize).sub(this.focusPoint.y), this.size).sub(halfSize).add(this.focusPoint.y),
      )
    })
    this.updateCompute = update().compute(count)

    const mesh = new THREE.Mesh(geometry, material)
    ;(mesh as unknown as { count: number }).count = count
    mesh.frustumCulled = false
    mesh.castShadow = this.ctx.quality === 'high'
    mesh.receiveShadow = false
    mesh.renderOrder = 2
    mesh.name = 'env-leaves'
    ctx.scene.add(mesh)
    this.mesh = mesh
  }

  update(): void {
    if (!this.enabled || !this.updateCompute) return
    const ctx = this.ctx
    this.size.value = ctx.viewRadius * 2
    this.dt.value = Math.min(ctx.ticker.deltaScaled, 1 / 20)
    this.focusPoint.value.copy(ctx.focusXZ)
    this.manPosition.value.copy(ctx.manWorld)
    this.manVelocity.value.copy(ctx.manVelocity)
    if (this.mesh) this.mesh.castShadow = ctx.quality === 'high'

    ;(ctx.renderer as THREE.WebGPURenderer).compute(this.updateCompute)
    this.explosion.value.w = 0 // Reset potential explosion
  }

  private teardown(): void {
    this.mesh?.removeFromParent()
    this.mesh = null
    this.geometry?.dispose()
    this.geometry = null
    this.material?.dispose()
    this.material = null
    this.updateCompute = null
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.teardown()
  }
}
