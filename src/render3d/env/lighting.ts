import * as THREE from 'three/webgpu'
import { float, uniform } from 'three/tsl'
import { Palette } from '../palette'
import { PHI_AMPLITUDE, THETA_AMPLITUDE, gameHoursToProgress } from './dayCycles'
import type { EnvContext, EnvQuality } from './context'

/** Folio Ligthing.js base spherical (direction from focus toward the sun). */
const BASE_PHI = 0.63
const BASE_THETA = 0.72
/** Real DirectionalLight intensity at the day preset's shader intensity 1.2. */
const LIGHT_BASE_INTENSITY = 5
const DAY_SHADER_INTENSITY = 1.2

/**
 * Port of folio Ligthing.js. Direction, tint and intensity follow DayCycles.
 * Bounce colour is fixed violet `#82487f`. Shadows read violet via MeshDefaultMaterial.
 */
export class EnvLighting {
  readonly direction = new THREE.Vector3()
  readonly directionUniform = uniform(new THREE.Vector3())
  readonly colorUniform = uniform(new THREE.Color(Palette.sun))
  readonly intensityUniform = uniform(DAY_SHADER_INTENSITY)

  readonly lightBounceEdgeLow = uniform(float(-1))
  readonly lightBounceEdgeHigh = uniform(float(1))
  readonly lightBounceDistance = uniform(float(1.5))
  readonly lightBounceMultiplier = uniform(float(1))
  readonly bounceColor = uniform(new THREE.Color(Palette.bounce))

  readonly shadowColor = uniform(new THREE.Color(Palette.shadow))
  /** Debug / unused — source material blends shadow at full strength. */
  readonly shadowGain = uniform(float(1))
  readonly shadowTint = uniform(float(0.4))
  readonly coreShadowEdgeLow = uniform(float(-0.25))
  readonly coreShadowEdgeHigh = uniform(float(1))

  readonly light: THREE.DirectionalLight
  near = 1
  shadowBias = -0.001
  shadowNormalBias = 0.1
  enabled = true

  private readonly ctx: EnvContext
  private mapSize = 2048
  private shadowRadius = 3
  private readonly spherical = new THREE.Spherical(1, BASE_PHI, BASE_THETA)
  private readonly right = new THREE.Vector3()
  private readonly up = new THREE.Vector3()
  private readonly focus = new THREE.Vector3()
  private readonly prevDirection = new THREE.Vector3(Number.NaN, 0, 0)
  private readonly prevFocus = new THREE.Vector3(Number.NaN, 0, 0)
  private readonly onTick = (): void => this.update()
  private loggedLightness = false

  constructor(ctx: EnvContext) {
    this.ctx = ctx

    this.direction.setFromSpherical(this.spherical).normalize()
    this.directionUniform.value.copy(this.direction)

    this.light = new THREE.DirectionalLight(0xffffff, LIGHT_BASE_INTENSITY)
    this.light.castShadow = true
    this.ctx.scene.add(this.light)
    this.ctx.scene.add(this.light.target)

    this.setQuality(ctx.quality)
    this.update()
    this.ctx.ticker.events.on('tick', this.onTick, 9)
  }

  setQuality(quality: EnvQuality): void {
    this.mapSize = quality === 'high' ? 2048 : 512
    // Match source lighting: high 3, low 2 — soft but not a purple wash.
    this.shadowRadius = quality === 'high' ? 3 : 2
    this.updateShadow()
  }

  setShadowsEnabled(on: boolean): void {
    this.enabled = on
    this.light.castShadow = on
  }

  /** Re-fit the shadow frustum to `viewRadius` (folio optimalArea.radius). */
  updateShadow(): void {
    const radius = this.ctx.viewRadius
    const shadow = this.light.shadow
    shadow.camera.top = radius
    shadow.camera.right = radius
    shadow.camera.bottom = -radius
    shadow.camera.left = -radius
    shadow.camera.near = this.near
    shadow.camera.far = this.near + radius * 2
    shadow.bias = this.shadowBias
    shadow.normalBias = this.shadowNormalBias
    shadow.radius = this.shadowRadius
    shadow.camera.updateProjectionMatrix()
    if (shadow.mapSize.x !== this.mapSize) {
      shadow.mapSize.set(this.mapSize, this.mapSize)
      shadow.map?.dispose()
      shadow.map = null
    }
  }

