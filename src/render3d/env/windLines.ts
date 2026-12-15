import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  cameraProjectionMatrix,
  cameraViewMatrix,
  color,
  float,
  floor,
  modelWorldMatrix,
  mul,
  positionGeometry,
  smoothstep,
  uniform,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl'
import { createRng, type Rng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext, EnvQuality } from './context'
import { WindLineGeometry } from './geometries/windLineGeometry'
import { MeshDefaultMaterial } from './meshDefaultMaterial'

/** At most 4 ribbons on screen. */
const POOL: Record<EnvQuality, number> = { low: 3, high: 4 }
const INTERVAL_RANGE = { min: 0.45, max: 1.8 }
/** Lifetime fade-in → travel → fade-out (seconds). */
const DURATION_RANGE = { min: 2, max: 3 }
/** Travel distance along wind while alive (metres). */
const TRAVEL = 3.2
const THICKNESS = 0.028
/** Ribbon length 2–4 m (geometry baked at 3 m, slight per-line scale). */
const LINE_LENGTH = 3
const SEED_SALT = 0x71d71e5

class WindLine {
  available = true
  elapsed = 0
  duration = 2.5
  readonly thickness = uniform(THICKNESS)
  readonly progress = uniform(0)
  readonly opacity = uniform(0.35)
  readonly mesh: THREE.Mesh
  readonly start = new THREE.Vector2()
  readonly material: MeshDefaultMaterial

  constructor(ctx: EnvContext, geometry: THREE.BufferGeometry, tangentVector = vec3(0, 1, -1)) {
    // Fade in / out over the lifetime (progress 0→1).
    const fadeIn = smoothstep(0, 0.18, this.progress)
    const fadeOut = float(1).sub(smoothstep(0.72, 1, this.progress))
    const alpha = this.opacity.mul(fadeIn).mul(fadeOut)

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode: color(Palette.foam),
      normalNode: vec3(0, 1, 0),
      alphaNode: alpha,
      hasCoreShadows: false,
      hasDropShadows: false,
      hasLightBounce: false,
      hasFog: false,
      transparent: true,
      depthWrite: false,
    })

    this.material.vertexNode = Fn(() => {
      const worldPosition = modelWorldMatrix.mul(vec4(positionGeometry, 1)).toVar()
      const tangent = tangentVector.normalize()

      const ratio = attribute('ratio', 'float')
      const baseThickness = ratio.sub(0.5).abs().mul(2).oneMinus().smoothstep(0, 1)
      const remapedProgress = this.progress.mul(3).sub(1)
      const progressThickness = ratio.sub(remapedProgress).abs().oneMinus().smoothstep(0, 1)
      const finalThickness = mul(this.thickness, baseThickness, progressThickness)

      const sideStep = floor(vertexIndex.toFloat().mul(3).sub(2).div(3).mod(2)).sub(0.5)
      const sideOffset = tangent.mul(sideStep.mul(finalThickness))

      worldPosition.addAssign(vec4(sideOffset, 0))

      const viewPosition = cameraViewMatrix.mul(worldPosition)
      return cameraProjectionMatrix.mul(viewPosition)
    })()

    this.mesh = new THREE.Mesh(geometry, this.material)
    this.mesh.renderOrder = 1
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    ctx.scene.add(this.mesh)
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.material.dispose()
  }
}

/**
 * Short thin white ribbons that fade in, drift with the wind, and fade out.
 */
export class WindLines {
  private readonly geometry = new WindLineGeometry(LINE_LENGTH, 4, 0.45, 24)
  private pool: WindLine[] = []
  private readonly ctx: EnvContext
  private rng: Rng
  private nextIn = 0
  private enabled = true
  private debugVisible = false
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, seed = 1) {
    this.ctx = ctx
    this.rng = createRng((seed ^ SEED_SALT) >>> 0)
    this.buildPool(ctx.quality)
    this.nextIn = this.rollInterval()
    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  setSeed(seed: number): void {
    this.rng = createRng((seed ^ SEED_SALT) >>> 0)
    this.nextIn = this.rollInterval()
  }

  setQuality(quality: EnvQuality): void {
    if (POOL[quality] === this.pool.length) return
    for (const line of this.pool) line.dispose()
    this.pool = []
    this.buildPool(quality)
  }

  /** Hide / pause (View panel toggle or heavy rain). */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) this.hideLines()
  }

  setDebugVisible(visible: boolean): void {
    if (visible === this.debugVisible) return
    this.debugVisible = visible
    if (!visible) this.hideLines()
  }

  private hideLines(): void {
    for (const line of this.pool) {
      line.mesh.visible = false
      line.available = true
    }
  }

  private buildPool(quality: EnvQuality): void {
    for (let i = 0; i < POOL[quality]; i++) this.pool.push(new WindLine(this.ctx, this.geometry))
  }

  private rollInterval(): number {
    return INTERVAL_RANGE.min + this.rng() * (INTERVAL_RANGE.max - INTERVAL_RANGE.min)
  }

  private display(): void {
    const line = this.pool.find((entry) => entry.available)
    if (!line) return
    const ctx = this.ctx

    line.available = false
    line.elapsed = 0
    line.duration = DURATION_RANGE.min + this.rng() * (DURATION_RANGE.max - DURATION_RANGE.min)
    line.progress.value = 0
    line.opacity.value = 0.3 + this.rng() * 0.1
    line.thickness.value = THICKNESS * (0.85 + this.rng() * 0.3)

    // Length jitter 2–4 m around the 3 m geometry.
    const lenScale = (2 + this.rng() * 2) / LINE_LENGTH
    line.mesh.scale.set(1, 1, lenScale)

    const radius = Math.min(18, ctx.viewRadius * 0.55)
    line.start.set(
      ctx.focusXZ.x + (this.rng() - 0.5) * radius,
      ctx.focusXZ.y + (this.rng() - 0.5) * radius,
    )
    line.mesh.rotation.y = ctx.wind.angle
    this.place(line, 0)
    line.mesh.visible = true
  }

  private place(line: WindLine, t: number): void {
    const angle = this.ctx.wind.angle
    const travel = TRAVEL * t
    const x = line.start.x + Math.sin(angle) * travel
    const z = line.start.y + Math.cos(angle) * travel
    line.mesh.position.set(x, this.ctx.terrain.sampleSurfaceY(x, z) + 0.85, z)
  }

  update(): void {
    if (!this.enabled || !this.debugVisible) return
    const dt = this.ctx.ticker.deltaScaled

    this.nextIn -= dt
    if (this.nextIn <= 0) {
      this.display()
      this.nextIn = this.rollInterval()
    }

    for (const line of this.pool) {
      if (line.available) continue
      line.elapsed += dt
      const t = Math.min(1, line.elapsed / line.duration)
      line.progress.value = t
      this.place(line, t)
      if (t >= 1) {
        line.mesh.visible = false
        line.available = true
      }
    }
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    for (const line of this.pool) line.dispose()
    this.pool = []
    this.geometry.dispose()
  }
}
