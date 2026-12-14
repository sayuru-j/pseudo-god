import * as THREE from 'three/webgpu'
import { createRng } from '../../worldgen'

const RESOLUTION = 128

/**
 * Procedural stand-in for folio's foliage SDF: R = soft signed-distance-like
 * falloff of a lumpy leaf cluster (1 inside, 0 outside, black at the border so
 * rotated UVs clamp to "empty"). Nearest-filtered like the original.
 */
export function createFoliageSdfTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = RESOLUTION
  canvas.height = RESOLUTION
  const context = canvas.getContext('2d')
  if (!context) throw new Error('foliageTexture: 2d canvas unavailable')

  // A main blob plus a few satellite lobes, deterministic.
  const rng = createRng(0x70114ae)
  const lobes: { x: number; y: number; r: number }[] = [{ x: 0.5, y: 0.5, r: 0.36 }]
  const lobeCount = 6
  for (let i = 0; i < lobeCount; i++) {
    const angle = (i / lobeCount) * Math.PI * 2 + (rng() - 0.5) * 0.6
    const distance = 0.1 + rng() * 0.08
    lobes.push({
      x: 0.5 + Math.cos(angle) * distance,
      y: 0.5 + Math.sin(angle) * distance,
      r: 0.16 + rng() * 0.08,
    })
  }

  const image = context.createImageData(RESOLUTION, RESOLUTION)
  for (let py = 0; py < RESOLUTION; py++) {
    for (let px = 0; px < RESOLUTION; px++) {
      const x = (px + 0.5) / RESOLUTION
      const y = (py + 0.5) / RESOLUTION

      // Union of discs: best (1 - normalised distance) across lobes.
      let value = 0
      for (const lobe of lobes) {
        const d = Math.hypot(x - lobe.x, y - lobe.y) / lobe.r
        value = Math.max(value, 1 - d)
      }
      // Soft edge, then lift so the alpha cut lands near the lobe outline.
      value = Math.min(1, Math.max(0, value * 2.2))
      const smooth = value * value * (3 - 2 * value)
      const byte = Math.round(smooth * 255)

      const i = (py * RESOLUTION + px) * 4
      image.data[i] = byte
      image.data[i + 1] = byte
      image.data[i + 2] = byte
      image.data[i + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)

  const texture = new THREE.CanvasTexture(canvas)
  texture.minFilter = THREE.NearestFilter
  texture.magFilter = THREE.NearestFilter
  texture.generateMipmaps = false
  texture.colorSpace = THREE.NoColorSpace
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.needsUpdate = true
  return texture
}