  update(): void {
    const radius = this.ctx.viewRadius
    this.applyDayCycles()
    this.directionUniform.value.copy(this.direction)

    this.focus.set(this.ctx.focusXZ.x, 1, this.ctx.focusXZ.y)
    // Snap the shadow frustum centre to whole texels in light space so continuous
    // sun motion (and camera follow) does not shimmer shadow edges.
    const texel = (radius * 2) / Math.max(1, this.mapSize)
    this.right.crossVectors(this.direction, THREE.Object3D.DEFAULT_UP).normalize().negate()
    this.up.crossVectors(this.right, this.direction).normalize()
    const fx = this.focus.dot(this.right)
    const fy = this.focus.dot(this.up)
    this.focus
      .addScaledVector(this.right, Math.round(fx / texel) * texel - fx)
      .addScaledVector(this.up, Math.round(fy / texel) * texel - fy)

    this.light.position.copy(this.direction).multiplyScalar(radius + this.near).add(this.focus)
    this.light.target.position.copy(this.focus)
    this.light.target.updateMatrixWorld()
    this.light.shadow.autoUpdate = true
    // Refresh the shadow map whenever sun direction or snapped focus moves.
    if (
      !this.prevDirection.equals(this.direction) ||
      !this.prevFocus.equals(this.focus)
    ) {
      this.light.shadow.needsUpdate = true
      this.prevDirection.copy(this.direction)
      this.prevFocus.copy(this.focus)
    }
  }

  private applyDayCycles(): void {
    const cycles = this.ctx.dayCycles
    const phi = BASE_PHI + (cycles?.sunPhiOffset ?? 0)
    const theta = BASE_THETA + (cycles?.sunThetaOffset ?? 0)
    this.spherical.set(1, Math.min(Math.PI * 0.49, Math.max(0.05, phi)), theta)
    this.direction.setFromSpherical(this.spherical).normalize()

    if (!cycles) return

    const intensity = cycles.lightIntensity * (1 + cycles.flash)
    this.colorUniform.value.copy(cycles.lightColor)
    this.intensityUniform.value = intensity
    this.shadowColor.value.copy(cycles.shadowColor)
    // Bounce stays folio violet — not the day-cycle shadow colour.
    this.bounceColor.value.set(Palette.bounce)

    this.light.color.copy(cycles.lightColor)
    this.light.intensity = LIGHT_BASE_INTENSITY * (intensity / DAY_SHADER_INTENSITY)
    this.logLightness1030()
  }

  /**
   * Final MeshDefault lightness at 10:30 = sun colour × intensity.
   * Core shadow on flat ground is `direction.y` through smoothstep(1, -0.25).
   */
  private logLightness1030(): void {
    if (!import.meta.env.DEV || this.loggedLightness) return
    this.loggedLightness = true
    const progress = gameHoursToProgress(10.5)
    const sun = new THREE.Color(Palette.sun)
    const intensity = 1.2
    const lit = sun.clone().multiplyScalar(intensity)
    const nDotL = this.direction.y
    const edge = (nDotL - 1) / (-0.25 - 1)
    const t = Math.min(1, Math.max(0, edge))
    const core = t * t * (3 - 2 * t)
    console.info(
      `[render3d] lightness @ 10:30 progress=${progress.toFixed(4)} sun=#ffd2c2 intensity=${intensity} finalRGB=${lit.r.toFixed(3)},${lit.g.toFixed(3)},${lit.b.toFixed(3)} shadow=#6d3fff coreEdges=-0.25..1 flatGroundCoreMix=${core.toFixed(3)} toneMapping=NoToneMapping exposure=1`,
    )
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.light.removeFromParent()
    this.light.target.removeFromParent()
    this.light.dispose()
  }
}

// Re-export amplitudes so callers that imported from lighting keep compiling.
export { PHI_AMPLITUDE, THETA_AMPLITUDE }
