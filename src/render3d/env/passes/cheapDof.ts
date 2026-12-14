import * as THREE from 'three/webgpu'
import { Fn, mix, uniform, uv } from 'three/tsl'
import { hashBlur } from 'three/addons/tsl/display/hashBlur.js'
import type { EnvQuality } from '../context'

/** Blur starts this far from the centre row (uv units) and is full at `END`. */
const START = 0.2
const END = 0.5
/** Max blur radius (uv units). */
const AMOUNT = 0.003
/** Hash-blur taps: folio high = 25, low = 8. */
const REPEATS_HIGH = 25
const REPEATS_LOW = 8
/**
 * Folio View.js tweens this toward 1.5. Bruno's CheapDOFNode has no strength
 * uniform — the live mix is the tilt mask alone — so 1.5 here means "full
 * Bruno tilt", not `tilt × 1.5` (that was over-blurring top/bottom).
 */
const DEFAULT_STRENGTH = 1.5

export interface CheapDofOptions {
  quality?: EnvQuality
  strength?: number
}

/**
 * Port of folio cheapDOF.js: tilt-shift blur that grows towards the top and
 * bottom of the screen. Returns a handle with uniforms + `setStrength`.
 */
export class CheapDof {
  readonly node: THREE.Node<'vec4'>
  readonly start: THREE.UniformNode<'float'>
  readonly end: THREE.UniformNode<'float'>
  readonly amount: THREE.UniformNode<'float'>
  readonly repeats: THREE.UniformNode<'float'>
  readonly strength: THREE.UniformNode<'float'>
  /** Viewport v of the camera target (0.5 = Bruno's screen centre). */
  readonly center: THREE.UniformNode<'float'>

  constructor(input: THREE.TextureNode | THREE.Node, options: CheapDofOptions = {}) {
    this.start = uniform(START)
    this.end = uniform(END)
    this.amount = uniform(AMOUNT)
    this.repeats = uniform(options.quality === 'low' ? REPEATS_LOW : REPEATS_HIGH)
    this.strength = uniform(options.strength ?? DEFAULT_STRENGTH)
    this.center = uniform(0.5)

    const start = this.start
    const end = this.end
    const amount = this.amount
    const repeats = this.repeats
    const strength = this.strength
    // renderOutput / PassNode come through as untyped Node; hashBlur wants a texture-like input.
    const tex = input as THREE.TextureNode

    this.node = Fn(() => {
      // Bruno cheapDOF.js: blur grows from the focus row (default screen centre).
      // View.js tweens strength to 1.5 for "on" and 0 for off — 1.5 is full tilt, not ×1.5.
      const tilt = uv().y.sub(this.center).abs().smoothstep(start, end)
      const mixAmt = tilt.mul(strength.div(DEFAULT_STRENGTH)).clamp(0, 1)

      const blurOutput = hashBlur(tex, mixAmt.mul(amount), {
        repeats,
        premultipliedAlpha: true,
      })

      return mix(tex, blurOutput, mixAmt)
    })() as unknown as THREE.Node<'vec4'>
  }

  setStrength(s: number): void {
    this.strength.value = s
  }

  setQuality(quality: EnvQuality): void {
    this.repeats.value = quality === 'high' ? REPEATS_HIGH : REPEATS_LOW
  }
}

/** Factory matching folio's `cheapDOF(node)` export. */
export function cheapDof(
  input: THREE.TextureNode | THREE.Node,
  options?: CheapDofOptions,
): CheapDof {
  return new CheapDof(input, options)
}
