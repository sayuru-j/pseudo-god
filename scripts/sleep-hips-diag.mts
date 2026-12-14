/**
 * Confirm sleep/die clips keep low hips Y after inplaceClip xz-pin.
 */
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

function inplaceClip(
  clip: THREE.AnimationClip,
  locked: Set<string>,
  hipsBindXZ: { x: number; z: number },
): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = []
  for (const track of clip.tracks) {
    if (!track.name.endsWith('.position')) {
      tracks.push(track)
      continue
    }
    const node = track.name.slice(0, track.name.lastIndexOf('.'))
    if (/hips$/i.test(node)) {
      const next = track.clone()
      const values = next.values
      for (let i = 0; i < values.length; i += 3) {
        values[i] = hipsBindXZ.x
        values[i + 2] = hipsBindXZ.z
      }
      tracks.push(next)
      continue
    }
    if (locked.has(node)) continue
    tracks.push(track)
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks)
}

const idle = await parse('public/models/man/man_idle.glb')
const sleep = await parse('public/models/man/man_sleeping.glb')
const dying = await parse('public/models/man/man_dying.glb')

const hips = idle.scene.getObjectByName('mixamorigHips')!
const bind = { x: hips.position.x, z: hips.position.z }
console.log('bind hips', hips.position.toArray())

const locked = new Set(['Armature', 'mixamorigHips'])

function hipsYRange(clip: THREE.AnimationClip): { min: number; max: number } {
  const t = clip.tracks.find((tr) => tr.name === 'mixamorigHips.position')
  if (!t) return { min: NaN, max: NaN }
  let min = Infinity
  let max = -Infinity
  for (let i = 1; i < t.values.length; i += 3) {
    min = Math.min(min, t.values[i]!)
    max = Math.max(max, t.values[i]!)
  }
  return { min, max }
}

for (const [name, gltf] of [
  ['sleep', sleep],
  ['die', dying],
] as const) {
  const raw = gltf.animations[0]!
  const fixed = inplaceClip(raw, locked, bind)
  console.log(name, {
    rawY: hipsYRange(raw),
    fixedY: hipsYRange(fixed),
    fixedXZ0: (() => {
      const t = fixed.tracks.find((tr) => tr.name === 'mixamorigHips.position')!
      return [t.values[0], t.values[2]]
    })(),
  })
}
