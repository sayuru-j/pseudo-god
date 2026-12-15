import * as THREE from 'three/webgpu'
import { mix, rangeFogFactor, smoothstep, uniform, viewportUV } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'

const HAZE_NEAR_OFFSET = 0.48
const HAZE_FAR_OFFSET = 0.65

/**
 * Depth fog + day-cycle colours. Near/far match Bruno Fog.js:
 * frustum distance + day-cycle near/far ratios. No extra density.
 */
export class EnvFog {
  readonly colorA = uniform(new THREE.Color(Palette.fog))
  readonly colorB = uniform(new THREE.Color(Palette.fogB))
  readonly bandStart = uniform(0.15)
  readonly bandEnd = uniform(0.85)

  readonly color: THREE.Node<'vec3'>
  readonly near = uniform(10)
  readonly far = uniform(30)
  readonly strength: THREE.Node<'float'>

  nearRatio = 0.315
  farRatio = 1.25
  enabled = true

  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext) {
    this.ctx = ctx

    // Horizon band: colorA near the ground line → colorB toward the sky.
    const colorMix = smoothstep(this.bandStart, this.bandEnd, viewportUV.y)
    this.color = mix(this.colorA, this.colorB, colorMix) as unknown as THREE.Node<'vec3'>
    this.ctx.scene.backgroundNode = this.color

    this.strength = rangeFogFactor(this.near, this.far)

    this.update()
    this.ctx.ticker.events.on('tick', this.onTick, 10)
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    this.ctx.scene.backgroundNode = on ? this.color : null
  }

  update(): void {
    if (!this.enabled) {
      this.near.value = 1e6
      this.far.value = 1e6 + 1
      return
    }

    const cycles = this.ctx.dayCycles
    if (cycles) {
      this.colorA.value.copy(cycles.fogColorA)
      this.colorB.value.copy(cycles.fogColorB)
      this.nearRatio = cycles.fogNearRatio
      this.farRatio = cycles.fogFarRatio
    }

    const area = this.ctx.optimalArea
    if (area && area.nearDistance != null && area.farDistance != null) {
      // Keep more of the visible scene clear, then blend into the sky.
      const amplitude = area.farDistance - area.nearDistance
      this.near.value = area.nearDistance + (this.nearRatio + HAZE_NEAR_OFFSET) * amplitude
      this.far.value = area.nearDistance + (this.farRatio + HAZE_FAR_OFFSET) * amplitude
      return
    }

    const radius = this.ctx.viewRadius
    this.near.value = radius * (this.nearRatio + HAZE_NEAR_OFFSET)
    this.far.value = radius * (this.farRatio + HAZE_FAR_OFFSET)
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    if (this.ctx.scene.backgroundNode === this.color) this.ctx.scene.backgroundNode = null
  }
}
