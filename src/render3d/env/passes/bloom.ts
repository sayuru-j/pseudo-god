import type { Node } from 'three/webgpu'
import { bloom as createBloomNode } from 'three/addons/tsl/display/BloomNode.js'
import type BloomNode from 'three/addons/tsl/display/BloomNode.js'
import type { EnvQuality } from '../context'

/** Folio Rendering.js bloom defaults. */
/** Folio Rendering.js bloom threshold. */
export const BLOOM_THRESHOLD = 1
export const BLOOM_STRENGTH = 0.25
export const BLOOM_SMOOTH_WIDTH = 1

export type { BloomNode }

export interface BloomOptions {
  quality?: EnvQuality
  threshold?: number
  strength?: number
  smoothWidth?: number
}

/**
 * Folio-style Unreal bloom over a scene colour node.
 * High quality uses 5 mips; low uses 2 (same as folio quality levels).
 */
export function createBloom(input: Node | Node<'vec4'>, options: BloomOptions = {}): BloomNode {
  const pass = createBloomNode(input as Node<'vec4'>)
  const high = (options.quality ?? 'high') === 'high'
  // Internal mip count — not on the public d.ts, but set by folio.
  ;(pass as BloomNode & { _nMips: number })._nMips = high ? 5 : 2
  pass.threshold.value = options.threshold ?? BLOOM_THRESHOLD
  pass.strength.value = options.strength ?? BLOOM_STRENGTH
  pass.smoothWidth.value = options.smoothWidth ?? BLOOM_SMOOTH_WIDTH
  return pass
}
