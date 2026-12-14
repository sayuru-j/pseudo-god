/**
 * Confirm idle/walk clips bind to the idle skeleton after GLTFLoader sanitize.
 */
import { readFileSync } from 'node:fs'
import { Blob } from 'node:buffer'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

// Minimal browser shims for GLTFLoader image paths.
;(globalThis as unknown as { self: typeof globalThis }).self = globalThis
if (!(globalThis as unknown as { URL: typeof URL }).URL) {
  ;(globalThis as unknown as { URL: typeof URL }).URL = URL
}
const g = globalThis as unknown as {
  Image: new (new () => unknown)
  createImageBitmap?: unknown
}
g.Image = class {
  width = 1
  height = 1
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src(_v: string) {
    queueMicrotask(() => this.onload?.())
  }
} as unknown as typeof g.Image
g.createImageBitmap = async () => ({ width: 1, height: 1, close() {} })

async function parse(path: string): Promise<THREE.GLTF> {
  const buf = readFileSync(path)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  const loader = new GLTFLoader()
  return new Promise((resolve, reject) => {
    loader.parse(ab, '', resolve as (g: THREE.GLTF) => void, reject)
  })
}

const idle = await parse('public/models/man/man_idle.glb')
const walk = await parse('public/models/man/man_walking.glb')

const boneNames = new Set<string>()
idle.scene.traverse((o) => {
  if ((o as THREE.Bone).isBone || o.type === 'Bone') boneNames.add(o.name)
})
console.log('idle bones sample', [...boneNames].slice(0, 8))
console.log(
  'idle clips',
  idle.animations.map((c) => c.name),
)
console.log(
  'walk clips',
  walk.animations.map((c) => c.name),
)
console.log(
  'idle track0',
  idle.animations[0]?.tracks[0]?.name,
  'walk track0',
  walk.animations[0]?.tracks[0]?.name,
)

const mixer = new THREE.AnimationMixer(idle.scene)
const idleClip = idle.animations.find((c) => /idle/i.test(c.name)) ?? idle.animations[0]!
const walkClip =
  walk.animations.find((c) => /walk/i.test(c.name)) ?? walk.animations[0]!

const idleAct = mixer.clipAction(idleClip)
const walkAct = mixer.clipAction(walkClip)
idleAct.play()
for (let i = 0; i < 30; i++) mixer.update(1 / 60)

const hips = idle.scene.getObjectByName(
  [...boneNames].find((n) => /hips$/i.test(n)) ?? '',
) as THREE.Object3D | undefined
const qBefore = hips?.quaternion.clone()

idleAct.fadeOut(0.2)
walkAct.reset().setEffectiveWeight(1).fadeIn(0.2).play()
for (let i = 0; i < 60; i++) mixer.update(1 / 60)

const qAfter = hips?.quaternion.clone()
const changed =
  hips && qBefore
    ? qBefore.angleTo(qAfter!) > 1e-4
    : false

console.log({
  hips: hips?.name,
  walkWeight: walkAct.getEffectiveWeight(),
  idleWeight: idleAct.getEffectiveWeight(),
  hipsMoved: changed,
  walkRunning: walkAct.isRunning(),
})

// Count unbound tracks via PropertyBinding
let unbound = 0
for (const track of walkClip.tracks) {
  const node = THREE.PropertyBinding.findNode(
    idle.scene,
    track.name.slice(0, track.name.lastIndexOf('.')),
  )
  if (!node) unbound += 1
}
console.log('walk unbound tracks', unbound, '/', walkClip.tracks.length)
void Blob
