/**
 * Decimate `public/models/env/world_assets/*.glb` in place from `world_assets_hi/`.
 * Keeps meshopt topology (no random triangle shredding) so UVs/textures stay valid.
 *
 * Usage: node scripts/lowpoly-world-assets.mjs
 */
import { readdirSync, statSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import {
  dedup,
  prune,
  simplify,
  textureCompress,
  weld,
} from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(root, 'public/models/env/world_assets')
const HI = path.join(root, 'public/models/env/world_assets_hi')

/** Triangle budget — leafy bushes need more; solids stay tiny. */
function targetTris(name) {
  const n = name.toLowerCase()
  if (n.includes('berry')) return 12_000
  if (n.includes('burnt_tree') || n.includes('burnt-tree')) return 3500
  if (n.includes('stump')) return 1500
  if (n.includes('rock')) return 900
  return 2000
}

function simplifyError(name) {
  const n = name.toLowerCase()
  if (n.includes('berry')) return 0.25
  if (n.includes('rock')) return 0.06
  return 0.05
}

function countTris(doc) {
  let tris = 0
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices()
      if (indices) tris += Math.floor(indices.getCount() / 3)
      else {
        const pos = prim.getAttribute('POSITION')
        if (pos) tris += Math.floor(pos.getCount() / 3)
      }
    }
  }
  return tris
}

async function main() {
  if (!existsSync(HI)) {
    mkdirSync(HI, { recursive: true })
    for (const f of readdirSync(OUT).filter((x) => x.endsWith('.glb'))) {
      copyFileSync(path.join(OUT, f), path.join(HI, f))
    }
    console.log('Created world_assets_hi backup from current world_assets')
  }

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const files = readdirSync(HI).filter((x) => x.endsWith('.glb')).sort()
  if (!files.length) {
    console.error('No GLBs in world_assets_hi')
    process.exit(1)
  }

  console.log(`Decimating ${files.length} GLBs → world_assets (src: world_assets_hi)\n`)

  for (const file of files) {
    const src = path.join(HI, file)
    const dest = path.join(OUT, file)
    const beforeBytes = statSync(src).size
    const doc = await io.read(src)
    const beforeTris = countTris(doc)
    const budget = targetTris(file)
    const ratio = Math.min(1, Math.max(0.00005, budget / Math.max(1, beforeTris)))

    await doc.transform(
      weld({ overwrite: true }),
      simplify({
        simplifier: MeshoptSimplifier,
        ratio,
        error: simplifyError(file),
        lockBorder: false,
      }),
      dedup(),
      prune(),
      textureCompress({
        targetFormat: 'jpeg',
        quality: 0.82,
        resize: [512, 512],
      }),
    )

    await io.write(dest, doc)
    const afterTris = countTris(doc)
    const afterBytes = statSync(dest).size
    console.log(
      `${file.padEnd(32)} ${(beforeBytes / 1024 / 1024).toFixed(1)}MB/${beforeTris}tris → ` +
        `${(afterBytes / 1024).toFixed(0)}KB/${afterTris}tris  (keep~${(ratio * 100).toFixed(2)}%)`,
    )
  }

  console.log('\nDone. Reload the app.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
