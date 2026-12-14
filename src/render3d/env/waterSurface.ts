import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  float,
  fract,
  mix,
  positionWorld,
  smoothstep,
  texture,
  uniform,
} from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import type { Water } from './water'

/** Metres of water column that map to full deep colour. */
const DEEP_METRES = 1.5
/** Shallow band stays turquoise and lets the sand show through. */
const SHALLOW_METRES = 0.15

/** NDC corners used to measure the ground footprint of the camera frustum. */
const FRUSTUM_CORNERS = [
  new THREE.Vector2(-1, -1),
  new THREE.Vector2(1, -1),
  new THREE.Vector2(-1, 1),
  new THREE.Vector2(1, 1),
] as const

/**
 * Infinite sea plane: scaled to the camera ground footprint, xz snapped each
 * tick. Colour from depth (sea level − terrain height): shallow #5bc2b9 with
 * sand showing through, fading to deep #13375f at 1.5 m+. Thin foam only at
 * the waterline. Sea and inland ponds share this material.
 */
export class WaterSurface {
  readonly geometry: THREE.PlaneGeometry
  readonly material: MeshDefaultMaterial
  readonly mesh: THREE.Mesh

  readonly time = uniform(0)
  readonly manPosition = uniform(new THREE.Vector3(0, 100, 0))
  readonly foamColor = uniform(new THREE.Color(Palette.foam))
  readonly seaShallow = uniform(new THREE.Color(Palette.seaShallow))
  readonly seaDeep = uniform(new THREE.Color(Palette.seaDeep))

  private readonly ctx: EnvContext
  private readonly surfaceY: number
  private readonly seaPlane: THREE.Plane
  private readonly raycaster = new THREE.Raycaster()
  private readonly hit = new THREE.Vector3()
  private readonly center = new THREE.Vector2()
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, water: Water) {
    this.ctx = ctx
    this.surfaceY = water.surfaceElevation
    // THREE.Plane: normal·point + constant = 0 → y = surfaceY ⇒ constant = -surfaceY
    this.seaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.surfaceY)

    this.geometry = new THREE.PlaneGeometry(1, 1, 1, 1)
    this.geometry.rotateX(-Math.PI * 0.5)

    const terrain = ctx.terrain
    const perlin = ctx.noises.perlin
    const wind = ctx.wind

    // Shared depth for colour + alpha (same continuous heightfield as the mesh).
    const localDepthNode = Fn(() => {
      const elev = terrain.elevationNode(positionWorld.xz)
      return water.surfaceElevationUniform.sub(elev)
    })()

    const colorNode = Fn(() => {
      const xz = positionWorld.xz
      const localDepth = localDepthNode
      localDepth.lessThan(0.004).discard()

      // 0..1 depth mix: turquoise through ~0.15 m, deep navy by 1.5 m.
      const depth01 = localDepth.div(DEEP_METRES).clamp(0, 1)
      const depthMix = smoothstep(SHALLOW_METRES / DEEP_METRES, 0.85, depth01)
      const rgb = mix(this.seaShallow, this.seaDeep, depthMix).toVar()

      // Large soft ripples only — no white glint blobs on open water.
      const scrollSlow = wind.direction.mul(wind.localTime.mul(0.4))
      const deepRipple = texture(perlin, xz.mul(0.022).add(scrollSlow)).r
      rgb.addAssign(deepRipple.sub(0.5).mul(0.028).mul(depthMix.add(0.25)))

      // Thin soft foam line where depth ≈ 0 (shore / pond edge only).
      const depthNoise = texture(perlin, xz.mul(0.05)).r.sub(0.5)
      const edge = localDepth.add(depthNoise.mul(0.04))
      const foamBand = smoothstep(0.07, 0.012, edge)
      const phase = fract(this.time.mul(0.1).add(depthNoise.mul(0.5)))
      const pulseCentre = phase.mul(0.12).add(0.04)
      const pulse = smoothstep(0.025, 0.0, abs(edge.sub(pulseCentre)))
        .mul(float(1).sub(phase))
        .mul(0.55)
      const foam = foamBand.add(pulse).clamp(0, 1)
      rgb.assign(mix(rgb, this.foamColor, foam.mul(0.85)))

      // Stay ≤ 1 so bloom ignores the sheet.
      return rgb
    })()

    const alphaNode = Fn(() => {
      const localDepth = localDepthNode
      const depth01 = localDepth.div(DEEP_METRES).clamp(0, 1)
      const depthMix = smoothstep(SHALLOW_METRES / DEEP_METRES, 0.85, depth01)
      // Shallow alpha lets sand show through; deep stays mostly opaque.
      return mix(float(0.55), float(0.92), depthMix)
    })()

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode,
      alphaNode,
      transparent: true,
      hasCoreShadows: false,
      hasDropShadows: false,
      hasLightBounce: false,
      hasFog: true,
      depthWrite: false,
      depthTest: true,
      alphaTest: 0.02,
    })

    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.name = 'env-water'
    this.mesh.castShadow = false
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
    this.mesh.position.y = this.surfaceY
    this.mesh.renderOrder = 1
    ctx.scene.add(this.mesh)

    this.fitToView()
    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  /**
   * Cover the camera frustum on the sea plane (folio `optimalArea.radius * 2`).
   * Falls back to `viewRadius` if a corner ray misses.
   */
  fitToView(): void {
    const cam = this.ctx.camera
    let sumX = 0
    let sumZ = 0
    let hits = 0
    let maxR = this.ctx.viewRadius

    for (const ndc of FRUSTUM_CORNERS) {
      this.raycaster.setFromCamera(ndc, cam)
      if (!this.raycaster.ray.intersectPlane(this.seaPlane, this.hit)) continue
      sumX += this.hit.x
      sumZ += this.hit.z
      hits++
    }

    if (hits > 0) {
      this.center.set(sumX / hits, sumZ / hits)
      for (const ndc of FRUSTUM_CORNERS) {
        this.raycaster.setFromCamera(ndc, cam)
        if (!this.raycaster.ray.intersectPlane(this.seaPlane, this.hit)) continue
        const dx = this.hit.x - this.center.x
        const dz = this.hit.z - this.center.y
        maxR = Math.max(maxR, Math.hypot(dx, dz))
      }
    } else {
      this.center.copy(this.ctx.focusXZ)
    }

    // Small margin so fog can soften the sheet edge instead of a hard cut.
    this.mesh.scale.setScalar(maxR * 1.08 * 2)
    this.mesh.position.set(this.center.x, this.surfaceY, this.center.y)
  }

  /** Kept for Environment.setWorld; size no longer drives the plane. */
  setWorld(_size: number): void {
    this.fitToView()
  }

  update(): void {
    this.time.value += this.ctx.ticker.deltaScaled
    this.manPosition.value.copy(this.ctx.manWorld)

    // Re-measure every tick: zoom / aspect / focus all move the footprint.
    this.fitToView()
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
  }
}
