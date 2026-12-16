import * as THREE from 'three/webgpu'
import type { Man } from '../man'
import type { World } from '../world'
import { ManDisplayLoco, type LocoState } from './manDisplayLoco'

const FOOT_BONES = [
  'mixamorigLeftToeBase',
  'mixamorigRightToeBase',
  'mixamorigLeftFoot',
  'mixamorigRightFoot',
] as const

/** Prefer the skull tip, then head, then neck (Mixamo naming). */
const HEAD_BONES = [
  'mixamorigHeadTop_End',
  'mixamorigHead',
  'HeadTop_End',
  'Head',
  'mixamorigNeck',
] as const

/**
 * Sole owner of the man root transform (position / yaw).
 * Call `beginFrame` after the sim tick, then run the animation mixer, then
 * `endFrame` to pin hip root-motion and log feet vs terrain.
 */
export class ManController {
  private readonly loco = new ManDisplayLoco()
  private readonly feet = new THREE.Vector3()
  private readonly hipsRest = new THREE.Vector3()
  private readonly _footWorld = new THREE.Vector3()
  private readonly _headWorld = new THREE.Vector3()

  private model: THREE.Object3D | null = null
  private hips: THREE.Object3D | null = null
  private head: THREE.Object3D | null = null
  private grounded = false
  private heightLogAcc = 0
  private terrainY = 0
  private yaw = Math.PI / 4
  private readonly group: THREE.Group

  constructor(group: THREE.Group) {
    this.group = group
  }

  reset(seed: number): void {
    this.loco.reset(seed)
    this.grounded = false
    this.heightLogAcc = 0
  }

  /** Bind the mounted GLB (or null for low-poly). Captures hips rest pose. */
  setVisualRoot(model: THREE.Object3D | null): void {
    this.model = model
    this.hips = model?.getObjectByName('mixamorigHips') ?? null
    this.head = null
    if (model) {
      for (const name of HEAD_BONES) {
        const bone = model.getObjectByName(name)
        if (bone) {
          this.head = bone
          break
        }
      }
    }
    if (this.hips) this.hipsRest.copy(this.hips.position)
    this.grounded = false
  }

  get feetWorld(): THREE.Vector3 {
    return this.feet
  }

  /**
   * Live head (or neck) world position from the current pose.
   * Falls back to a standing estimate above the feet when no bone is bound.
   */
  headWorld(out = this._headWorld): THREE.Vector3 {
    if (this.head) {
      this.group.updateMatrixWorld(true)
      this.head.getWorldPosition(out)
      return out
    }
    return out.set(this.feet.x, this.feet.y + 1.85, this.feet.z)
  }

  get displayTileX(): number {
    return this.feet.x - 0.5
  }

  get displayTileY(): number {
    return this.feet.z - 0.5
  }

  get yawRad(): number {
    return this.yaw
  }

  /**
   * Free-move pose for empty Play (WASD). Writes the root transform once;
   * call instead of `beginFrame` when there is no sim tile path.
   */
  setPose(
    tileX: number,
    tileY: number,
    yaw: number,
    sampleSurfaceY: (x: number, z: number) => number,
  ): void {
    const wx = tileX + 0.5
    const wz = tileY + 0.5
    this.terrainY = sampleSurfaceY(wx, wz)
    this.feet.set(wx, this.terrainY, wz)
    this.yaw = yaw
    this.group.position.copy(this.feet)
    this.group.rotation.set(0, this.yaw, 0)
  }

  /**
   * Advance loco and write the root transform once.
   * Must be the only code that sets `group.position` / `group.rotation`.
   */
  beginFrame(
    man: Man,
    world: World,
    dt: number,
    simSpeed: number,
    scared: boolean,
    sampleSurfaceY: (x: number, z: number) => number,
    allowAnimationTravel: boolean,
  ): LocoState {
    const loco = this.loco.update(man, world, dt, simSpeed, scared, allowAnimationTravel)
    const wx = loco.x + 0.5
    const wz = loco.y + 0.5
    this.terrainY = sampleSurfaceY(wx, wz)
    this.feet.set(wx, this.terrainY, wz)
    this.yaw = loco.yaw

    // ── single writer ──────────────────────────────────────────────
    this.group.position.copy(this.feet)
    this.group.rotation.set(0, this.yaw, 0)
    // scale is owned at construction time only — never rewritten here
    // ───────────────────────────────────────────────────────────────

    return loco
  }

  /**
   * After AnimationMixer.update: kill horizontal hip root motion only.
   * Leave hips.y to the clip so sleep/die can lie down.
   */
  endFrame(dt: number): void {
    if (this.hips) {
      this.hips.position.x = this.hipsRest.x
      this.hips.position.z = this.hipsRest.z
    }
    if (!this.grounded) this.groundFeetOnce()
    this.logFeetVsTerrain(dt)
  }

  /** Shift model local Y so the lowest foot bone sits on the group origin. */
  private groundFeetOnce(): void {
    if (!this.model || !this.group) return
    this.group.updateMatrixWorld(true)
    let minFoot = Infinity
    for (const name of FOOT_BONES) {
      const bone = this.model.getObjectByName(name)
      if (!bone) continue
      bone.getWorldPosition(this._footWorld)
      minFoot = Math.min(minFoot, this._footWorld.y)
    }
    if (!Number.isFinite(minFoot)) {
      this.grounded = true
      return
    }
    const scaleY = Math.max(1e-6, this.group.scale.y)
    // Want foot world Y == group.position.y (terrain).
    this.model.position.y += (this.group.position.y - minFoot) / scaleY
    this.grounded = true
  }

  private logFeetVsTerrain(dt: number): void {
    this.heightLogAcc += dt
    if (this.heightLogAcc < 1) return
    this.heightLogAcc = 0
    this.group.updateMatrixWorld(true)
    // Lowest mesh point (works for standing feet and lying torso).
    let lowest = this.group.position.y
    if (this.model) {
      const box = new THREE.Box3().setFromObject(this.model)
      if (Number.isFinite(box.min.y)) lowest = box.min.y
    }
    const dy = lowest - this.terrainY
    console.info(
      `[render3d] meshMinY=${lowest.toFixed(3)} terrainY=${this.terrainY.toFixed(3)} dy=${dy.toFixed(3)} (sleep want |dy|<0.08)`,
    )
  }
}
