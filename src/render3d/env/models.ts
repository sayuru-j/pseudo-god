import * as THREE from 'three/webgpu'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { loadWorldAssets, type WorldAssets } from './worldAssets'

const BASE = '/models/env'

/**
 * A folio tree visual, reduced to what `Trees` needs: the trunk geometry (+ its
 * palette texture) and the local matrix of every leaf cluster, tallest first.
 */
export interface TreeModel {
  bodyGeometry: THREE.BufferGeometry
  bodyMatrix: THREE.Matrix4
  /** The GLB's colour palette (null when it could not be decoded). */
  palette: THREE.Texture | null
  /** Local leaf cluster transforms (position + uniform scale), tallest first. */
  leaves: THREE.Matrix4[]
  /** Model units -> world tiles (folio trees are ~7 m tall, ours ~2 tiles). */
  unitScale: number
}

/** Local xz offset of a flower-cluster reference (tile units). */
export interface FlowerRefOffset {
  x: number
  z: number
}

export interface EnvModels {
  oak: TreeModel | null
  birch: TreeModel | null
  cherry: TreeModel | null
  /** Uniform scales of the bush reference nodes (shape / size templates). */
  bushScales: number[]
  /**
   * Relative xz offsets from `flowers/flowersReferences*.glb` children
   * (centroid-centred, scaled into tile space). Empty when the GLB is missing.
   */
  flowerOffsets: FlowerRefOffset[]
  /** The real folio foliage SDF, or null to keep the procedural stand-in. */
  foliageTexture: THREE.Texture | null
  /** Tile props from `public/models/env/world_assets`. */
  worldAssets: WorldAssets
}

/** World tiles per folio metre for the visual tree GLBs. */
const TREE_UNIT_SCALE = 0.3
/** Folio flower patch positions → our tile units. */
const FLOWER_UNIT_SCALE = 0.08

function createLoaders(renderer: THREE.WebGPURenderer): { gltf: GLTFLoader; dispose: () => void } {
  const draco = new DRACOLoader().setDecoderPath('/draco/')
  const ktx2 = new KTX2Loader().setTranscoderPath('/basis/').detectSupport(renderer)
  const gltf = new GLTFLoader()
  gltf.setDRACOLoader(draco)
  gltf.setKTX2Loader(ktx2)
  return {
    gltf,
    dispose: () => {
      draco.dispose()
      ktx2.dispose()
    },
  }
}

function toTreeModel(root: THREE.Object3D): TreeModel | null {
  let body: THREE.Mesh | null = null
  const leaves: THREE.Mesh[] = []
  root.updateMatrixWorld(true)
  root.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh) return
    if (mesh.name.startsWith('treeLeaves')) leaves.push(mesh)
    else if (mesh.name.startsWith('treeBody')) body = mesh
  })
  const bodyMesh = body as THREE.Mesh | null
  if (!bodyMesh || !leaves.length) return null

  const material = bodyMesh.material as THREE.MeshStandardMaterial
  const palette = material.map ?? null
  if (palette) {
    // Match source paletteTexture: sRGB, nearest, no mips — keeps bark under bloom.
    palette.colorSpace = THREE.SRGBColorSpace
    palette.minFilter = THREE.NearestFilter
    palette.magFilter = THREE.NearestFilter
    palette.generateMipmaps = false
    palette.needsUpdate = true
  }

  const scale = new THREE.Vector3()
  const matrices = leaves
    .map((leaf) => {
      leaf.updateMatrix()
      leaf.matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale)
      return { matrix: leaf.matrix.clone(), height: leaf.position.y, size: scale.x }
    })
    // Biggest crown first so low quality keeps the most visible clusters.
    .sort((a, b) => b.size - a.size || b.height - a.height)
    .map((row) => row.matrix)

  bodyMesh.updateMatrix()
  return {
    bodyGeometry: bodyMesh.geometry,
    bodyMatrix: bodyMesh.matrix.clone(),
    palette,
    leaves: matrices,
    unitScale: TREE_UNIT_SCALE,
  }
}

async function loadTree(gltf: GLTFLoader, path: string): Promise<TreeModel | null> {
  try {
    const result = await gltf.loadAsync(`${BASE}/${path}`)
    const model = toTreeModel(result.scene)
    if (!model) console.warn(`[render3d] ${path}: no treeBody / treeLeaves meshes`)
    return model
  } catch (err) {
    console.warn(`[render3d] failed to load ${path}`, err)
    return null
  }
}

