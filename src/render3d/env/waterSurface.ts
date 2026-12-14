import * as THREE from 'three/webgpu'
import { Fn, abs, float, fract, mix, positionWorld, sin, smoothstep, texture, uniform, vec2 } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import type { Water } from './water'

/** NDC corners used to measure the ground footprint of the camera frustum. */
const FRUSTUM_CORNERS = [
  new THREE.Vector2(-1, -1),
  new THREE.Vector2(1, -1),
  new THREE.Vector2(-1, 1),
  new THREE.Vector2(1, 1),
] as const

/**
 * Infinite sea plane: scaled to the camera ground footprint, xz snapped each
 * tick. Depth colour uses the palette; foam and fine noise stay in the shallow
 * band only — deep water is a smooth gradient with subtle large ripples.
 */
export class WaterSurface {
  readonly geometry: THREE.PlaneGeometry
  readonly material: MeshDefaultMaterial
  readonly mesh: THREE.Mesh

  readonly time = uniform(0)
  readonly manPosition = uniform(new THREE.Vector3(0, 100, 0))
  readonly rippleStrength = uniform(1)
  readonly foamColor = uniform(new THREE.Color(Palette.foam))
  readonly seaShallow = uniform(new THREE.Color(Palette.seaShallow))
  readonly seaDeep = uniform(new THREE.Color(Palette.seaDeep))
  /** Warm shore tint mixed in at very shallow depth. */
  readonly seaShore = uniform(new THREE.Color(Palette.seaShore))
  /** Freshwater: a little paler / greener than open sea. */
  readonly freshShallow = uniform(new THREE.Color(Palette.grassVariation))
  readonly freshDeep = uniform(new THREE.Color(Palette.rockShaded))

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

    const colorNode = Fn(() => {
      const xz = positionWorld.xz

      // Terrain: depth01 (B), freshwater flag (A), real depth under this fragment.
      const data = terrain.terrainNode(xz)
      const fresh = data.a
      const localDepth = water.surfaceElevationUniform.sub(terrain.elevationNode(xz))

      // Smooth depth gradient — no fine speckles in the deep.
      const depthSlow = texture(perlin, xz.mul(0.012)).r.sub(0.5)
      const depth = data.b.add(depthSlow.mul(0.04)).clamp(0, 1)
      // Shallow #5bc2b9 → deep #13375f; warm shore only at the waterline.
      const seaDepth = mix(this.seaShallow, this.seaDeep, smoothstep(0.05, 0.9, depth))
      const shoreMix = smoothstep(0.12, 0.0, depth).mul(0.5)
      const seaColor = mix(seaDepth, this.seaShore, shoreMix)
      const freshColor = mix(this.freshShallow, this.freshDeep, smoothstep(0.1, 0.65, depth))
      const base = mix(seaColor, freshColor, fresh).toVar()

      // Shallow band mask: foam / fine noise only where depth < 0.3.
      const shallow = float(1).sub(smoothstep(0.18, 0.32, depth))

      // Deep: subtle large-scale ripples only.
      const scrollSlow = wind.direction.mul(wind.localTime.mul(0.55))
      const deepRipple = texture(perlin, xz.mul(0.028).add(scrollSlow)).r
      base.addAssign(deepRipple.sub(0.5).mul(0.035).mul(this.rippleStrength).mul(float(1).sub(shallow.mul(0.5))))

      // Shallow: finer ripples + foam glints (gated by shallow mask).
      const amplitude = this.rippleStrength.mul(mix(1, 0.35, fresh)).mul(shallow)
      const scroll = wind.direction.mul(wind.localTime.mul(2.2))
      const ripple1 = texture(perlin, xz.mul(0.14).add(scroll)).r
      const ripple2 = texture(perlin, xz.mul(0.32).sub(scroll.mul(0.7)).add(vec2(0.5, 0.25))).r
      const ripples = ripple1.mul(0.6).add(ripple2.mul(0.4))
      base.addAssign(ripples.sub(0.5).mul(0.1).mul(amplitude))
      const glint = smoothstep(0.66, 0.78, ripples).mul(amplitude)
      base.assign(mix(base, this.foamColor, glint.mul(0.16)))

      // Rings around the man when he is at the water's edge.
      const toMan = xz.sub(this.manPosition.xz).length()
      const manNearWater = smoothstep(1.0, 0.25, this.manPosition.y.sub(water.surfaceElevationUniform))
      const manFalloff = smoothstep(1.7, 0.2, toMan)
      const ringWave = sin(toMan.mul(15).sub(this.time.mul(4.5))).mul(0.5).add(0.5)
      const ring = smoothstep(0.72, 0.9, ringWave).mul(manFalloff).mul(manNearWater).mul(shallow)
      base.assign(mix(base, this.foamColor, ring.mul(0.55)))

      // Shore foam line (kept) — waterline band + slow outward pulse, shallow only.
      const depthNoise = texture(perlin, xz.mul(0.045)).r.sub(0.5)
      const edge = localDepth.add(depthNoise.mul(0.05))
      const foamBand = smoothstep(0.06, 0.018, edge)
      const phase = fract(this.time.mul(0.11).add(depthNoise.mul(0.6)))
      const pulseCentre = phase.mul(0.16).add(0.05)
      const pulse = smoothstep(0.03, 0.0, abs(edge.sub(pulseCentre))).mul(float(1).sub(phase)).mul(0.7)
      const foam = foamBand.add(pulse).clamp(0, 1).mul(mix(1, 0.6, fresh)).mul(shallow)
      base.assign(mix(base, this.foamColor, foam))

      return base
    })()

    this.material = new MeshDefaultMaterial(ctx, {
      colorNode,
      hasCoreShadows: false,
      hasDropShadows: true,
      hasLightBounce: false,
      hasFog: true,
      depthWrite: true,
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
