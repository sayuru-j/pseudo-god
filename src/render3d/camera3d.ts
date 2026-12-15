import gsap from 'gsap'
import * as THREE from 'three/webgpu'
import type { OptimalArea } from './env/context'

const FOV = 25
const NEAR = 0.1
/** Covers a 4× map water sheet in the isometric frustum. */
const FAR = 2500
/** Closest / farthest orbit radius (wheel zoom). */
const RADIUS_MIN = 6
const RADIUS_MAX = 100
/** Folio default framing — kept at baseRatio 0.6. */
const RADIUS_DEFAULT = 21
const DEFAULT_BASE_RATIO = 0.6
const ZOOM_SENSITIVITY = 0.05
const FOLLOW_LERP = 8
const ZOOM_SMOOTH = 6
/** Pan inertia damping (higher = stops sooner). */
const PAN_DAMP = 7
/** Max coast speed after release (world units / sec). */
const PAN_INERTIA_MAX = 48

/** Map zoom ratio (0 far .. 1 near) so 0.6 still lands on RADIUS_DEFAULT. */
function ratioToRadius(ratio: number): number {
  const r = Math.min(1, Math.max(0, ratio))
  if (r >= DEFAULT_BASE_RATIO) {
    return THREE.MathUtils.lerp(
      RADIUS_DEFAULT,
      RADIUS_MIN,
      (r - DEFAULT_BASE_RATIO) / (1 - DEFAULT_BASE_RATIO),
    )
  }
  return THREE.MathUtils.lerp(RADIUS_MAX, RADIUS_DEFAULT, r / DEFAULT_BASE_RATIO)
}

export interface Camera3DOptions {
  qualityHigh: boolean
  onFollowChange?: (following: boolean) => void
}

/**
 * Folio View.js camera (perspective + spherical), minus vehicle/speed/roll.
 * Overview is our addition: fly out to fit the island, DOF strength → 0.
 */
export class Camera3D {
  readonly camera: THREE.PerspectiveCamera
  readonly focus = new THREE.Vector3()
  readonly optimalArea: OptimalArea = {
    position: new THREE.Vector3(),
    radius: 20,
    nearDistance: 10,
    farDistance: 40,
  }

  following = true
  overview = false
  orbit = false
  /** 0..1 zoom ratio (1 = closest). Folio zoom.baseRatio. */
  baseRatio = DEFAULT_BASE_RATIO
  smoothedRatio = DEFAULT_BASE_RATIO
  /** DOF strength driven by overview (1.5 normal, 0 overview). */
  dofStrength = 1.5

  private readonly desired = new THREE.Vector3()
  private readonly offset = new THREE.Vector3()
  private readonly spherical: THREE.Spherical
  private focused = false
  private panEnabled = true
  private dragging = false
  private overviewTween: gsap.core.Tween | null = null
  private overviewRadius = 80
  private storedRatio = DEFAULT_BASE_RATIO
  private orbitAngle = 0
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private readonly raycaster = new THREE.Raycaster()
  private readonly ndc = new THREE.Vector2()
  private readonly groundHit = new THREE.Vector3()
  /** World point under the cursor when the drag began (stays fixed). */
  private readonly panGrab = new THREE.Vector3()
  private readonly panVelocity = new THREE.Vector2()
  private panLastMoveAt = 0
  private readonly cornerHit = new THREE.Vector3()
  private onFollowChange: ((following: boolean) => void) | null = null

