import * as THREE from 'three/webgpu'
import {
  Fn,
  atan,
  cos,
  float,
  mul,
  positionGeometry,
  screenUV,
  sign,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { REAL_SECONDS_PER_GAME_HOUR } from '../../iso'
import type { EnvContext, EnvQuality } from './context'

type TrackChannel = 'r' | 'g' | 'b'

const CHANNELS: Record<TrackChannel, THREE.Vector3> = {
  r: new THREE.Vector3(1, 0, 0),
  g: new THREE.Vector3(0, 1, 0),
  b: new THREE.Vector3(0, 0, 1),
}

/** Man is moving faster than this (world units / s) -> feet touch the ground. */
const WALK_SPEED_MIN = 0.08
/** Full trail width in world units (soft edges inside this). */
const TRAIL_WIDTH = 0.6
/** Half-width used by the snow ribbon mesh. */
const FOOT_THICKNESS = TRAIL_WIDTH * 0.5
/** Texels per world unit for the persistent trample map. */
const TRAMPLE_RES_PER_UNIT = 4
/** Spacing between stamp centres along the path (world units). */
const STAMP_STEP = TRAIL_WIDTH * 0.12
/** Trail recovers to ~5% after one in-game day. */
const FADE_DAY_SECONDS = REAL_SECONDS_PER_GAME_HOUR * 24
const FADE_END = 0.05
/** Scratch for quadratic-Bezier path stamping. */
const _bezA = new THREE.Vector2()
const _bezB = new THREE.Vector2()
const _bezC = new THREE.Vector2()
const _bezP = new THREE.Vector2()

/**
 * Man ground contact: a short additive ribbon RT (snow dents) plus a
 * world-locked trample map that flattens grass along the smoothed path and
 * fades back over about one in-game day.
 */
export class Tracks {
  readonly resolution: number
  readonly size = 40
  readonly halfSize = this.size / 2
  readonly sizeUniform = uniform(this.size)
  readonly halfSizeUniform = uniform(this.halfSize)
  /** World xz the render target is centred on. */
  readonly focusPoint = new THREE.Vector2()
  readonly focusUniform = uniform(new THREE.Vector2())

  readonly camera: THREE.OrthographicCamera
  readonly scene = new THREE.Scene()
  readonly renderTarget: THREE.RenderTarget

  /** Persistent trampling 0..1 (R8). Grass shortens / flattens from this. */
  trampleTexture: THREE.DataTexture
  private trampleData: Uint8Array
  private trampleSize = 1
  private worldSize = 1
  private readonly trampleWorldSizeUniform = uniform(1)

  private tracks: Track[] = []
  private readonly manTrack: Track
  private readonly ctx: EnvContext
  private frame = 0
  /** Last two stamp anchors — used to round bends (quadratic Bezier). */
  private readonly stampPrev = new THREE.Vector2(Infinity, Infinity)
  private readonly stampPrevPrev = new THREE.Vector2(Infinity, Infinity)
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext) {
    this.ctx = ctx
    this.resolution = ctx.quality === 'high' ? 512 : 256

    this.camera = new THREE.OrthographicCamera(-this.halfSize, this.halfSize, this.halfSize, -this.halfSize, 0.1, 10)
    this.camera.position.y = 5
    this.camera.rotation.x = -Math.PI * 0.5
    this.camera.layers.enable(1)
    this.scene.add(this.camera)

    this.renderTarget = new THREE.RenderTarget(this.resolution, this.resolution, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
    })

    this.trampleData = new Uint8Array(1)
    this.trampleTexture = this.makeTrampleTexture(this.trampleData, 1)

    this.manTrack = this.add(new Track(ctx, FOOT_THICKNESS, 'r'))
    this.ctx.ticker.events.on('tick', this.onTick, 9)
  }

  /** Resize the world-locked trample map when the island loads (keeps the same texture object for shaders). */
  setWorld(worldSize: number): void {
    const size = Math.max(1, Math.floor(worldSize))
    const next = Math.max(8, Math.floor(size * TRAMPLE_RES_PER_UNIT))
    this.worldSize = size
    this.trampleWorldSizeUniform.value = size
    if (next === this.trampleSize && this.trampleData.length === next * next) {
      this.trampleData.fill(0)
      this.resetStampHistory()
      this.trampleTexture.needsUpdate = true
      return
    }
    this.trampleSize = next
    this.trampleData = new Uint8Array(next * next)
    this.resetStampHistory()
    // Release the old GPU allocation and keep the texture used by grass/snow.
    this.trampleTexture.dispose()
    const image = this.trampleTexture.image as { data: Uint8Array; width: number; height: number }
    image.data = this.trampleData
    image.width = next
    image.height = next
    this.trampleTexture.needsUpdate = true
  }

  /** World xz → 0..1 trampling (soft path under the man). */
  trampleNode(position: THREE.Node<'vec2'>): THREE.Node<'float'> {
    const uvNode = position.div(this.trampleWorldSizeUniform)
    return texture(this.trampleTexture, uvNode).r as unknown as THREE.Node<'float'>
  }

  /** World xz -> uv of the track texture (centred on the focus point). */
  worldToUv(position: THREE.Node<'vec2'>): THREE.Node<'vec2'> {
    return position.sub(this.focusUniform).add(this.halfSizeUniform).div(this.sizeUniform) as unknown as THREE.Node<'vec2'>
  }

  add(track: Track): Track {
    this.tracks.push(track)
    this.scene.add(track.mesh)
    return track
  }

  remove(track: Track): void {
    this.tracks = this.tracks.filter((entry) => entry !== track)
    track.mesh.removeFromParent()
  }

  setQuality(_quality: EnvQuality): void {
    // Resolution is fixed at construction; low quality renders every other tick.
  }

  update(): void {
    const man = this.ctx.manWorld
    const velocity = this.ctx.manVelocity
    this.focusPoint.set(man.x, man.z)
    this.focusUniform.value.copy(this.focusPoint)
    this.camera.position.x = this.focusPoint.x
    this.camera.position.z = this.focusPoint.y

    const speed = Math.hypot(velocity.x, velocity.z)
    const onLand = this.ctx.terrain.sampleWaterDepth(man.x, man.z) < 0.02
    const touching = speed > WALK_SPEED_MIN && onLand
    this.manTrack.update(man, touching)

    this.fadeTrample(this.ctx.ticker.deltaScaled)
    if (touching) this.stampTramplePath(man.x, man.z)

    this.frame++
    if (this.ctx.quality === 'low' && this.frame % 2 === 1) return
    this.render()
  }

  private makeTrampleTexture(data: Uint8Array, size: number): THREE.DataTexture {
    const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType)
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.needsUpdate = true
    return tex
  }

  private fadeTrample(dt: number): void {
    if (this.trampleSize <= 1 || dt <= 0) return
    const factor = Math.pow(FADE_END, Math.min(1, dt / FADE_DAY_SECONDS))
    const data = this.trampleData
    let dirty = false
    for (let i = 0; i < data.length; i++) {
      const v = data[i]!
      if (v === 0) continue
      const next = Math.floor(v * factor)
      data[i] = next < 2 ? 0 : next
      dirty = true
    }
    if (dirty) this.trampleTexture.needsUpdate = true
  }

  private resetStampHistory(): void {
    this.stampPrev.set(Infinity, Infinity)
    this.stampPrevPrev.set(Infinity, Infinity)
  }

  /**
   * Soft stamps along a rounded path: with three anchors, paint the outgoing
   * half of a quadratic Bezier so corners fillet instead of mitring.
   */
  private stampTramplePath(x: number, z: number): void {
    if (this.trampleSize <= 1) return
    const prev = this.stampPrev
    const prevPrev = this.stampPrevPrev
    if (!Number.isFinite(prev.x)) {
      this.stampDisk(x, z)
      prev.set(x, z)
      return
    }
    const dist = Math.hypot(x - prev.x, z - prev.y)
    if (dist < STAMP_STEP * 0.35) {
      this.stampDisk(x, z)
      return
    }

    if (Number.isFinite(prevPrev.x)) {
      // Second half of Bezier(prevPrev, prev, curr): rounded exit from the bend.
      this.stampBezierHalf(prevPrev.x, prevPrev.y, prev.x, prev.y, x, z, 0.5, 1)
    } else {
      this.stampSegment(prev.x, prev.y, x, z)
    }

    prevPrev.copy(prev)
    prev.set(x, z)
  }

  /** Dense disks along a straight segment. */
  private stampSegment(x0: number, z0: number, x1: number, z1: number): void {
    const dx = x1 - x0
    const dz = z1 - z0
    const dist = Math.hypot(dx, dz)
    if (dist < 1e-4) {
      this.stampDisk(x1, z1)
      return
    }
    const steps = Math.max(1, Math.ceil(dist / STAMP_STEP))
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      this.stampDisk(x0 + dx * t, z0 + dz * t)
    }
  }

  /**
   * Quadratic Bezier through (ax,az) → (bx,bz) → (cx,cz), stamped for t in [t0, t1].
   * Cuts inside sharp turns so the grass wear reads as a soft curve.
   */
  private stampBezierHalf(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    cx: number,
    cz: number,
    t0: number,
    t1: number,
  ): void {
    _bezA.set(ax, az)
    _bezB.set(bx, bz)
    _bezC.set(cx, cz)
    // Approximate arc length from control polygon so step count stays dense in bends.
    const chord =
      _bezA.distanceTo(_bezB) + _bezB.distanceTo(_bezC)
    const steps = Math.max(2, Math.ceil((chord * (t1 - t0)) / STAMP_STEP))
    for (let i = 0; i <= steps; i++) {
      const t = t0 + ((t1 - t0) * i) / steps
      const u = 1 - t
      _bezP.set(
        u * u * _bezA.x + 2 * u * t * _bezB.x + t * t * _bezC.x,
        u * u * _bezA.y + 2 * u * t * _bezB.y + t * t * _bezC.y,
      )
      this.stampDisk(_bezP.x, _bezP.y)
    }
  }

  private stampDisk(x: number, z: number): void {
    const size = this.trampleSize
    const world = this.worldSize
    const res = size / world
    const cx = x * res
    const cz = z * res
    const radius = (TRAIL_WIDTH * 0.5) * res
    const rOuter = radius
    // Wide soft rim — hard cores make mitred bends look faceted.
    const rInner = radius * 0.15
    const x0 = Math.max(0, Math.floor(cx - rOuter - 1))
    const x1 = Math.min(size - 1, Math.ceil(cx + rOuter + 1))
    const z0 = Math.max(0, Math.floor(cz - rOuter - 1))
    const z1 = Math.min(size - 1, Math.ceil(cz + rOuter + 1))
    const data = this.trampleData
    for (let pz = z0; pz <= z1; pz++) {
      for (let px = x0; px <= x1; px++) {
        const d = Math.hypot(px + 0.5 - cx, pz + 0.5 - cz)
        if (d > rOuter) continue
        // Soft edge: smoothstep² falloff to 0 at the rim.
        let w = 1
        if (d > rInner) {
          const t = (d - rInner) / Math.max(1e-4, rOuter - rInner)
          const s = 1 - t * t * (3 - 2 * t)
          w = s * s
        }
        const i = pz * size + px
        const next = Math.min(255, data[i]! + Math.round(w * 180))
        if (next !== data[i]) data[i] = next
      }
    }
    this.trampleTexture.needsUpdate = true
  }

  private render(): void {
    const renderer = this.ctx.renderer as THREE.WebGPURenderer
    const state = THREE.RendererUtils.resetRendererState(renderer, {} as never)
    renderer.setRenderTarget(this.renderTarget)
    // Ribbon is redrawn each frame from the path history (snow only).
    renderer.setClearColor(0x000000, 0)
    renderer.clear(true, true, true)
    renderer.render(this.scene, this.camera)
    renderer.setRenderTarget(null)
    THREE.RendererUtils.restoreRendererState(renderer, state)
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    for (const track of this.tracks) track.dispose()
    this.tracks = []
    this.renderTarget.dispose()
    this.trampleTexture.dispose()
  }
}

