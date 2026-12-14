import * as THREE from 'three/webgpu'
import { LineGeometry } from './lineGeometry'

/** Port of folio WindLineGeometry.js: a gentle Catmull-Rom wave along -z..z. */
export class WindLineGeometry extends LineGeometry {
  readonly windParameters: { length: number; handlesCount: number; amplitude: number; divisions: number }

  constructor(length = 10, handlesCount = 4, amplitude = 1, divisions = 30) {
    // Handles
    const halfExtent = length / 2
    const handleSpan = length / (handlesCount - 1)
    const handles: THREE.Vector3[] = []

    for (let i = 0; i < handlesCount; i++) {
      handles.push(new THREE.Vector3(0, (i % 2) - 0.5 * amplitude, -halfExtent + i * handleSpan))
    }

    // Curve
    const curve = new THREE.CatmullRomCurve3(handles)
    const points = curve.getPoints(divisions)

    super(points)

    ;(this as { type: string }).type = 'WindLineGeometry'
    this.windParameters = { length, handlesCount, amplitude, divisions }
  }
}
