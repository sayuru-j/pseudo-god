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

async function parse(path: string): Promise<THREE.GLTF> {
  const buf = readFileSync(path)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  return new Promise((res, rej) =>
    new GLTFLoader().parse(ab, '', res as (g: THREE.GLTF) => void, rej),
  )
}

function posTracks(clip: THREE.AnimationClip) {
  return clip.tracks
    .filter((t) => t.name.endsWith('.position'))
    .map((t) => {
      const n = t.name.slice(0, t.name.lastIndexOf('.'))
      const arr = t.values as Float32Array
      let minY = Infinity
      let maxY = -Infinity
      for (let i = 1; i < arr.length; i += 3) {
        minY = Math.min(minY, arr[i]!)
        maxY = Math.max(maxY, arr[i]!)
      }
      return { node: n, minY: +minY.toFixed(3), maxY: +maxY.toFixed(3), keys: arr.length / 3 }
    })
}

const idle = await parse('public/models/man/man_idle.glb')
const walk = await parse('public/models/man/man_walking.glb')
console.log('idle pos', posTracks(idle.animations[0]!))
console.log('walk pos', posTracks(walk.animations[0]!))

const model = idle.scene
model.updateMatrixWorld(true)
const box = new THREE.Box3().setFromObject(model)
console.log('bind box', { minY: box.min.y, maxY: box.max.y, h: box.max.y - box.min.y })
const hips = model.getObjectByName('mixamorigHips')
console.log('hips local', hips?.position.toArray(), 'parent', hips?.parent?.name)

// Simulate fitManHeight + scale 1.3 + mixer with/without strip
function fitManHeight(m: THREE.Object3D, targetHeight: number): void {
  m.position.set(0, 0, 0)
  m.scale.set(1, 1, 1)
  m.updateMatrixWorld(true)
  const b0 = new THREE.Box3().setFromObject(m)
  const h = Math.max(1e-4, b0.max.y - b0.min.y)
  m.scale.setScalar(targetHeight / h)
  m.updateMatrixWorld(true)
  const b1 = new THREE.Box3().setFromObject(m)
  m.position.set(
    -((b1.min.x + b1.max.x) / 2),
    -b1.min.y,
    -((b1.min.z + b1.max.z) / 2),
  )
}

fitManHeight(model, 1.65)
const parent = new THREE.Group()
parent.scale.setScalar(1.3)
parent.add(model)
parent.position.set(0, 10, 0) // pretend terrain y=10
parent.updateMatrixWorld(true)

const mixer = new THREE.AnimationMixer(model)
const walkClip = walk.animations[0]!
const locked = new Set(['Armature', 'mixamorigHips'])
const tracks = walkClip.tracks.filter((track) => {
  if (!track.name.endsWith('.position')) return true
  const node = track.name.slice(0, track.name.lastIndexOf('.'))
  return !locked.has(node)
})
console.log(
  'stripped',
  walkClip.tracks.length - tracks.length,
  'of',
  walkClip.tracks.length,
  'remaining pos',
  tracks.filter((t) => t.name.endsWith('.position')).map((t) => t.name),
)
const clip = new THREE.AnimationClip(walkClip.name, walkClip.duration, tracks)
const act = mixer.clipAction(clip)
act.play()
for (let i = 0; i < 30; i++) mixer.update(1 / 60)
parent.updateMatrixWorld(true)

function footWorldY(): number {
  const names = ['mixamorigLeftToeBase', 'mixamorigRightToeBase', 'mixamorigLeftFoot', 'mixamorigRightFoot']
  let min = Infinity
  for (const n of names) {
    const b = model.getObjectByName(n)
    if (!b) continue
    const w = new THREE.Vector3()
    b.getWorldPosition(w)
    min = Math.min(min, w.y)
  }
  return min
}

console.log({
  parentY: parent.position.y,
  modelLocalY: model.position.y,
  hipsLocal: hips?.position.toArray(),
  footWorldY: footWorldY(),
  deltaFeetVsParent: footWorldY() - parent.position.y,
})

// Without strip
const model2 = (await parse('public/models/man/man_idle.glb')).scene
fitManHeight(model2, 1.65)
const parent2 = new THREE.Group()
parent2.scale.setScalar(1.3)
parent2.add(model2)
parent2.position.set(0, 10, 0)
const mixer2 = new THREE.AnimationMixer(model2)
mixer2.clipAction(walk.animations[0]!).play()
for (let i = 0; i < 30; i++) mixer2.update(1 / 60)
parent2.updateMatrixWorld(true)
const hips2 = model2.getObjectByName('mixamorigHips')
function footWorldY2(): number {
  let min = Infinity
  for (const n of ['mixamorigLeftToeBase', 'mixamorigRightToeBase']) {
    const b = model2.getObjectByName(n)
    if (!b) continue
    const w = new THREE.Vector3()
    b.getWorldPosition(w)
    min = Math.min(min, w.y)
  }
  return min
}
console.log('UNSTRIPPED', {
  hipsLocal: hips2?.position.toArray(),
  footWorldY: footWorldY2(),
  delta: footWorldY2() - 10,
})
