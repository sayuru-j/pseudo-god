import gsap from 'gsap'
import * as THREE from 'three/webgpu'
import type { OptimalArea } from './env/context'

const FOV = 25
const NEAR = 0.1
/** Covers a 4× map water sheet in the isometric frustum. */
const FAR = 2500
/** Closest orbit radius (wheel zoom-in). */
const RADIUS_MIN = 6
/** Folio mid framing radius at {@link DEFAULT_BASE_RATIO}. */
const RADIUS_MID_DEFAULT = 21
const DEFAULT_BASE_RATIO = 0.6
const ZOOM_SENSITIVITY = 0.05
/** Pinch scale→zoom: fingers apart zooms in (matches wheel toward user). */
const PINCH_ZOOM_SENSITIVITY = 0.9
const FOLLOW_LERP = 8
const ZOOM_SMOOTH = 6
/** Pan inertia damping (higher = stops sooner). */
const PAN_DAMP = 7
/** Max coast speed after release (world units / sec). */
const PAN_INERTIA_MAX = 48
/**
 * Orbit radius per map tile at max zoom-out: frames the whole map with a small
 * margin, while staying inside the usual 4× ocean sheet (edge never visible).
 */
const FIT_RADIUS_PER_TILE = 1.05
/** Absolute ceiling so huge Adventure maps do not push FAR. */
const RADIUS_MAX_CAP = 180
/** The island-centred ocean spans four map widths. */
const OCEAN_HALF_EXTENT_PER_TILE = 2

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
  /** Farthest orbit radius (baseRatio 0); derived from loaded map size. */
  private radiusMax = 100
  /** Radius at {@link DEFAULT_BASE_RATIO}. */
  private radiusMid = RADIUS_MID_DEFAULT
  private worldSize = 40

  constructor(options: Camera3DOptions) {
    this.camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR)
    void options.qualityHigh
    // Same tilt for high/low graphics — use the low-quality angle for both.
    const phi = Math.PI * 0.31
    this.spherical = new THREE.Spherical(20, phi, Math.PI * 0.25)
    this.onFollowChange = options.onFollowChange ?? null
    this.applySpherical()
  }

  setOnFollowChange(cb: (following: boolean) => void): void {
    this.onFollowChange = cb
  }

  /** Graphics quality no longer changes camera tilt (kept for API compat). */
  setQualityHigh(_high: boolean): void {
    /* intentionally no-op — framing stays on the low-quality phi */
  }

  /**
   * Clamp max zoom-out from the loaded map size so the island fits with a
   * small margin and the ocean sheet edge stays off-screen. Zoom-in unchanged.
   */
  setWorldSize(size: number): void {
    this.worldSize = Math.max(1, size)
    this.radiusMax = THREE.MathUtils.clamp(
      this.worldSize * FIT_RADIUS_PER_TILE,
      RADIUS_MIN + 8,
      RADIUS_MAX_CAP,
    )
    this.radiusMid = Math.min(RADIUS_MID_DEFAULT, this.radiusMax * 0.9)
    this.overviewRadius = this.radiusMax * 1.02
    this.baseRatio = this.clampRatio(this.baseRatio)
    this.smoothedRatio = this.clampRatio(this.smoothedRatio)
    if (!this.overview) {
      this.spherical.radius = this.ratioToRadius(this.smoothedRatio)
      this.applySpherical()
    }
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
    this.baseRatio = this.clampRatio(ratio)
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
      this.baseRatio = this.clampRatio(opts.baseRatio)
      if (opts.immediate) {
        this.smoothedRatio = this.baseRatio
        this.spherical.radius = this.ratioToRadius(this.baseRatio)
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
    this.baseRatio = this.clampRatio(state.baseRatio)
    this.smoothedRatio = this.clampRatio(state.smoothedRatio)
    this.spherical.phi = state.phi
    this.spherical.theta = state.theta
    this.spherical.radius = this.ratioToRadius(this.smoothedRatio)
    this.dofStrength = state.dofStrength
    this.focus.set(state.focus.x, state.focus.y, state.focus.z)
    this.focused = true
    this.applySpherical()
  }

  setOverview(on: boolean, immediate = false): void {
    if (this.overview === on && !immediate) return
    const wasOverview = this.overview
    const wasAnimating = this.overviewTween?.isActive() ?? false
    this.overview = on
    this.overviewTween?.kill()
    this.overviewTween = null

    if (immediate) {
      if (on && !wasOverview) this.storedRatio = this.baseRatio
      if (!on && wasOverview) this.baseRatio = this.clampRatio(this.storedRatio)
      this.smoothedRatio = this.baseRatio
      this.spherical.radius = on ? this.overviewRadius : this.ratioToRadius(this.baseRatio)
      if (on || wasOverview || wasAnimating) this.dofStrength = on ? 0 : 1.5
      this.applySpherical()
      return
    }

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
      const targetR = this.ratioToRadius(this.storedRatio)
      this.baseRatio = this.clampRatio(this.storedRatio)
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
    this.baseRatio = this.clampRatio(this.baseRatio)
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

    // Pinch-to-zoom (tablet / phone) — same baseRatio as mouse wheel.
    const pinchPointers = new Map<number, { x: number; y: number }>()
    let pinchDist0 = 0
    let pinchRatio0 = this.baseRatio
    let pinching = false
    const resetPinch = (): void => {
      const [first, second] = pinchPointers.values()
      pinching = !!(first && second)
      pinchDist0 = first && second
        ? Math.hypot(first.x - second.x, first.y - second.y)
        : 0
      pinchRatio0 = this.baseRatio
    }
    const pinchDown = (ev: PointerEvent): void => {
      if (ev.pointerType === 'mouse') return
      pinchPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
      if (pinchPointers.size === 2) {
        this.dragging = false
        resetPinch()
      }
    }
    const pinchMove = (ev: PointerEvent): void => {
      if (!pinchPointers.has(ev.pointerId)) return
      pinchPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
      if (!pinching || pinchPointers.size < 2 || this.overview) return
      const pts = [...pinchPointers.values()]
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y)
      if (pinchDist0 < 10) {
        resetPinch()
        return
      }
      const scale = dist / pinchDist0
      this.baseRatio = this.clampRatio(
        pinchRatio0 + (scale - 1) * PINCH_ZOOM_SENSITIVITY,
      )
    }
    const pinchUp = (ev: PointerEvent): void => {
      if (pinchPointers.delete(ev.pointerId)) resetPinch()
    }

    host.addEventListener('pointerdown', down)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerup', up)
    host.addEventListener('pointercancel', up)
    host.addEventListener('pointerdown', pinchDown)
    host.addEventListener('pointermove', pinchMove)
    host.addEventListener('pointerup', pinchUp)
    host.addEventListener('pointercancel', pinchUp)
    host.addEventListener('lostpointercapture', pinchUp)
    return () => {
      host.removeEventListener('pointerdown', down)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', up)
      host.removeEventListener('pointercancel', up)
      host.removeEventListener('pointerdown', pinchDown)
      host.removeEventListener('pointermove', pinchMove)
      host.removeEventListener('pointerup', pinchUp)
      host.removeEventListener('pointercancel', pinchUp)
      host.removeEventListener('lostpointercapture', pinchUp)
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
      this.spherical.radius = this.ratioToRadius(this.smoothedRatio)
    }

    if (this.orbit && !this.overview) {
      this.orbitAngle += safeDt * 0.15
      this.spherical.theta = this.orbitAngle
    }

    this.applySpherical()
    this.updateOptimalArea()
  }

  private clampRatio(ratio: number): number {
    return Math.min(1, Math.max(0, ratio))
  }

  /** Map zoom ratio (0 far .. 1 near) using the current map's radius budget. */
  private ratioToRadius(ratio: number): number {
    const r = this.clampRatio(ratio)
    if (r >= DEFAULT_BASE_RATIO) {
      return THREE.MathUtils.lerp(
        this.radiusMid,
        RADIUS_MIN,
        (r - DEFAULT_BASE_RATIO) / (1 - DEFAULT_BASE_RATIO),
      )
    }
    const span = DEFAULT_BASE_RATIO > 1e-6 ? DEFAULT_BASE_RATIO : 1
    return THREE.MathUtils.lerp(this.radiusMax, this.radiusMid, r / span)
  }

  private applySpherical(): void {
    const { radius, phi, theta } = this.spherical
    this.offset.setFromSphericalCoords(Math.min(radius, this.oceanSafeRadius(phi)), phi, theta)
    this.camera.position.copy(this.focus).add(this.offset)
    this.camera.lookAt(this.focus)
    this.camera.updateMatrixWorld()
  }

  private oceanSafeRadius(phi: number): number {
    const halfFov = Math.tan(THREE.MathUtils.degToRad(this.camera.getEffectiveFOV() * 0.5))
    const horizontalFov = halfFov * this.camera.aspect
    const sin = Math.sin(phi)
    const cos = Math.cos(phi)
    const cornerDown = cos - halfFov * sin
    if (cornerDown <= 0) return RADIUS_MIN

    // The upper corners have the farthest ground reach. Use their radial
    // reach so the same cap is safe at every azimuth, including during orbit.
    const centre = this.worldSize * 0.5
    const focusOffset = Math.max(Math.abs(this.focus.x - centre), Math.abs(this.focus.z - centre))
    const clearance = this.worldSize * OCEAN_HALF_EXTENT_PER_TILE - focusOffset - 0.5
    const reachFromHeight = Math.max(0, this.focus.y) *
      Math.hypot(horizontalFov, sin + halfFov * cos)
    const reachPerRadius = Math.hypot(horizontalFov * cos, halfFov)
    return Math.max(RADIUS_MIN, (clearance * cornerDown - reachFromHeight) / reachPerRadius)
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