  constructor(options: Camera3DOptions) {
    this.camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR)
    const phi = Math.PI * (options.qualityHigh ? 0.27 : 0.31)
    this.spherical = new THREE.Spherical(20, phi, Math.PI * 0.25)
    this.onFollowChange = options.onFollowChange ?? null
    this.applySpherical()
  }

  setOnFollowChange(cb: (following: boolean) => void): void {
    this.onFollowChange = cb
  }

  setQualityHigh(high: boolean): void {
    this.spherical.phi = Math.PI * (high ? 0.27 : 0.31)
  }

  setWorldSize(size: number): void {
    // Fit island diagonal with margin.
    this.overviewRadius = Math.max(RADIUS_MAX + 10, size * 0.85)
  }

  setFollow(on: boolean): void {
    if (this.following === on) return
    this.following = on
    if (on) this.focused = false
    this.onFollowChange?.(on)
  }

  breakFollow(): void {
    this.setFollow(false)
  }

  isFollowing(): boolean {
    return this.following
  }

  setPanningEnabled(on: boolean): void {
    this.panEnabled = on
    if (!on) this.dragging = false
  }

  setBaseRatio(ratio: number): void {
    this.baseRatio = Math.min(1, Math.max(0, ratio))
  }

  setOrbit(on: boolean): void {
    this.orbit = on
    if (on) this.orbitAngle = this.spherical.theta
  }

  /** Current spherical framing (for cinematic save/restore). */
  getFraming(): { phi: number; theta: number; baseRatio: number } {
    return {
      phi: this.spherical.phi,
      theta: this.spherical.theta,
      baseRatio: this.baseRatio,
    }
  }

  /**
   * Apply cinematic framing. When `immediate`, snap radius/angles;
   * otherwise angles apply now and zoom still eases via `update`.
   */
  setFraming(opts: {
    phi?: number
    theta?: number
    baseRatio?: number
    immediate?: boolean
  }): void {
    if (opts.phi !== undefined) {
      this.spherical.phi = Math.min(Math.PI * 0.48, Math.max(0.05, opts.phi))
    }
    if (opts.theta !== undefined) {
      this.spherical.theta = opts.theta
      this.orbitAngle = opts.theta
    }
    if (opts.baseRatio !== undefined) {
      this.baseRatio = Math.min(1, Math.max(0, opts.baseRatio))
      if (opts.immediate) {
        this.smoothedRatio = this.baseRatio
        this.spherical.radius = ratioToRadius(this.baseRatio)
      }
    }
    this.applySpherical()
  }

  /** Snapshot + restore helpers for leaving cinematic capture. */
  captureState(): {
    phi: number
    theta: number
    baseRatio: number
    smoothedRatio: number
    following: boolean
    orbit: boolean
    overview: boolean
    focus: { x: number; y: number; z: number }
    dofStrength: number
  } {
    return {
      phi: this.spherical.phi,
      theta: this.spherical.theta,
      baseRatio: this.baseRatio,
      smoothedRatio: this.smoothedRatio,
      following: this.following,
      orbit: this.orbit,
      overview: this.overview,
      focus: { x: this.focus.x, y: this.focus.y, z: this.focus.z },
      dofStrength: this.dofStrength,
    }
  }

  restoreState(state: ReturnType<Camera3D['captureState']>): void {
    this.overviewTween?.kill()
    this.overviewTween = null
    this.overview = state.overview
    this.following = state.following
    this.orbit = state.orbit
    this.orbitAngle = state.theta
    this.baseRatio = state.baseRatio
    this.smoothedRatio = state.smoothedRatio
    this.spherical.phi = state.phi
    this.spherical.theta = state.theta
    this.spherical.radius = ratioToRadius(state.smoothedRatio)
    this.dofStrength = state.dofStrength
    this.focus.set(state.focus.x, state.focus.y, state.focus.z)
    this.focused = true
    this.applySpherical()
  }

  setOverview(on: boolean): void {
    if (this.overview === on) return
    this.overview = on
    this.overviewTween?.kill()

    const state = { r: this.spherical.radius, dof: this.dofStrength }
    if (on) {
      this.storedRatio = this.baseRatio
      this.overviewTween = gsap.to(state, {
        r: this.overviewRadius,
        dof: 0,
        duration: 1.5,
        ease: 'power2.inOut',
        onUpdate: () => {
          this.spherical.radius = state.r
          this.dofStrength = state.dof
          this.applySpherical()
        },
      })
    } else {
      const targetR = ratioToRadius(this.storedRatio)
      this.baseRatio = this.storedRatio
      this.overviewTween = gsap.to(state, {
        r: targetR,
        dof: 1.5,
        duration: 1.5,
        ease: 'power2.inOut',
        onUpdate: () => {
          this.spherical.radius = state.r
          this.dofStrength = state.dof
          this.applySpherical()
        },
        onComplete: () => {
          this.smoothedRatio = this.baseRatio
        },
      })
    }
  }

  toggleOverview(): void {
    this.setOverview(!this.overview)
  }

  resize(aspect: number): void {
    this.camera.aspect = Math.max(0.1, aspect)
    this.camera.updateProjectionMatrix()
  }

  onWheel(deltaY: number): void {
    if (this.overview) return
    this.baseRatio -= Math.sign(deltaY) * ZOOM_SENSITIVITY
    this.baseRatio = Math.min(1, Math.max(0, this.baseRatio))
  }

  attachPointer(host: HTMLElement): () => void {
    const down = (ev: PointerEvent): void => {
      if (ev.button !== 0 || !this.panEnabled || this.overview) return
      // Camera must be current before the grab raycast.
      this.applySpherical()
      if (!this.clientToGround(host, ev.clientX, ev.clientY, this.panGrab)) return
      this.dragging = true
      this.panVelocity.set(0, 0)
      this.panLastMoveAt = performance.now()
      this.breakFollow()
      host.setPointerCapture(ev.pointerId)
    }
    const move = (ev: PointerEvent): void => {
      if (!this.dragging || !this.panEnabled) return
      // Keep grab point under the cursor: focus += grab − hit, then sync camera
      // immediately so the next raycast uses the updated view (no stutter).
      if (!this.clientToGround(host, ev.clientX, ev.clientY, this.groundHit)) return
      const dx = this.panGrab.x - this.groundHit.x
      const dz = this.panGrab.z - this.groundHit.z
      if (dx === 0 && dz === 0) return
      const now = performance.now()
      const dt = Math.max(1 / 240, (now - this.panLastMoveAt) / 1000)
      this.panLastMoveAt = now
      // Blend velocity for a short coast after release.
      const vx = dx / dt
      const vz = dz / dt
      this.panVelocity.x = this.panVelocity.x * 0.55 + vx * 0.45
      this.panVelocity.y = this.panVelocity.y * 0.55 + vz * 0.45
      this.focus.x += dx
      this.focus.z += dz
      this.applySpherical()
    }
    const up = (ev: PointerEvent): void => {
      if (!this.dragging) return
      this.dragging = false
      // Clamp coast speed so a flick stays controllable.
      const speed = this.panVelocity.length()
      if (speed > PAN_INERTIA_MAX) this.panVelocity.multiplyScalar(PAN_INERTIA_MAX / speed)
      if (speed < 2) this.panVelocity.set(0, 0)
      if (host.hasPointerCapture(ev.pointerId)) host.releasePointerCapture(ev.pointerId)
    }
    host.addEventListener('pointerdown', down)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerup', up)
    host.addEventListener('pointercancel', up)
    return () => {
      host.removeEventListener('pointerdown', down)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', up)
      host.removeEventListener('pointercancel', up)
    }
  }

  pickTile(
    host: HTMLElement,
    clientX: number,
    clientY: number,
    inBounds: (x: number, y: number) => boolean,
  ): { x: number; y: number } | null {
    if (!this.clientToGround(host, clientX, clientY, this.groundHit)) return null
    const tx = Math.floor(this.groundHit.x)
    const ty = Math.floor(this.groundHit.z)
    if (!inBounds(tx, ty)) return null
    return { x: tx, y: ty }
  }

  /**
   * Per-frame: follow man, smooth zoom, orbit, update camera + optimalArea.
   * `manFocus` is the look-at point (typically man feet + 0.7).
   */
  update(manFocus: THREE.Vector3, dt: number): void {
    const safeDt = Math.max(0, dt)

    if (this.following && !this.overview) {
      this.desired.copy(manFocus)
      if (!this.focused) {
        this.focus.copy(this.desired)
        this.focused = true
      } else {
        const k = 1 - Math.exp(-FOLLOW_LERP * safeDt)
        this.focus.lerp(this.desired, k)
      }
      this.panVelocity.set(0, 0)
    } else if (!this.dragging && !this.overview) {
      // Coast after a manual pan flick.
      const spd = this.panVelocity.length()
      if (spd > 0.05) {
        this.focus.x += this.panVelocity.x * safeDt
        this.focus.z += this.panVelocity.y * safeDt
        const damp = Math.exp(-PAN_DAMP * safeDt)
        this.panVelocity.multiplyScalar(damp)
        if (this.panVelocity.lengthSq() < 0.01) this.panVelocity.set(0, 0)
      }
    }

    if (!this.overview) {
      const k = 1 - Math.exp(-ZOOM_SMOOTH * safeDt)
      this.smoothedRatio += (this.baseRatio - this.smoothedRatio) * k
      this.spherical.radius = ratioToRadius(this.smoothedRatio)
    }

    if (this.orbit && !this.overview) {
      this.orbitAngle += safeDt * 0.15
      this.spherical.theta = this.orbitAngle
    }

    this.applySpherical()
    this.updateOptimalArea()
  }

  private applySpherical(): void {
    this.offset.setFromSpherical(this.spherical)
    this.camera.position.copy(this.focus).add(this.offset)
    this.camera.lookAt(this.focus)
    this.camera.updateMatrixWorld()
  }

  private updateOptimalArea(): void {
    const cam = this.camera
    const corners = [
      new THREE.Vector2(-1, -1),
      new THREE.Vector2(1, -1),
      new THREE.Vector2(-1, 1),
      new THREE.Vector2(1, 1),
    ]
    let sumX = 0
    let sumZ = 0
    let hits = 0
    let maxR = 10
    for (const ndc of corners) {
      this.raycaster.setFromCamera(ndc, cam)
      if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.cornerHit)) continue
      sumX += this.cornerHit.x
      sumZ += this.cornerHit.z
      hits++
    }
    if (hits > 0) {
      this.optimalArea.position.set(sumX / hits, 0, sumZ / hits)
      for (const ndc of corners) {
        this.raycaster.setFromCamera(ndc, cam)
        if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.cornerHit)) continue
        maxR = Math.max(
          maxR,
          this.optimalArea.position.distanceTo(this.cornerHit),
        )
      }
    } else {
      this.optimalArea.position.set(this.focus.x, 0, this.focus.z)
      maxR = this.spherical.radius
    }
    this.optimalArea.radius = maxR

    this.raycaster.setFromCamera(new THREE.Vector2(0, -1), cam)
    const nearHit = this.raycaster.ray.intersectPlane(this.groundPlane, this.cornerHit)
    this.optimalArea.nearDistance = nearHit
      ? cam.position.distanceTo(this.cornerHit)
      : this.spherical.radius * 0.5

    this.raycaster.setFromCamera(new THREE.Vector2(0, 1), cam)
    const farHit = this.raycaster.ray.intersectPlane(this.groundPlane, this.cornerHit)
    this.optimalArea.farDistance = farHit
      ? cam.position.distanceTo(this.cornerHit)
      : this.spherical.radius * 1.5
  }

  private clientToGround(
    host: HTMLElement,
    clientX: number,
    clientY: number,
    out: THREE.Vector3,
  ): boolean {
    const rect = host.getBoundingClientRect()
    const w = rect.width || 1
    const h = rect.height || 1
    this.ndc.set(((clientX - rect.left) / w) * 2 - 1, -((clientY - rect.top) / h) * 2 + 1)
    this.raycaster.setFromCamera(this.ndc, this.camera)
    return this.raycaster.ray.intersectPlane(this.groundPlane, out) !== null
  }

  dispose(): void {
    this.overviewTween?.kill()
  }
}
