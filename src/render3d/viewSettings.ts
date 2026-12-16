import type { DayPresetName } from './env/dayCycles'
import type { EnvQuality } from './env/context'

const STORAGE_KEY = 'totpg.viewSettings.v1'

export type WeatherPreview = 'auto' | 'clear' | 'cloudy' | 'rain' | 'thunder' | 'storm'
export type TimeMode = 'auto' | DayPresetName | 'manual'

export interface ViewSettings {
  timeMode: TimeMode
  dayProgress: number
  freezeTime: boolean
  weather: WeatherPreview
  baseRatio: number
  overview: boolean
  orbit: boolean
  bloomStrength: number
  dofStrength: number
  fogEnabled: boolean
  grassQuality: EnvQuality
  windStrength: number
  windLinesEnabled: boolean
  shadowsEnabled: boolean
  /** Soft rim outline where the man is behind props / trees. */
  showManWhenHidden: boolean
  /** Dither-fade foliage near the camera→man line (canopy). */
  fadeTreesNearMan: boolean
}

export const DEFAULT_VIEW_SETTINGS: ViewSettings = {
  timeMode: 'auto',
  dayProgress: 0,
  freezeTime: false,
  weather: 'auto',
  baseRatio: 0.6,
  overview: false,
  orbit: false,
  bloomStrength: 0.25,
  dofStrength: 1.5,
  fogEnabled: true,
  grassQuality: 'high',
  windStrength: 0.5,
  windLinesEnabled: true,
  shadowsEnabled: true,
  showManWhenHidden: true,
  fadeTreesNearMan: false,
}

export function loadViewSettings(): ViewSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_VIEW_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<ViewSettings>
    return { ...DEFAULT_VIEW_SETTINGS, ...parsed }
  } catch {
    return { ...DEFAULT_VIEW_SETTINGS }
  }
}

export function saveViewSettings(settings: ViewSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    /* ignore quota */
  }
}
