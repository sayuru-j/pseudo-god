import { Events } from './events'
import type { EnvTicker } from './context'

/**
 * Folio Ticker without gsap / uniforms / waits.
 * `update(elapsedMs)` advances time and triggers `tick`.
 */
export class Ticker implements EnvTicker {
  elapsed = 0
  delta = 1 / 60
  readonly maxDelta = 1 / 30
  scale = 1
  deltaScaled = this.delta * this.scale
  elapsedScaled = 0
  readonly events = new Events()

  update(elapsedMs: number): void {
    const elapsedSeconds = elapsedMs / 1000
    this.delta = Math.max(0, Math.min(elapsedSeconds - this.elapsed, this.maxDelta))
    this.elapsed = elapsedSeconds
    this.deltaScaled = this.delta * this.scale
    this.elapsedScaled += this.deltaScaled
    this.events.trigger('tick')
  }
}
