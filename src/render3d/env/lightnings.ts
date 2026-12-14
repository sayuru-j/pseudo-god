import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  color,
  cross,
  float,
  floor,
  instancedArray,
  luminance,
  min,
  mix,
  modelWorldMatrix,
  mul,
  positionGeometry,
  positionWorld,
  step,
  uniform,
  varying,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl'
import { createRng, type Rng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import { LineGeometry } from './geometries/lineGeometry'

/** Visual timings, seconds (folio uses 5 / 3 / 4: the sim strike has already landed, so shorter). */
const ANTICIPATION_DURATION = 0.9
const ARC_DURATION = 1.8
const EXPLOSION_DURATION = 2.4
const EXPLOSION_FALL = 0.4
/** Never keep more than this many strikes alive. */
const MAX_ACTIVE = 3
const GEOMETRY_SEED = 0x11947

type Node = THREE.Node

interface Strike {
  age: number
  x: number
  y: number
  z: number
  rng: Rng
  anticipation: THREE.Mesh
  arc: THREE.Mesh | null
  explosion: THREE.Mesh | null
}

/**
 * Port of folio Lightnings.js, visuals only. Folio rolls strikes from
 * weather and explodes the vehicle; here `strike(x, z)` is called by the
 * environment when the sim reports a lightning event, so nothing is invented.
 * Audio, gsap, explosions and achievements are dropped; timers run on the
 * ticker; randomness is `createRng`.
 *
 * Each strike: anticipation sprites rise from the ground, then a jagged arc
 * from the sky plus an explosion burst. `onImpact` lets the environment
 * blast the leaves; a short light flash goes through `dayCycles.flash`.
 */
export class Lightnings {
  readonly colorA = uniform(color(Palette.fire))
  readonly colorB = uniform(color(Palette.seaShallow))
  readonly intensity = uniform(3)
  readonly group = new THREE.Group()
  /** Called when the arc lands (world x / z). */
  onImpact: ((x: number, z: number) => void) | null = null

  private readonly ctx: EnvContext
  private seed: number
  private counter = 0
  private strikes: Strike[] = []
  private readonly time = uniform(0)

  private readonly anticipation: {
    count: number
    geometry: THREE.PlaneGeometry
    positionAttribute: Node
    scaleAttribute: Node
    positionNode: (start: Node) => Node
    scaleNode: (start: Node) => Node
  }
  private readonly arc: { geometry: LineGeometry; vertexNode: (start: Node) => Node }
  private readonly explosion: {
    count: number
    geometry: THREE.PlaneGeometry
    positionAttribute: Node
    scaleAttribute: Node
    positionNode: (start: Node) => Node
    scaleNode: (start: Node) => Node
  }
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.seed = seed
    this.group.name = 'env-lightnings'
    ctx.scene.add(this.group)

    const rng = createRng((seed ^ GEOMETRY_SEED) >>> 0)
    this.anticipation = this.setAnticipationParticles(rng)
    this.arc = this.setArc(rng)
    this.explosion = this.setExplosionParticles(rng)

    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  setSeed(seed: number): void {
    this.seed = seed
  }

  private setAnticipationParticles(rng: Rng): Lightnings['anticipation'] {
    const count = 32
    const scaleUniform = uniform(0.07)
    const elevationUniform = uniform(1.5)

    const positionArray = new Float32Array(count * 3)
    const scaleArray = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const i3 = i * 3
      const angle = Math.PI * 2 * rng()
      const radius = rng() * 3
      positionArray[i3 + 0] = Math.sin(angle) * radius
      positionArray[i3 + 1] = -rng()
      positionArray[i3 + 2] = Math.cos(angle) * radius
      scaleArray[i] = rng() * 0.75 + 0.25
    }

    const positionAttribute = instancedArray(positionArray, 'vec3').toAttribute()
    const scaleAttribute = instancedArray(scaleArray, 'float').toAttribute()
    const geometry = new THREE.PlaneGeometry(1, 1)

    const finalPosition = varying(vec3())

    const positionNode = Fn(([startTime]: [Node]) => {
      const localTime = this.time.sub(startTime as THREE.Node<'float'>)
      finalPosition.assign(positionAttribute as THREE.Node<'vec3'>)
      const timeProgress = min(localTime.div(ANTICIPATION_DURATION), 1)
      finalPosition.y.addAssign(timeProgress.mul(elevationUniform))
      return finalPosition
    }) as unknown as (start: Node) => Node

    const scaleNode = Fn(([startTime]: [Node]) => {
      const localTime = this.time.sub(startTime as THREE.Node<'float'>)
      const duration = float(ANTICIPATION_DURATION)
      const timeScale = localTime.remapClamp(duration.mul(0.5), duration, 1, 0)
      const elevationScale = finalPosition.y.remapClamp(0, 0.2, 0, 1)
      return (scaleAttribute as THREE.Node<'float'>).mul(scaleUniform).mul(timeScale).mul(elevationScale)
    }) as unknown as (start: Node) => Node

    return { count, geometry, positionAttribute, scaleAttribute, positionNode, scaleNode }
  }

  private setArc(rng: Rng): Lightnings['arc'] {
    const points: THREE.Vector3[] = []
    const pointsCount = 15
    const height = 15
    const interY = height / (pointsCount - 1)
    for (let i = 0; i < pointsCount; i++) {
      points.push(new THREE.Vector3((rng() - 0.5) * 1, i * interY, (rng() - 0.5) * 1))
    }
    const geometry = new LineGeometry(points)

    const thicknessUniform = uniform(0.1)
    const easeOutUniform = uniform(5)
    const driftAmplitudeUniform = uniform(1)

    const vertexNode = Fn(([startTime]: [Node]) => {
      const ratio = attribute('ratio', 'float')
      const tipness = step(ratio, 0.01)
      const localTime = this.time.sub(startTime as THREE.Node<'float'>)
      const timeProgress = min(localTime.div(ARC_DURATION), 1)

      const newPosition = positionGeometry.toVar()
      newPosition.xz.mulAssign(
        timeProgress.oneMinus().pow(easeOutUniform).oneMinus().mul(tipness.oneMinus()).mul(driftAmplitudeUniform).add(1),
      )

      const worldPosition = modelWorldMatrix.mul(vec4(newPosition, 1)).toVar()
      const toCamera = worldPosition.xyz.sub(cameraPosition).normalize()

      const nextPosition = positionGeometry.add(attribute('direction', 'vec3'))
      const nextWorldPosition = modelWorldMatrix.mul(vec4(nextPosition, 1))
      const nextDelta = nextWorldPosition.xyz.sub(worldPosition.xyz).normalize()
      const tangent = cross(nextDelta, toCamera).normalize()

      const ratioThickness = ratio.mul(10).min(1)
      const timeThickness = timeProgress.oneMinus()
      const finalThickness = mul(thicknessUniform, ratioThickness, timeThickness)

      const sideStep = floor(vertexIndex.toFloat().mul(3).sub(2).div(3).mod(2)).sub(0.5)
      const sideOffset = tangent.mul(sideStep.mul(finalThickness))

      worldPosition.addAssign(vec4(sideOffset, 0))

      const viewPosition = cameraViewMatrix.mul(worldPosition)
      return cameraProjectionMatrix.mul(viewPosition)
    }) as unknown as (start: Node) => Node

    return { geometry, vertexNode }
  }

  private setExplosionParticles(rng: Rng): Lightnings['explosion'] {
    const count = 128
    const scaleUniform = uniform(0.08)
    const radiusUniform = uniform(2.5)
    const easeOutUniform = uniform(8)

    const positionArray = new Float32Array(count * 3)
    const scaleArray = new Float32Array(count)
    const spherical = new THREE.Spherical()
    const position = new THREE.Vector3()
    for (let i = 0; i < count; i++) {
      spherical.set(rng(), rng() * 0.5 * Math.PI, rng() * Math.PI * 2)
      position.setFromSpherical(spherical)
      position.toArray(positionArray, i * 3)
      scaleArray[i] = rng() * 0.75 + 0.25
    }

    const positionAttribute = instancedArray(positionArray, 'vec3').toAttribute()
    const scaleAttribute = instancedArray(scaleArray, 'float').toAttribute()
    const geometry = new THREE.PlaneGeometry()

    const positionNode = Fn(([startTime]: [Node]) => {
      const localTime = this.time.sub(startTime as THREE.Node<'float'>)
      const timeProgress = min(localTime.div(EXPLOSION_DURATION * 0.75), 1)
      const newPosition = (positionAttribute as THREE.Node<'vec3'>).toVar()
      newPosition.mulAssign(timeProgress.oneMinus().pow(easeOutUniform).oneMinus().mul(radiusUniform))
      return newPosition
    }) as unknown as (start: Node) => Node

    const scaleNode = Fn(([startTime]: [Node]) => {
      const localTime = this.time.sub(startTime as THREE.Node<'float'>)
      const timeScale = localTime.div(EXPLOSION_DURATION).oneMinus().max(0)
      return (scaleAttribute as THREE.Node<'float'>).mul(scaleUniform).mul(timeScale)
    }) as unknown as (start: Node) => Node

    return { count, geometry, positionAttribute, scaleAttribute, positionNode, scaleNode }
  }

  /** Visual strike at a world xz (the sim already decided it happened). */
  strike(x: number, z: number): void {
    if (this.strikes.length >= MAX_ACTIVE) this.disposeStrike(this.strikes.shift()!)

    const y = this.ctx.terrain.sampleSurfaceY(x, z)
    const rng = createRng((this.seed ^ GEOMETRY_SEED ^ Math.imul(++this.counter, 0x9e3779b1)) >>> 0)
    const startTime = uniform(this.time.value)

    const material = new THREE.SpriteNodeMaterial({ transparent: true })
    material.colorNode = this.colorB.div(luminance(this.colorB)).mul(this.intensity)
    material.positionNode = this.anticipation.positionNode(startTime)
    material.scaleNode = this.anticipation.scaleNode(startTime)

    const mesh = new THREE.Mesh(this.anticipation.geometry, material)
    mesh.position.set(x, y, z)
    mesh.rotation.y = rng() * Math.PI * 2
    ;(mesh as unknown as { count: number }).count = this.anticipation.count
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    this.group.add(mesh)

    this.strikes.push({ age: 0, x, y, z, rng, anticipation: mesh, arc: null, explosion: null })
  }

  private land(strike: Strike): void {
    const { x, y, z, rng } = strike
    const origin = new THREE.Vector3(x, y, z)
    const startTime = uniform(this.time.value)

    // Arc
    {
      const material = new THREE.MeshBasicNodeMaterial({ transparent: true })
      const mixStrength = positionWorld.sub(vec3(origin)).length().div(8).min(1)
      const mixedColor = mix(this.colorA, this.colorB, mixStrength)
      material.colorNode = mixedColor.div(luminance(mixedColor)).mul(this.intensity)
      material.fog = false
      material.vertexNode = this.arc.vertexNode(startTime)

      const mesh = new THREE.Mesh(this.arc.geometry, material)
      mesh.position.copy(origin)
      mesh.rotation.y = rng() * Math.PI * 2
      mesh.frustumCulled = false
      mesh.renderOrder = 2
      this.group.add(mesh)
      strike.arc = mesh
    }

    // Explosion particles
    {
      const material = new THREE.SpriteNodeMaterial({ transparent: true })
      const mixStrength = positionWorld.sub(vec3(origin)).length().div(4).min(1)
      const mixedColor = mix(this.colorA, this.colorB, mixStrength)
      material.colorNode = mixedColor.div(luminance(mixedColor)).mul(this.intensity)
      material.fog = false
      material.positionNode = this.explosion.positionNode(startTime)
      material.scaleNode = this.explosion.scaleNode(startTime)

      const mesh = new THREE.Mesh(this.explosion.geometry, material)
      mesh.position.copy(origin)
      mesh.rotation.y = rng() * Math.PI * 2
      ;(mesh as unknown as { count: number }).count = this.explosion.count
      mesh.frustumCulled = false
      mesh.renderOrder = 2
      this.group.add(mesh)
      strike.explosion = mesh
    }

    // Flash + environment reaction
    if (this.ctx.dayCycles) this.ctx.dayCycles.flash = 1
    this.onImpact?.(x, z)
  }

  update(): void {
    const dt = this.ctx.ticker.deltaScaled
    this.time.value = this.ctx.ticker.elapsedScaled
    if (!this.strikes.length) return

    const end = ANTICIPATION_DURATION + Math.max(ARC_DURATION, EXPLOSION_DURATION)
    const alive: Strike[] = []
    for (const strike of this.strikes) {
      strike.age += dt

      if (!strike.arc && strike.age >= ANTICIPATION_DURATION) this.land(strike)

      if (strike.explosion) {
        const t = Math.min(1, (strike.age - ANTICIPATION_DURATION) / EXPLOSION_DURATION)
        strike.explosion.position.y = strike.y - EXPLOSION_FALL * (1 - (1 - t) * (1 - t))
      }

      if (strike.age >= end) this.disposeStrike(strike)
      else alive.push(strike)
    }
    this.strikes = alive
  }

  private disposeStrike(strike: Strike): void {
    for (const mesh of [strike.anticipation, strike.arc, strike.explosion]) {
      if (!mesh) continue
      mesh.removeFromParent()
      ;(mesh.material as THREE.Material).dispose()
    }
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    for (const strike of this.strikes) this.disposeStrike(strike)
    this.strikes = []
    this.group.removeFromParent()
    this.anticipation.geometry.dispose()
    this.arc.geometry.dispose()
    this.explosion.geometry.dispose()
  }
}
