import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

;(globalThis as unknown as { self: typeof globalThis }).self = globalThis
;(globalThis as unknown as { Image: unknown }).Image = class {
  onload: (() => void) | null = null
  set src(_v: string) {
    queueMicrotask(() => this.onload?.())
  }
}

const buf = readFileSync('public/models/man/man_idle.glb')
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
const gltf = await new Promise<THREE.GLTF>((res, rej) =>
  new GLTFLoader().parse(ab, '', res as (g: THREE.GLTF) => void, rej),
)
const model = gltf.scene
model.traverse((o) => {
  if (o.name === 'Armature' || /hips/i.test(o.name) || o.type === 'SkinnedMesh') {
    console.log(o.name || o.type, {
      type: o.type,
      pos: o.position.toArray().map((n) => +n.toFixed(4)),
      scale: o.scale.toArray().map((n) => +n.toFixed(6)),
      parent: o.parent?.name,
    })
  }
})
model.updateMatrixWorld(true)
const skinned = model.getObjectByProperty('type', 'SkinnedMesh') as THREE.SkinnedMesh
console.log('bindMode', skinned?.bindMode, 'skeleton bones', skinned?.skeleton?.bones.length)
