import * as THREE from 'three/webgpu'
import { color, uniform } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import { Foliage } from './foliage'

/**
 * Port of folio Bushes.js. One foliage cluster per reference
 * (`position` = cluster centre, `scale.x` = cluster size).
 */
export class Bushes {
  readonly colorANode = uniform(color(Palette.oakLeafA))
  readonly colorBNode = uniform(color(Palette.oakLeafB))
  readonly foliage: Foliage

  constructor(ctx: EnvContext, references: THREE.Object3D[] = [], seed = 1) {
    this.foliage = new Foliage(ctx, references, this.colorANode, this.colorBNode, false, seed)
  }

  rebuild(references: THREE.Object3D[], seed?: number): void {
    this.foliage.setReferences(references, seed)
  }

  dispose(): void {
    this.foliage.dispose()
  }
}
