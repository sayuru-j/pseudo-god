import * as THREE from 'three/webgpu'
import { Fn, texture, uniform, vec2 } from 'three/tsl'
import type { EnvContext } from './context'

/**
 * Port of folio Wind.js. No weather coupling: `strength` is a plain uniform
 * (default 0.45) that callers may set directly.
 */
export class Wind {
  readonly angle = Math.PI * 0.6
  readonly direction = uniform(new THREE.Vector2(Math.sin(this.angle), Math.cos(this.angle)))
  readonly positionFrequency = uniform(0.5)
  readonly strength = uniform(0.45)
  readonly localTime = uniform(0)
  timeFrequency = 0.1

  /** vec2 wind displacement (world xz) for a world xz position. */
  readonly offsetNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec2'>

  private readonly ctx: EnvContext
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext) {
    this.ctx = ctx

    this.offsetNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const perlin = this.ctx.noises.perlin
      const remapedPosition = position.mul(this.positionFrequency)

      const noiseUv1 = remapedPosition.xy.mul(0.2).add(this.direction.mul(this.localTime)).xy
      const noise1 = texture(perlin, noiseUv1).r.sub(0.5)

      const noiseUv2 = remapedPosition.xy.mul(0.1).add(this.direction.mul(this.localTime.mul(0.2))).xy
      const noise2 = texture(perlin, noiseUv2).r.sub(0.5)

      const intensity = noise2.add(noise1)

      return vec2(this.direction.mul(intensity).mul(this.strength))
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.Node<'vec2'>

    this.ctx.ticker.events.on('tick', this.onTick, 9)
  }

  setStrength(value: number): void {
    this.strength.value = value
  }

  update(): void {
    this.localTime.value += this.ctx.ticker.deltaScaled * this.timeFrequency * this.strength.value
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
  }
}
