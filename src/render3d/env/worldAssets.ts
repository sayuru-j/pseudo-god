import * as THREE from 'three/webgpu'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { color, mix, smoothstep, texture, uv, vec3 } from 'three/tsl'
import type { EnvContext } from './context'
import { MeshDefaultMaterial } from './meshDefaultMaterial'
import type { TreeModel } from './models'

const BASE = '/models/env/world_assets'

export interface FittedWorldMesh {
  geometry: THREE.BufferGeometry
  /** Base-colour map from the GLB when present. */
  map: THREE.Texture | null
  /** Fallback solid colour (from the GLB material). */
  tint: number
  /** Height after grounding (world units). */
  height: number
}

export interface WorldAssets {
  berryBlueFull: FittedWorldMesh | null
  berryBlueEmpty: FittedWorldMesh | null
  berryRedFull: FittedWorldMesh | null
  berryRedEmpty: FittedWorldMesh | null
  stump: FittedWorldMesh | null
  burntStump: FittedWorldMesh | null
  burntTree: FittedWorldMesh | null
  rocks: FittedWorldMesh[]
}

const TARGETS = {
  berry: 0.9,
  stump: 0.48,
  burntStump: 0.5,
  // Base height before Trees instance scale (~1.85–2.7×) → ~2.2–3.2 tiles tall.
  burntTree: 1.2,
  rock: 0.55,
} as const

/** Load every GLB under `public/models/env/world_assets`. Never throws. */
export async function loadWorldAssets(
  onProgress?: (ratio: number) => void,
): Promise<WorldAssets> {
  const loader = new GLTFLoader()
  const jobs: { file: string; target: number }[] = [
    { file: 'blue_berry_bush_full.glb', target: TARGETS.berry },
    { file: 'blue_berry_bush_empty.glb', target: TARGETS.berry },
    { file: 'red_berry_bush_full.glb', target: TARGETS.berry },
    { file: 'red_berry_bush_empty.glb', target: TARGETS.berry },
    { file: 'tree_stump.glb', target: TARGETS.stump },
    { file: 'burnt_stump_with_ash.glb', target: TARGETS.burntStump },
    { file: 'burnt_tree.glb', target: TARGETS.burntTree },
    { file: 'rock_small.glb', target: TARGETS.rock * 0.7 },
    { file: 'rock_medium.glb', target: TARGETS.rock },
    { file: 'rock_large.glb', target: TARGETS.rock * 1.25 },
    { file: 'rock_flat.glb', target: TARGETS.rock * 0.55 },
  ]
  let done = 0
  const track = async (file: string, target: number) => {
    const mesh = await loadFitted(loader, file, target)
    done += 1
    onProgress?.(done / jobs.length)
    return mesh
  }
  const [
    berryBlueFull,
    berryBlueEmpty,
    berryRedFull,
    berryRedEmpty,
    stump,
    burntStump,
    burntTree,
    rockSmall,
    rockMedium,
    rockLarge,
    rockFlat,
  ] = await Promise.all(jobs.map((j) => track(j.file, j.target)))

  const rocks = [rockSmall, rockMedium, rockLarge, rockFlat].filter(
    (r): r is FittedWorldMesh => r !== null,
  )

  const loaded = [
    berryBlueFull,
    berryBlueEmpty,
    berryRedFull,
    berryRedEmpty,
    stump,
    burntStump,
    burntTree,
    ...rocks,
  ].filter(Boolean).length
  console.info(`[render3d] world_assets: ${loaded} meshes ready`)

  return {
    berryBlueFull,
    berryBlueEmpty,
    berryRedFull,
    berryRedEmpty,
    stump,
    burntStump,
    burntTree,
    rocks,
  }
}

/** MeshDefaultMaterial that samples the GLB albedo (or solid tint). */
export function worldAssetMaterial(
  ctx: EnvContext,
  asset: FittedWorldMesh,
  options: { emissive?: string; side?: THREE.Side; darkBerries?: boolean } = {},
): MeshDefaultMaterial {
  const map = asset.map
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace
    map.flipY = false
    map.needsUpdate = true
  }
  let colorNode = map
    ? (texture(map, uv()).rgb as unknown as THREE.Node<'vec3'>)
    : (color(asset.tint || 0xffffff) as unknown as THREE.Node<'vec3'>)
  if (options.darkBerries) {
    const blue = smoothstep(0.035, 0.18, colorNode.b.sub(colorNode.g.max(colorNode.r)))
    colorNode = mix(colorNode, vec3(0.16, 0.025, 0.23), blue)
  }
  return new MeshDefaultMaterial(ctx, {
    colorNode,
    side: options.side ?? THREE.DoubleSide,
  })
}

/** Turn the burnt-tree GLB into a `Trees` body (no leaf clusters — burning adds flame). */
export function burntTreeAsModel(asset: FittedWorldMesh): TreeModel {
  return {
    bodyGeometry: asset.geometry,
    bodyMatrix: new THREE.Matrix4(),
    palette: asset.map,
    leaves: [
      // Tiny crown anchor so burning mode still places one flame cluster.
      new THREE.Matrix4().compose(
        new THREE.Vector3(0, asset.height * 0.72, 0),
        new THREE.Quaternion(),
        new THREE.Vector3(0.35, 0.35, 0.35),
      ),
    ],
    unitScale: 1,
  }
}

async function loadFitted(
  loader: GLTFLoader,
  file: string,
  targetHeight: number,
): Promise<FittedWorldMesh | null> {
  try {
    const gltf = await loader.loadAsync(`${BASE}/${file}`)
    const root = gltf.scene
    root.updateMatrixWorld(true)

    const parts: THREE.BufferGeometry[] = []
    let map: THREE.Texture | null = null
    let tint = 0xffffff

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh || !mesh.geometry) return
      const geo = mesh.geometry.clone()
      geo.applyMatrix4(mesh.matrixWorld)
      parts.push(geo)
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
        | THREE.MeshStandardMaterial
        | undefined
      if (mat) {
        if (!map && mat.map) map = mat.map
        if (mat.color) tint = mat.color.getHex()
      }
    })
    if (!parts.length) return null

    let merged: THREE.BufferGeometry = parts[0]!
    if (parts.length > 1) {
      const combined = mergeGeometries(parts, false)
      if (combined) {
        for (const geo of parts) geo.dispose()
        merged = combined
      }
    }

    fitGrounded(merged, targetHeight)
    merged.computeVertexNormals()
    merged.computeBoundingBox()
    const box = merged.boundingBox
    const height = box ? Math.max(1e-4, box.max.y - box.min.y) : targetHeight
    return { geometry: merged, map, tint, height }
  } catch (err) {
    console.warn(`[render3d] world_assets/${file} failed`, err)
    return null
  }
}

function fitGrounded(geo: THREE.BufferGeometry, targetHeight: number): void {
  geo.computeBoundingBox()
  const box = geo.boundingBox
  if (!box) return
  const h = Math.max(1e-4, box.max.y - box.min.y)
  geo.scale(targetHeight / h, targetHeight / h, targetHeight / h)
  geo.computeBoundingBox()
  const fitted = geo.boundingBox
  if (!fitted) return
  geo.translate(
    -((fitted.min.x + fitted.max.x) / 2),
    -fitted.min.y,
    -((fitted.min.z + fitted.max.z) / 2),
  )
}
