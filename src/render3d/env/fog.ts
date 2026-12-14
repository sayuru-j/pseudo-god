import * as THREE from 'three/webgpu'
import { mix, rangeFogFactor, smoothstep, uniform, viewportUV } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'

/**
 * Depth fog + day-cycle colours. Sky is a horizontal band so the preset
 * gradient stays uniform. Near/far use day ratios on the frustum amplitude,
 * then push further out with camera distance so a larger island only gets a
 * light far-edge tint (not a cyan wall at midday).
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
  private readonly focus = new THREE.Vector3()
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

    this.focus.set(this.ctx.focusXZ.x, 0, this.ctx.focusXZ.y)
    const camDist = this.ctx.camera.position.distanceTo(this.focus)

    const area = this.ctx.optimalArea
    if (area && area.nearDistance != null && area.farDistance != null) {
      const amplitude = Math.max(1, area.farDistance - area.nearDistance)
      // Source Fog.js ratios on the frustum, then bias toward the far half so
      // midday cyan/lavender is a horizon haze only.
      let near = area.nearDistance + this.nearRatio * amplitude
      let far = area.nearDistance + this.farRatio * amplitude
      const farBias = Math.max(camDist * 0.72, area.nearDistance + amplitude * 0.6)
      near = Math.max(near, farBias)
      far = Math.max(far, near + Math.max(amplitude * 0.4, camDist * 0.35))
      this.near.value = near
      this.far.value = far
      return
    }

    const radius = this.ctx.viewRadius
    this.near.value = camDist + radius * Math.max(0.55, this.nearRatio)
    this.far.value = camDist + radius * Math.max(1.15, this.farRatio)
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    if (this.ctx.scene.backgroundNode === this.color) this.ctx.scene.backgroundNode = null
  }
}
