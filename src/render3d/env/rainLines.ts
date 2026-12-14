import * as THREE from 'three/webgpu'
import { Fn, attribute, color, fract, mod, step, uniform, vec2, vec3 } from 'three/tsl'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

const COUNTS: Record<EnvQuality, number> = { low: 512, high: 2048 }
const SEED_SALT = 0x4a1c5
/** Eased rain strength: seconds to ~63% of a step. */
const FADE_SECONDS = 2.5

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const remapClamp = (v: number, a: number, b: number, c: number, d: number): number =>
  lerp(c, d, Math.min(1, Math.max(0, (v - a) / (b - a))))

/**
 * Port of folio RainLines.js. Thin slanted quads fall in a looping box around
 * the focus; vertex shader only (no compute). Folio read `weather.rain`; here
 * the strength is eased from the sim flags passed to `setWeather`
 * (storming -> 1, raining -> 0.55, else 0). Snow variants are dropped
 * (`snow.ts` handles snowing separately).
 */
export class RainLines {
  count: number
  speed = 0.25

  readonly thickness = uniform(0.015)
  readonly elevation = uniform(20)
  readonly incline = uniform(0.2)
  readonly size = uniform(1)
  readonly center = uniform(new THREE.Vector2())
  readonly length = uniform(2)
  readonly localTime = uniform(0)
  readonly visibleRatio = uniform(0)

  /** Smoothed 0..1 rain strength. */
  intensity = 0

  mesh: THREE.Mesh | null = null
  geometry: THREE.BufferGeometry | null = null
  material: MeshDefaultMaterial | null = null

  private target = 0
  private snowTarget = 0
  /** Smoothed 0..1 share of flakes instead of rain streaks. */
  private snowRatio = 0
  private seed: number
  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.seed = seed
    this.count = COUNTS[ctx.quality]
    this.build()
    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  /**
   * Sim weather flags: `storming` is the heavy case, `raining` the light one.
   * `snowing` (optional) turns the same lines into slow short flakes.
   */
  setWeather(raining: boolean, storming: boolean, snowing = false): void {
    const wet = storming || raining
    this.target = storming ? 1 : raining ? 0.55 : snowing ? 0.4 : 0
    this.snowTarget = snowing && !wet ? 1 : 0
  }

  setSeed(seed: number): void {
    if (seed === this.seed) return
    this.seed = seed
    this.rebuild()
  }

  setQuality(quality: EnvQuality): void {
    const count = COUNTS[quality]
    if (count === this.count) return
    this.count = count
    this.rebuild()
  }

  private rebuild(): void {
    this.teardown()
    this.build()
  }

