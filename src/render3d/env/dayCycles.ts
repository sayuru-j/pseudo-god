import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'

/**
 * Day-cycle lighting keyed off the sim clock (or a View-panel lock).
 * Preset colour values are fixed — do not retune them here.
 *
 * Progress 0 is noon (full day):
 *   progress = ((hours - 12) / 24 + 1) % 1
 * Check: 12:00→0 day, 18:00→0.25 dusk, ~05:10→~0.71 (toward dawn), ~07:40→~0.82 (toward day).
 */

export type DayPresetName = 'day' | 'dusk' | 'night' | 'dawn'

/** Clock hours for View-panel presets (lighting lock targets). */
export const PRESET_HOURS: Record<DayPresetName, number> = {
  day: 12,
  dusk: 18,
  night: 0,
  dawn: 5,
}

interface DayPreset {
  lightColor: THREE.Color
  lightIntensity: number
  shadowColor: THREE.Color
  fogColorA: THREE.Color
  fogColorB: THREE.Color
  fogNearRatio: number
  fogFarRatio: number
  nightness: number
}

function preset(
  light: string,
  intensity: number,
  shadow: string,
  fogA: string,
  fogB: string,
  near: number,
  far: number,
  nightness: number,
): DayPreset {
  return {
    lightColor: new THREE.Color(light),
    lightIntensity: intensity,
    shadowColor: new THREE.Color(shadow),
    fogColorA: new THREE.Color(fogA),
    fogColorB: new THREE.Color(fogB),
    fogNearRatio: near,
    fogFarRatio: far,
    nightness,
  }
}

/** Named lighting presets (exact hex / ratios). */
export const PRESETS: Record<DayPresetName, DayPreset> = {
  day: preset(Palette.sun, 1.2, Palette.shadow, Palette.fog, Palette.fogB, 0.315, 1.25, 0),
  dusk: preset(Palette.duskLight, 1.2, Palette.duskShadow, Palette.duskFogA, Palette.duskFogB, 0, 1.25, 0.45),
  night: preset(Palette.nightLight, 3.8, Palette.nightShadow, Palette.nightFogA, Palette.nightFogB, -0.85, 1, 1),
  dawn: preset(Palette.dawnLight, 1.2, Palette.dawnShadow, Palette.dawnFogA, Palette.dawnFogB, 0.3, 1.25, 0.35),
}

interface Keyframe {
  stop: number
  preset: DayPreset
}

/** Cycle keyframe stops (progress domain). */
const KEYFRAMES: Keyframe[] = [
  { stop: 0.0, preset: PRESETS.day },
  { stop: 0.15, preset: PRESETS.day },
  { stop: 0.25, preset: PRESETS.dusk },
  { stop: 0.35, preset: PRESETS.night },
  { stop: 0.6, preset: PRESETS.night },
  { stop: 0.8, preset: PRESETS.dawn },
  { stop: 0.9, preset: PRESETS.day },
  { stop: 1.0, preset: PRESETS.day },
]

/** Sun spherical swing amplitudes around the base direction. */
export const THETA_AMPLITUDE = 1.25
export const PHI_AMPLITUDE = 0.62

const NOON_HOURS = 12
const NIGHT_START = 0.25
const NIGHT_END = 0.7

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function smoothstep(value: number, min: number, max: number): number {
  const t = Math.min(1, Math.max(0, (value - min) / (max - min || 1)))
  return t * t * (3 - 2 * t)
}

/** Absolute game hours → cycle progress in [0,1), with 0 = noon. */
export function gameHoursToProgress(gameHours: number): number {
  const hours = ((gameHours % 24) + 24) % 24
  return (((hours - NOON_HOURS) / 24) + 1) % 1
}

/** Cycle progress [0,1) → clock hours in [0, 24), with 0 = noon. */
export function progressToGameHours(progress: number): number {
  const p = ((progress % 1) + 1) % 1
  return (p * 24 + NOON_HOURS) % 24
}

export class DayCycles {
  /** 0..1, 0 = noon. Exposed for chronicle / view panel. */
  progress = 0
  gameHours = NOON_HOURS

  readonly lightColor = new THREE.Color(Palette.sun)
  lightIntensity = PRESETS.day.lightIntensity
  readonly shadowColor = new THREE.Color(Palette.shadow)
  readonly fogColorA = new THREE.Color(Palette.fog)
  readonly fogColorB = new THREE.Color(Palette.fogB)
  fogNearRatio = PRESETS.day.fogNearRatio
  fogFarRatio = PRESETS.day.fogFarRatio
  nightness = 0

