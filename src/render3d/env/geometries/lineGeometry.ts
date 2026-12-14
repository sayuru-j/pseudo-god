import * as THREE from 'three/webgpu'

/**
 * Port of folio LineGeometry.js: a ribbon of two vertices per point with
 * `direction` (to the next point) and `ratio` (0..1 along the line)
 * attributes; the vertex shader widens it into a camera-facing strip.
 */
export class LineGeometry extends THREE.BufferGeometry {
  readonly parameters: { points: THREE.Vector3[] }

  constructor(points: THREE.Vector3[] = []) {
    super()

    ;(this as { type: string }).type = 'LineGeometry'
    this.parameters = { points }

    const count = points.length
    if (count < 2) return

    const positions = new Float32Array(count * 3 * 2)
    const directions = new Float32Array(count * 3 * 2)
    const ratios = new Float32Array(count * 2)
    const indices = new Uint16Array((count - 1) * 2 * 3)
    const direction = new THREE.Vector3()

    for (let i = 0; i < count; i++) {
      const i2 = i * 2
      const i6 = i * 6

      const point = points[i]!
      const nextPoint = points[Math.min(i + 1, count - 1)]!

      // Position
      positions[i6 + 0] = point.x
      positions[i6 + 1] = point.y
      positions[i6 + 2] = point.z

      positions[i6 + 3] = point.x
      positions[i6 + 4] = point.y
      positions[i6 + 5] = point.z

      // Direction (the last point has none: it keeps a zero vector)
      direction.copy(nextPoint).sub(point).normalize()

      directions[i6 + 0] = direction.x
      directions[i6 + 1] = direction.y
      directions[i6 + 2] = direction.z

      directions[i6 + 3] = direction.x
      directions[i6 + 4] = direction.y
      directions[i6 + 5] = direction.z

      // Progress
      ratios[i2 + 0] = i / (count - 1)
      ratios[i2 + 1] = i / (count - 1)

      // Index (the last point only closes the previous quad)
      if (i < count - 1) {
        const i6i = i * 6
        indices[i6i + 0] = i2 + 2
        indices[i6i + 1] = i2
        indices[i6i + 2] = i2 + 1
        indices[i6i + 3] = i2 + 1
        indices[i6i + 4] = i2 + 3
        indices[i6i + 5] = i2 + 2
      }
    }

    // Attributes
    this.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    this.setAttribute('direction', new THREE.Float32BufferAttribute(directions, 3))
    this.setAttribute('ratio', new THREE.Float32BufferAttribute(ratios, 1))
    this.setIndex(new THREE.Uint16BufferAttribute(indices, 1))
  }
}