/**
 * Bush reference nodes only carry transforms (the icosphere is not drawn, the
 * foliage planes are), so read the GLB's JSON chunk and skip Draco decoding.
 */
async function loadBushScales(): Promise<number[]> {
  try {
    const res = await fetch(`${BASE}/bushes/bushesReferences-compressed.glb`)
    if (!res.ok) return []
    const buf = await res.arrayBuffer()
    const view = new DataView(buf)
    if (view.getUint32(0, true) !== 0x46546c67) return []
    const jsonLength = view.getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLength))) as {
      nodes?: { scale?: number[] }[]
    }
    const scales: number[] = []
    for (const node of json.nodes ?? []) scales.push(node.scale?.[0] ?? 1)
    return scales
  } catch {
    return []
  }
}

async function loadFoliageTexture(): Promise<THREE.Texture | null> {
  try {
    const tex = await new THREE.TextureLoader().loadAsync(`${BASE}/foliage/foliageSDF.png`)
    tex.minFilter = THREE.NearestFilter
    tex.magFilter = THREE.NearestFilter
    tex.generateMipmaps = false
    tex.colorSpace = THREE.NoColorSpace
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.needsUpdate = true
    return tex
  } catch (err) {
    console.warn('[render3d] foliageSDF.png failed, procedural SDF', err)
    return null
  }
}

/**
 * Load flower reference nodes if present. Returns centroid-relative xz offsets
 * in tile units so clusters can be stamped onto grass tiles.
 */
async function loadFlowerOffsets(gltf: GLTFLoader): Promise<FlowerRefOffset[]> {
  const paths = [
    'flowers/flowersReferences-compressed.glb',
    'flowers/flowersReferences.glb',
  ]
  for (const path of paths) {
    try {
      const result = await gltf.loadAsync(`${BASE}/${path}`)
      const children = result.scene.children
      if (!children.length) continue
      let cx = 0
      let cz = 0
      for (const child of children) {
        cx += child.position.x
        cz += child.position.z
      }
      cx /= children.length
      cz /= children.length
      const offsets: FlowerRefOffset[] = children.map((child) => ({
        x: (child.position.x - cx) * FLOWER_UNIT_SCALE,
        z: (child.position.z - cz) * FLOWER_UNIT_SCALE,
      }))
      console.info(`[render3d] flowers references: ${offsets.length} from ${path}`)
      return offsets
    } catch {
      // try next path
    }
  }
  console.info('[render3d] flowersReferences GLB missing — procedural flower scatter')
  return []
}

/** Load every folio asset the environment can use. Never throws. */
export async function loadEnvModels(
  renderer: THREE.Renderer,
  onProgress?: (ratio: number, label: string) => void,
): Promise<EnvModels> {
  const loaders = createLoaders(renderer as THREE.WebGPURenderer)
  const total = 7
  let done = 0
  const tick = (label: string) => {
    done += 1
    onProgress?.(done / total, label)
  }
  try {
    onProgress?.(0, 'Loading trees…')
    const [oak, birch, cherry, bushScales, flowerOffsets, foliageTexture, worldAssets] =
      await Promise.all([
        loadTree(loaders.gltf, 'oakTrees/oakTreesVisual-compressed.glb').then((v) => {
          tick('Loading oak…')
          return v
        }),
        loadTree(loaders.gltf, 'birchTrees/birchTreesVisual-compressed.glb').then((v) => {
          tick('Loading birch…')
          return v
        }),
        loadTree(loaders.gltf, 'cherryTrees/cherryTreesVisual-compressed.glb').then((v) => {
          tick('Loading cherry…')
          return v
        }),
        loadBushScales().then((v) => {
          tick('Loading bushes…')
          return v
        }),
        loadFlowerOffsets(loaders.gltf).then((v) => {
          tick('Loading flowers…')
          return v
        }),
        loadFoliageTexture().then((v) => {
          tick('Loading foliage…')
          return v
        }),
        loadWorldAssets((p) => {
          onProgress?.(
            (done + p) / total,
            'Loading meadow props…',
          )
        }).then((v) => {
          tick('Loading meadow props…')
          return v
        }),
      ])
    onProgress?.(1, 'World assets ready')
    return { oak, birch, cherry, bushScales, flowerOffsets, foliageTexture, worldAssets }
  } finally {
    loaders.dispose()
  }
}