  private build(): void {
    const ctx = this.ctx
    const count = this.count
    this.size.value = ctx.viewRadius * 2

    // Geometry: `count` quads, per-line random position (0..1 in the box) and phase.
    const rng = createRng((this.seed ^ SEED_SALT) >>> 0)
    const positionArray = new Float32Array(count * 4 * 3)
    const offsetArray = new Float32Array(count * 4 * 2)
    const randomArray = new Float32Array(count * 4)
    const indexArray = new Uint16Array(count * 6)

    for (let lineIndex = 0; lineIndex < count; lineIndex++) {
      const x = rng()
      const z = rng()
      const random = rng()

      for (let vertexIndex = 0; vertexIndex < 4; vertexIndex++) {
        const positionIndex = (lineIndex * 4 + vertexIndex) * 3
        positionArray[positionIndex + 0] = x
        positionArray[positionIndex + 1] = 0
        positionArray[positionIndex + 2] = z

        const offsetIndex = (lineIndex * 4 + vertexIndex) * 2
        offsetArray[offsetIndex + 0] = vertexIndex === 0 || vertexIndex === 1 ? 1 : 0
        offsetArray[offsetIndex + 1] = vertexIndex === 0 || vertexIndex === 3 ? 1 : 0

        randomArray[lineIndex * 4 + vertexIndex] = random
      }

      indexArray[lineIndex * 6 + 0] = lineIndex * 4 + 0
      indexArray[lineIndex * 6 + 1] = lineIndex * 4 + 3
      indexArray[lineIndex * 6 + 2] = lineIndex * 4 + 2

      indexArray[lineIndex * 6 + 3] = lineIndex * 4 + 2
      indexArray[lineIndex * 6 + 4] = lineIndex * 4 + 1
      indexArray[lineIndex * 6 + 5] = lineIndex * 4 + 0
    }

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positionArray, 3))
    geometry.setAttribute('offset', new THREE.Float32BufferAttribute(offsetArray, 2))
    geometry.setAttribute('random', new THREE.Float32BufferAttribute(randomArray, 1))
    geometry.index = new THREE.Uint16BufferAttribute(indexArray, 1)
    this.geometry = geometry

    const material = new MeshDefaultMaterial(ctx, {
      colorNode: color(Palette.foam),
      normalNode: vec3(0, 1, 0),
      transparent: true,
      wireframe: false,
      hasCoreShadows: true,
      hasDropShadows: false,
      hasLightBounce: false,
      hasFog: false,
    })
    this.material = material

    material.positionNode = Fn(() => {
      const newPosition = attribute('position', 'vec3').toVar()
      const offset = attribute('offset', 'vec2')
      const random = attribute('random', 'float')
      const tangent = vec2(0.707, -0.707)

      // Loop
      newPosition.xz.mulAssign(this.size)
      newPosition.xz.subAssign(this.center)
      const halfSize = this.size.mul(0.5)
      newPosition.x.assign(mod(newPosition.x.add(halfSize), this.size).sub(halfSize))
      newPosition.z.assign(mod(newPosition.z.add(halfSize), this.size).sub(halfSize))
      newPosition.xz.addAssign(this.center)

      // Thickness
      newPosition.xz.addAssign(tangent.mul(offset.x.mul(this.thickness)))

      // Elevation
      const progress = this.localTime.add(random).mod(1)
      newPosition.y.assign(this.elevation.add(this.length)) // Move to the top + length
      newPosition.y.subAssign(this.length.mul(offset.y.oneMinus())) // Offset the bottom part
      newPosition.y.subAssign(progress.mul(this.elevation.add(this.length))) // Move down with progress
      newPosition.y.assign(newPosition.y.clamp(0, this.elevation)) // Clamp between top and bottom

      // Visible ratio
      const visible = step(this.visibleRatio, fract(random.mul(99)))
      newPosition.y.addAssign(visible.mul(99))

      // Incline
      newPosition.xz.addAssign(tangent.mul(newPosition.y.mul(this.incline).mul(-1)))

      return newPosition
    })()

    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.y = -0.3
    mesh.frustumCulled = false
    mesh.renderOrder = 1
    mesh.visible = false
    mesh.name = 'env-rain'
    ctx.scene.add(mesh)
    this.mesh = mesh
  }

  update(): void {
    const mesh = this.mesh
    if (!mesh) return
    const dt = this.ctx.ticker.deltaScaled

    // Ease the strength towards the sim flag target.
    this.intensity += (this.target - this.intensity) * (1 - Math.exp(-dt / FADE_SECONDS))
    if (Math.abs(this.target - this.intensity) < 1e-3) this.intensity = this.target

    this.snowRatio += (this.snowTarget - this.snowRatio) * (1 - Math.exp(-dt / FADE_SECONDS))
    // Folio: 1 - (1 - snow)^4 blends rain streaks into short, slow flakes.
    const flakes = 1 - Math.pow(1 - Math.max(this.snowRatio, 0), 4)

    const wind = Math.min(1, Math.max(0, this.ctx.wind.strength.value))
    this.visibleRatio.value = this.intensity * this.intensity
    this.length.value = lerp(remapClamp(this.intensity, 0, 1, 1, 3), 0.03, flakes)
    this.speed = lerp(remapClamp(this.intensity, 0, 1, 0.2, 0.4), 0.05, flakes)
    this.incline.value = remapClamp(wind, 0, 1, 0.1, 0.4)

    mesh.visible = this.visibleRatio.value > 0.00001
    if (!mesh.visible) return

    this.size.value = this.ctx.viewRadius * 2
    this.center.value.copy(this.ctx.focusXZ)
    this.localTime.value += dt * this.speed
  }

  private teardown(): void {
    this.mesh?.removeFromParent()
    this.mesh = null
    this.geometry?.dispose()
    this.geometry = null
    this.material?.dispose()
    this.material = null
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.teardown()
  }
}