/**
 * A ribbon following a point. A small data texture keeps the last N positions;
 * the vertex shader turns it into a strip of the given thickness.
 */
export class Track {
  readonly subdivisions = 160
  readonly mesh: THREE.Mesh
  readonly thickness: number

  private readonly ctx: EnvContext
  private readonly timeThrottle = 1 / 30
  private readonly distanceThrottle = 0.08
  private lastTime = 0
  private readonly lastPosition = new THREE.Vector3(Infinity, Infinity, Infinity)
  private readonly dataTexture: THREE.DataTexture
  private readonly geometry: THREE.PlaneGeometry
  private readonly material: THREE.MeshBasicNodeMaterial

  constructor(ctx: EnvContext, thickness = 1, channel: TrackChannel = 'r') {
    this.ctx = ctx
    this.thickness = thickness

    this.dataTexture = new THREE.DataTexture(
      new Float32Array(this.subdivisions * 4),
      this.subdivisions,
      1,
      THREE.RGBAFormat,
      THREE.FloatType,
    )

    this.geometry = new THREE.PlaneGeometry(1, 1, this.subdivisions, 1)
    this.geometry.translate(0.5, 0, 0)

    this.material = new THREE.MeshBasicNodeMaterial({ wireframe: false, depthTest: false, transparent: true })
    this.material.blending = THREE.AdditiveBlending

    const channelVec = vec3(CHANNELS[channel])
    const trackData = varying(vec4())

    this.material.positionNode = Fn(() => {
      const fragmentSize = float(1).div(this.subdivisions)

      const ratio = uv().x.sub(fragmentSize.mul(0.5))

      const trackUV = vec2(ratio, 0.5)
      const trackUVPrev = vec2(ratio.sub(fragmentSize), 0.5)
      trackData.assign(texture(this.dataTexture, trackUV))
      const trackDataPrev = texture(this.dataTexture, trackUVPrev)

      const angle = atan(trackData.z.sub(trackDataPrev.z), trackData.x.sub(trackDataPrev.x))

      const sideSign = sign(positionGeometry.y).mul(-1)
      const trailPosition = vec2(
        cos(angle.add(sideSign.mul(Math.PI * 0.5))),
        sin(angle.add(sideSign.mul(Math.PI * 0.5))),
      ).mul(this.thickness)

      return vec3(trackData.x.add(trailPosition.x), trackData.y, trackData.z.add(trailPosition.y))
    })()

    this.material.outputNode = Fn(() => {
      const endAlpha = uv().x.smoothstep(0.5, 1).oneMinus()
      const startAlpha = uv().x.smoothstep(0, 0.05)
      const contactAlpha = trackData.a
      const renderEdgeAlpha = mul(
        screenUV.x.remapClamp(0, 0.2, 0, 1),
        screenUV.x.remapClamp(0.8, 1, 1, 0),
        screenUV.y.remapClamp(0, 0.2, 0, 1),
        screenUV.y.remapClamp(0.8, 1, 1, 0),
      )

      // Soft lateral falloff (not a hard strip).
      const edge = uv().y.sub(0.5).abs().mul(2)
      const trackEdgeAlpha = smoothstep(1, 0.15, edge)

      const alpha = endAlpha.mul(startAlpha).mul(contactAlpha).mul(trackEdgeAlpha).mul(renderEdgeAlpha)
      return vec4(channelVec, alpha)
    })()

    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.frustumCulled = false
    this.mesh.name = 'env-track'
    // Tracks only render into the offscreen RT — never the main scene.
    this.mesh.layers.set(1)
  }

