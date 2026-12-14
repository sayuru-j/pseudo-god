import { uniform } from 'three/tsl'
import type { EnvContext } from './context'
import { SEA_LEVEL } from './terrain'
import { WaterSurface } from './waterSurface'

/**
 * Port of folio Water.js: the shared water level / thickness uniforms, plus the
 * `WaterSurface` that draws the sea and freshwater. Folio's physics, ice and
 * weather coupling are intentionally dropped.
 */
export class Water {
  readonly surfaceElevation = SEA_LEVEL
  readonly surfaceElevationUniform = uniform(SEA_LEVEL)
  readonly surfaceThicknessUniform = uniform(0.013)
  readonly surface: WaterSurface

  constructor(ctx: EnvContext) {
    this.surface = new WaterSurface(ctx, this)
  }

  /** View-follow sea; `size` ignored (kept for Environment.setWorld). */
  setWorld(size: number): void {
    this.surface.setWorld(size)
  }

  /** Call when `viewRadius` changes so the sheet still fills the frustum. */
  fitToView(): void {
    this.surface.fitToView()
  }

  dispose(): void {
    this.surface.dispose()
  }
}