  sunThetaOffset = 0
  sunPhiOffset = 0

  storm = 0
  flash = 0

  readonly nightUniform = uniform(0)
  readonly stormUniform = uniform(0)

  /** When true, ignore sim clock updates (View panel freeze). */
  frozen = false
  /** When set, progress is forced to this value (manual override). */
  manualProgress: number | null = null

  private stormTarget = 0
  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext) {
    this.ctx = ctx
    this.evaluate()
    this.ctx.ticker.events.on('tick', this.onTick, 8)
  }

  /** Alias for view / chronicle consumers. */
  get dayProgress(): number {
    return this.progress
  }

  get isNight(): boolean {
    const p = this.progress
    return p >= NIGHT_START && p < NIGHT_END
  }

  /**
   * Drive the cycle from display time. Pass interpolated hours
   * (`sim.gameHours + hourAcc`) so the sun moves every frame, not once per tick.
   * `force` bypasses View-panel freeze / manual lock (empty Play clock).
   */
  setGameHours(hours: number, force = false): void {
    if (!Number.isFinite(hours)) return
    this.gameHours = hours
    if (!force && (this.frozen || this.manualProgress !== null)) return
    if (force) {
      this.manualProgress = null
      this.frozen = false
    }
    this.progress = gameHoursToProgress(hours)
  }

  /**
   * Lock lighting to a named clock preset (Day 12:00, Dusk 18:00,
   * Night 00:00, Dawn 05:00). Sim clock can keep running.
   */
  setPreset(name: DayPresetName): void {
    const progress = gameHoursToProgress(PRESET_HOURS[name])
    this.manualProgress = progress
    this.progress = progress
    this.frozen = true
  }

  setManualProgress(value: number | null): void {
    if (value === null) {
      this.manualProgress = null
      if (!this.frozen) this.progress = gameHoursToProgress(this.gameHours)
      return
    }
    this.manualProgress = Math.min(1, Math.max(0, value))
    this.progress = this.manualProgress
  }

  setFrozen(on: boolean): void {
    this.frozen = on
    if (!on && this.manualProgress === null) {
      this.progress = gameHoursToProgress(this.gameHours)
    }
  }

  setStorm(target: number): void {
    this.stormTarget = Math.min(1, Math.max(0, target))
  }

  update(): void {
    const dt = this.ctx.ticker.deltaScaled
    this.storm += (this.stormTarget - this.storm) * (1 - Math.exp(-0.7 * dt))
    if (Math.abs(this.storm - this.stormTarget) < 1e-3) this.storm = this.stormTarget
    this.flash = Math.max(0, this.flash - dt * 4)
    if (this.manualProgress !== null) this.progress = this.manualProgress
    this.evaluate()
  }

  private evaluate(): void {
    const p = this.progress
    let prevIndex = 0
    for (let i = 0; i < KEYFRAMES.length; i++) {
      if (KEYFRAMES[i]!.stop <= p) prevIndex = i
    }
    const prev = KEYFRAMES[prevIndex]!
    const next = KEYFRAMES[Math.min(KEYFRAMES.length - 1, prevIndex + 1)]!
    const mix = prev === next ? 0 : smoothstep(p, prev.stop, next.stop)
    const a = prev.preset
    const b = next.preset

    this.lightColor.lerpColors(a.lightColor, b.lightColor, mix)
    this.shadowColor.lerpColors(a.shadowColor, b.shadowColor, mix)
    this.fogColorA.lerpColors(a.fogColorA, b.fogColorA, mix)
    this.fogColorB.lerpColors(a.fogColorB, b.fogColorB, mix)
    this.lightIntensity = lerp(a.lightIntensity, b.lightIntensity, mix)
    this.fogNearRatio = lerp(a.fogNearRatio, b.fogNearRatio, mix)
    this.fogFarRatio = lerp(a.fogFarRatio, b.fogFarRatio, mix)
    this.nightness = lerp(a.nightness, b.nightness, mix)

    const storm = this.storm
    if (storm > 0) {
      this.lightIntensity *= 1 - 0.3 * storm
      this.fogNearRatio -= 0.15 * storm
      this.fogFarRatio -= 0.25 * storm
    }

    // Progress offset 9/16 on the day-cycle angle for sun swing.
    const angle = (p + 9 / 16) * Math.PI * 2
    this.sunThetaOffset = Math.sin(-angle) * THETA_AMPLITUDE
    this.sunPhiOffset = (1 - Math.cos(angle)) * 0.5 * PHI_AMPLITUDE

    this.nightUniform.value = this.nightness
    this.stormUniform.value = storm
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
  }
}