  update(position: THREE.Vector3, touching: boolean): void {
    const data = this.dataTexture.image.data as Float32Array
    if (!Number.isFinite(this.lastPosition.x)) {
      // Park every ribbon point on the first position (no contact) so the strip
      // never stretches toward the data texture's zero-initialised origin.
      for (let i = 0; i < this.subdivisions; i++) {
        data[i * 4] = position.x
        data[i * 4 + 1] = position.y
        data[i * 4 + 2] = position.z
        data[i * 4 + 3] = 0
      }
    }
    const elapsed = this.ctx.ticker.elapsed

    // Throttle by time, then by distance
    if (elapsed - this.lastTime > this.timeThrottle) {
      if (this.lastPosition.distanceTo(position) > this.distanceThrottle) {
        // Move data one "pixel"
        for (let i = this.subdivisions - 1; i >= 1; i--) {
          const i4 = i * 4
          data[i4] = data[i4 - 4]!
          data[i4 + 1] = data[i4 - 3]!
          data[i4 + 2] = data[i4 - 2]!
          data[i4 + 3] = data[i4 - 1]!
        }
        this.lastTime = elapsed
        this.lastPosition.copy(position)
      }
    }

    // Draw new position
    data[0] = position.x
    data[1] = position.y
    data[2] = position.z
    data[3] = touching ? 1 : 0

    this.dataTexture.needsUpdate = true
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    this.dataTexture.dispose()
  }
}
