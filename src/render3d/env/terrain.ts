import * as THREE from 'three/webgpu'
import { Fn, color, mix, smoothstep, step, texture, uniform, vec2 } from 'three/tsl'
import type { TileType, World } from '../../world'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext } from './context'

/** Salt for the clumpy grass-density value noise. */
const GRASS_CLUMP_SALT = 0x67a55e5

/** Max land elevation (0.22 + 2.15) with a little headroom, used to pack R. */
const ELEVATION_RANGE = 2.5

/** Vertices per tile edge on the terrain mesh / elevation texture. */
export const TERRAIN_RES = 2

/** World y of the water plane (sea and freshwater share it). */
export const SEA_LEVEL = 0.02

/** Elevation of a sea / freshwater tile centre (the seabed / pond dip). */
const SEA_BED = -0.2
const POND_BED = -0.12

/** Tiles from the coast at which sea reaches full depth. */
const DEEP_TILES = 8

const GRASS_HEX = Palette.grassMain
const DIRT_HEX = Palette.ground
const SAND_HEX = Palette.sand
const ROCK_HEX = Palette.rock

/** Land tile top (before smoothing). Sea / freshwater become the seabed / pond dip. */
function tileElevation(world: World, x: number, y: number, type: TileType): number {
  if (type === 'sea') return SEA_BED
  if (type === 'freshwater') return POND_BED
  const span = Math.max(1e-4, world.landHMax - world.landHMin)
  const t = (world.heightAt(x, y) - world.landHMin) / span
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t
  return 0.22 + clamped * 2.15
}

/** 0..1 normalised land height of a tile (0 for water). */
function landT(world: World, x: number, y: number, type: TileType): number {
  if (type === 'sea' || type === 'freshwater') return 0
  const span = Math.max(1e-4, world.landHMax - world.landHMin)
  const t = (world.heightAt(x, y) - world.landHMin) / span
  return t < 0 ? 0 : t > 1 ? 1 : t
}

/** Tiles that can carry grass-density clumps (not sand / water / rock). */
function isGrassBiomeTile(type: TileType): boolean {
  return (
    type === 'grass' ||
    type === 'berry' ||
    type === 'poisonBerry' ||
    type === 'tree' ||
    type === 'stump' ||
    type === 'burningTree'
  )
}

/** Lattice hash in [0, 1) — one createRng call per integer cell. */
function hashNoise(seed: number, ix: number, iy: number): number {
  return createRng((seed ^ Math.imul(ix + 1, 0x85ebca6b) ^ Math.imul(iy + 1, 0xc2b2ae35)) >>> 0)()
}

/** Smooth value noise in [0, 1] for clumpy grass patches. */
function valueNoise2D(seed: number, x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const n00 = hashNoise(seed, x0, y0)
  const n10 = hashNoise(seed, x0 + 1, y0)
  const n01 = hashNoise(seed, x0, y0 + 1)
  const n11 = hashNoise(seed, x0 + 1, y0 + 1)
  const a = n00 * (1 - sx) + n10 * sx
  const b = n01 * (1 - sx) + n11 * sx
  return a * (1 - sy) + b * sy
}

/** True when a sea / freshwater tile sits in the 8-neighbourhood. */
function adjacentToWater(world: World, x: number, y: number): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue
      const nx = x + dx
      const ny = y + dy
      if (!world.inBounds(nx, ny)) continue
      const t = world.get(nx, ny)
      if (t === 'sea' || t === 'freshwater') return true
    }
  }
  return false
}

/**
 * Soft bare-ground mask in [0, 1] for grass biomes.
 * Orange dirt is beaches, paths and sparse inland clearings only (≤ ~15% land).
 */
function bareGroundMask(world: World, x: number, y: number, type: TileType): number {
  if (!isGrassBiomeTile(type)) return 0
  const seed = (world.seed ^ GRASS_CLUMP_SALT ^ 0xa5a5a5a5) >>> 0
  // Large soft patches + finer detail for path-like ribbons.
  const n0 = valueNoise2D(seed, x * 0.11, y * 0.11)
  const n1 = valueNoise2D(seed ^ 0x9e3779b9, x * 0.37 + 2.3, y * 0.37 + 0.9)
  const n2 = valueNoise2D(seed ^ 0x85ebca6b, x * 0.9 + 5.1, y * 0.9 + 3.7)
  const soft = n0 * 0.55 + n1 * 0.3 + n2 * 0.15
  // Inland bare: soft edges, sparse (~10–15% after beach boost).
  let bare = soft > 0.72 ? (soft - 0.72) / 0.28 : 0
  bare = bare * bare * (3 - 2 * bare)
  if (adjacentToWater(world, x, y)) {
    // Beach / shore strip leans orange.
    bare = Math.min(1, Math.max(bare, 0.55 + n1 * 0.25))
  }
  if (type === 'stump' || type === 'burningTree') {
    bare = Math.min(1, Math.max(bare, 0.35))
  }
  return Math.min(1, bare)
}

/** Props / rocks that clear blades within ~0.7 tiles of their centre. */
function isPropTile(type: TileType): boolean {
  return (
    type === 'stone' ||
    type === 'stump' ||
    type === 'burntStump' ||
    type === 'campfire' ||
    type === 'tree' ||
    type === 'burningTree'
  )
}

/** 1 when this cell sits under / beside a prop (exclusion radius ~0.7). */
function propExclusion(world: World, x: number, y: number): number {
  let nearest = 1e6
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx
      const ny = y + dy
      if (!world.inBounds(nx, ny)) continue
      if (!isPropTile(world.get(nx, ny))) continue
      // Distance from this tile centre to the prop tile centre.
      const d = Math.hypot(dx, dy)
      if (d < nearest) nearest = d
    }
  }
  if (nearest > 0.85) return 0
  // Soft falloff: full clear at centre, none past ~0.85 tiles.
  const t = 1 - nearest / 0.85
  return t * t * (3 - 2 * t)
}

/**
 * 0..1 grass density (data.g): high on meadow tiles, soft-edged, none on bare,
 * sand, water, rock, under props, or within 0.5 of spawn.
 */
function grassDensity(
  world: World,
  x: number,
  y: number,
  type: TileType,
  spawnX: number,
  spawnY: number,
): number {
  if (!isGrassBiomeTile(type)) return 0
  if (type === 'sand' || type === 'sea' || type === 'freshwater' || type === 'stone') return 0
  const spawnDist = Math.hypot(x + 0.5 - (spawnX + 0.5), y + 0.5 - (spawnY + 0.5))
  if (spawnDist < 0.5) return 0
  const propClear = propExclusion(world, x, y)
  if (propClear > 0.55) return 0
  const bare = bareGroundMask(world, x, y, type)
  if (bare > 0.55) return 0
  const seed = (world.seed ^ GRASS_CLUMP_SALT) >>> 0
  const n0 = valueNoise2D(seed, x * 0.28, y * 0.28)
  const n1 = valueNoise2D(seed ^ 0x9e3779b9, x * 0.71 + 3.1, y * 0.71 + 1.7)
  let score = n0 * 0.55 + n1 * 0.45
  score *= 1 - bare
  score *= 1 - propClear
  return Math.min(1, 0.62 + score * 0.38)
}

/**
 * Biome weights (grass, sand, rock, dirt); each tile sums to 1.
 * Meadow land is yellow-green; orange dirt only where `bare` says so.
 */
function biomeWeights(
  type: TileType,
  t: number,
  bare: number,
  out: [number, number, number, number],
): void {
  let g = 0
  let s = 0
  let r = 0
  let d = 0
  switch (type) {
    case 'grass':
    case 'berry':
    case 'poisonBerry':
    case 'tree':
    case 'stump':
    case 'burningTree': {
      // Yellow-green meadow with soft bare orange clearings / beaches.
      const b = Math.min(1, Math.max(0, bare))
      g = 1 - b
      d = b
      break
    }
    case 'burntStump':
      d = 0.45
      r = 0.55
      break
    case 'campfire':
      d = 0.7
      r = 0.3
      break
    case 'sand':
      // Beaches only — inland dry sand pits are remapped to grass in writeTextures.
      s = 1
      break
    case 'stone':
      r = 1
      break
    case 'freshwater':
      // Pond bed stays dark rock; the water plane draws the surface colour.
      r = 0.65
      d = 0.35
      break
    case 'sea':
      s = 1
      break
  }
  // High ground turns rocky (land only; sand stays sand).
  if (g > 0 && t > 0.8) {
    const k = Math.min(1, (t - 0.8) / 0.2)
    const rock = k * k * (3 - 2 * k) * 0.5
    r += g * rock
    g *= 1 - rock
  }
  out[0] = g
  out[1] = s
  out[2] = r
  out[3] = d
}

/**
 * Chamfer distance (tiles) from every tile to the nearest tile where `seed`
 * is true. Seeds are 0; unreachable tiles stay large.
 */
function distanceField(size: number, seed: (i: number) => boolean): Float32Array {
  const dist = new Float32Array(size * size).fill(1e6)
  for (let i = 0; i < dist.length; i++) if (seed(i)) dist[i] = 0
  const D = Math.SQRT2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      let d = dist[i]!
      if (x > 0) d = Math.min(d, dist[i - 1]! + 1)
      if (y > 0) {
        d = Math.min(d, dist[i - size]! + 1)
        if (x > 0) d = Math.min(d, dist[i - size - 1]! + D)
        if (x < size - 1) d = Math.min(d, dist[i - size + 1]! + D)
      }
      dist[i] = d
    }
  }
  for (let y = size - 1; y >= 0; y--) {
    for (let x = size - 1; x >= 0; x--) {
      const i = y * size + x
      let d = dist[i]!
      if (x < size - 1) d = Math.min(d, dist[i + 1]! + 1)
      if (y < size - 1) {
        d = Math.min(d, dist[i + size]! + 1)
        if (x < size - 1) d = Math.min(d, dist[i + size + 1]! + D)
        if (x > 0) d = Math.min(d, dist[i + size - 1]! + D)
      }
      dist[i] = d
    }
  }
  return dist
}

/**
 * Bakes tile data into textures the grass / ground / water shaders sample by
 * world xz, and owns the smooth height field the terrain mesh stands on.
 *
 * Textures (linear filtered, clamped, `size × size` tiles unless noted):
 * - `data`   RGBA8: R elevation / 2.5, G grass density, B water depth 0..1
 *            (0 on land), A freshwater flag.
 * - `biome`  RGBA8: grass / sand / rock / dirt weights.
 * - `elevation` R16F, `(size·RES + 1)²` vertices: the height field itself.
 */
export class IslandTerrain {
  readonly worldSizeUniform = uniform(1)
  /** Vertices along one edge of the height grid. */
  readonly gridSizeUniform = uniform(1)
  readonly surfaceLevel = uniform(SEA_LEVEL)

  /** Returns vec4 (r: elevation/2.5, g: grass density, b: water depth, a: freshwater). */
  readonly terrainNode: (position: THREE.Node<'vec2'>) => THREE.TextureNode
  /** Smooth surface height (world y) for a world xz position -> float. */
  readonly elevationNode: (position: THREE.Node<'vec2'>) => THREE.Node<'float'>
  /** Grass palette (olive -> yellow-green with orange patches) at a world xz -> vec3. */
  readonly grassPaletteNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>
  /** Soft biome-blended ground colour at a world xz -> vec3. */
  readonly groundColorNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>

  readonly dataTexture: THREE.DataTexture
  readonly biomeTexture: THREE.DataTexture
  readonly elevationTexture: THREE.DataTexture

  private world: World | null = null
  private size = 0
  private grid = 0
  private heights = new Float32Array(1)
  private tileElev = new Float32Array(1)
  private depth = new Float32Array(1)

  private readonly ctx: EnvContext

  constructor(ctx: EnvContext) {
    this.ctx = ctx
    this.dataTexture = this.createLinearTexture(THREE.RGBAFormat, new Uint8Array(4), THREE.UnsignedByteType)
    this.biomeTexture = this.createLinearTexture(THREE.RGBAFormat, new Uint8Array(4), THREE.UnsignedByteType)
    this.elevationTexture = this.createLinearTexture(THREE.RedFormat, new Uint16Array(1), THREE.HalfFloatType)

    const worldPositionToUv = (position: THREE.Node<'vec2'>): THREE.Node<'vec2'> =>
      position.div(this.worldSizeUniform)

    this.terrainNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      // Grass density stays baked — trampling flattens blades in Grass, not dirt strips.
      return texture(this.dataTexture, worldPositionToUv(position))
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.TextureNode

    this.elevationNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      // Texel centres sit on mesh vertices: uv = (pos·RES + 0.5) / grid.
      const uvNode = position.mul(TERRAIN_RES).add(0.5).div(this.gridSizeUniform)
      return texture(this.elevationTexture, uvNode).r
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.Node<'float'>

    const grassBase = uniform(color(GRASS_HEX))
    const grassVariation = uniform(color(Palette.grassVariation))
    const grassDry = uniform(color(Palette.grassDry))
    this.grassPaletteNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const perlin = this.ctx.noises.perlin
      const large = texture(perlin, position.mul(0.035)).r
      const small = texture(perlin, position.mul(0.11).add(vec2(0.37, 0.71))).r
      const patches = texture(perlin, position.mul(0.03).add(vec2(0.62, 0.13))).r
      // main <-> soft green variation
      const variation = smoothstep(0.3, 0.7, large.mul(0.75).add(small.mul(0.25)))
      const tinted = mix(grassBase, grassVariation, variation)
      // dry yellow patches
      const patch = smoothstep(0.68, 0.84, patches)
      return mix(tinted, grassDry, patch.mul(0.75))
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>

    const dirt = uniform(color(DIRT_HEX))
    const dirtWarm = uniform(color(Palette.groundWarm))
    const sand = uniform(color(SAND_HEX))
    const sandWet = uniform(color(Palette.sandWet))
    const rock = uniform(color(ROCK_HEX))
    const rockShaded = uniform(color(Palette.rockShaded))
    this.groundColorNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const weights = texture(this.biomeTexture, worldPositionToUv(position))
      const data = texture(this.dataTexture, worldPositionToUv(position))
      const perlin = this.ctx.noises.perlin
      // Soft noise variation on bare orange only — meadow stays yellow-green.
      const noiseLarge = texture(perlin, position.mul(0.028)).r
      const noiseFine = texture(perlin, position.mul(0.09).add(vec2(0.41, 0.17))).r
      const dirtNoise = smoothstep(0.25, 0.75, noiseLarge.mul(0.7).add(noiseFine.mul(0.3)))

      // Soft edges on biome blend (no hard blobs).
      const grassW = smoothstep(0.08, 0.78, weights.x)
      const sandW = smoothstep(0.08, 0.78, weights.y)
      const rockW = smoothstep(0.08, 0.78, weights.z)
      const dirtW = smoothstep(0.08, 0.78, weights.w)
      const sum = grassW.add(sandW).add(rockW).add(dirtW)
      // Grass gaps use the blade family (#b8b62e…), not dark dirt.
      const grass = this.grassPaletteNode(position)
      const wet = smoothstep(0.15, 0.55, data.b)
      const sandCol = mix(sand, sandWet, wet)
      const dirtCol = mix(
        dirt,
        dirtWarm,
        dirtNoise.mul(0.55).add(smoothstep(0.35, 0.75, data.r).mul(0.35)),
      )
      const rockCol = mix(rock, rockShaded, smoothstep(0.4, 0.85, data.r))
      const rockSlab = this.ctx.floor
        ? this.ctx.floor.slabColor(position, rockCol, rockW.div(sum.max(0.0001)))
        : rockCol
      const blended = grass
        .mul(grassW)
        .add(sandCol.mul(sandW))
        .add(rockSlab.mul(rockW))
        .add(dirtCol.mul(dirtW))
        .div(sum.max(0.0001))
      // Prefer grass colour wherever meadow weight or density is present.
      const meadow = grassW.max(smoothstep(0.2, 0.65, data.g))
      return mix(mix(grass, blended, step(0.02, sum)), grass, meadow.mul(0.85))
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>
  }

  get worldSize(): number {
    return this.size
  }

  setWorld(world: World): void {
    this.world = world
    this.resize(world.size)
    this.computeHeights()
    this.writeTextures(true)
  }

  /** Re-bake grass / biome / water channels after tiles changed. */
  refreshGrassChannel(): void {
    if (!this.world) return
    this.writeTextures(false)
  }

  /**
   * Smooth surface height (world y) at a continuous world xz position:
   * bilinear on the height grid the terrain mesh is built from.
   */
  sampleSurfaceY(worldX: number, worldZ: number): number {
    if (!this.world) return 0
    const grid = this.grid
    const max = grid - 1
    let gx = worldX * TERRAIN_RES
    let gz = worldZ * TERRAIN_RES
    gx = gx < 0 ? 0 : gx > max ? max : gx
    gz = gz < 0 ? 0 : gz > max ? max : gz
    const x0 = Math.min(max - 1, Math.floor(gx))
    const z0 = Math.min(max - 1, Math.floor(gz))
    const tx = gx - x0
    const tz = gz - z0
    const h = this.heights
    const i = z0 * grid + x0
    const a = h[i]! * (1 - tx) + h[i + 1]! * tx
    const b = h[i + grid]! * (1 - tx) + h[i + grid + 1]! * tx
    return a * (1 - tz) + b * tz
  }

  /** Alias of `sampleSurfaceY` (continuous, bilinear). 0 without a world. */
  elevationY(x: number, z: number): number {
    return this.sampleSurfaceY(x, z)
  }

  /** Normalised depth (0 land .. 1 deep) at a world xz, bilinear over tiles. */
  sampleWaterDepth(worldX: number, worldZ: number): number {
    if (!this.world) return 0
    const size = this.size
    const fx = Math.min(size - 1, Math.max(0, worldX - 0.5))
    const fz = Math.min(size - 1, Math.max(0, worldZ - 0.5))
    const x0 = Math.min(size - 2, Math.floor(fx))
    const z0 = Math.min(size - 2, Math.floor(fz))
    const tx = fx - x0
    const tz = fz - z0
    const d = this.depth
    const i = z0 * size + x0
    const a = d[i]! * (1 - tx) + d[i + 1]! * tx
    const b = d[i + size]! * (1 - tx) + d[i + size + 1]! * tx
    return a * (1 - tz) + b * tz
  }

  /**
   * One PlaneGeometry covering `[0..size]²`, `size · TERRAIN_RES` segments per
   * side, vertex heights from the smooth height field.
   */
  createGeometry(): THREE.PlaneGeometry {
    const size = this.size
    const segments = size * TERRAIN_RES
    const geometry = new THREE.PlaneGeometry(size, size, segments, segments)
    const position = geometry.attributes['position'] as THREE.BufferAttribute
    const grid = segments + 1
    for (let iz = 0; iz < grid; iz++) {
      for (let ix = 0; ix < grid; ix++) {
        const v = iz * grid + ix
        // PlaneGeometry rows run +y -> -y; we map row index straight to +z, which
        // keeps the triangle winding facing up.
        position.setXYZ(v, ix / TERRAIN_RES, this.heights[v]!, iz / TERRAIN_RES)
      }
    }
    position.needsUpdate = true
    geometry.deleteAttribute('uv')
    geometry.computeVertexNormals()
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return geometry
  }

  dispose(): void {
    this.dataTexture.dispose()
    this.biomeTexture.dispose()
    this.elevationTexture.dispose()
    this.world = null
  }

  private createLinearTexture(
    format: THREE.PixelFormat,
    data: Uint8Array | Uint16Array,
    type: THREE.TextureDataType,
  ): THREE.DataTexture {
    const tex = new THREE.DataTexture(data, 1, 1, format, type)
    tex.colorSpace = THREE.NoColorSpace
    tex.minFilter = THREE.LinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.wrapS = THREE.ClampToEdgeWrapping
    tex.wrapT = THREE.ClampToEdgeWrapping
    tex.needsUpdate = true
    return tex
  }

  private resize(size: number): void {
    if (size === this.size) return
    this.size = size
    this.grid = size * TERRAIN_RES + 1
    this.worldSizeUniform.value = size
    this.gridSizeUniform.value = this.grid
    this.heights = new Float32Array(this.grid * this.grid)
    this.tileElev = new Float32Array(size * size)
    this.depth = new Float32Array(size * size)

    // Dimensions changed: drop the GPU copy, then swap the CPU image.
    this.dataTexture.dispose()
    this.dataTexture.image = { data: new Uint8Array(size * size * 4), width: size, height: size }
    this.biomeTexture.dispose()
    this.biomeTexture.image = { data: new Uint8Array(size * size * 4), width: size, height: size }
    this.elevationTexture.dispose()
    this.elevationTexture.image = {
      data: new Uint16Array(this.grid * this.grid),
      width: this.grid,
      height: this.grid,
    }
  }

  /**
   * Height grid from a smoothed island mask: bilinear landness, two blur
   * passes, plus low-frequency domain-warp on the shore so coasts are curves
   * instead of tile staircases.
   */
  private computeHeights(): void {
    const world = this.world
    if (!world) return
    const size = world.size
    const grid = this.grid
    const tileElev = this.tileElev
    const landMask = new Float32Array(size * size)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = world.get(x, y)
        tileElev[y * size + x] = tileElevation(world, x, y, type)
        landMask[y * size + x] = type === 'sea' || type === 'freshwater' ? 0 : 1
      }
    }

    // Two separable blurs on the land mask (soft shoreline).
    const blurMask = (src: Float32Array): Float32Array => {
      const tmp = new Float32Array(size * size)
      const out = new Float32Array(size * size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const l = src[y * size + Math.max(0, x - 1)]!
          const c = src[y * size + x]!
          const r = src[y * size + Math.min(size - 1, x + 1)]!
          tmp[y * size + x] = l * 0.25 + c * 0.5 + r * 0.25
        }
      }
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const u = tmp[Math.max(0, y - 1) * size + x]!
          const c = tmp[y * size + x]!
          const d = tmp[Math.min(size - 1, y + 1) * size + x]!
          out[y * size + x] = u * 0.25 + c * 0.5 + d * 0.25
        }
      }
      return out
    }
    const softMask = blurMask(blurMask(landMask))

    const sampleBilinear = (field: Float32Array, fx: number, fz: number): number => {
      const x = Math.min(size - 1, Math.max(0, fx))
      const z = Math.min(size - 1, Math.max(0, fz))
      const x0 = Math.min(size - 2, Math.floor(x))
      const z0 = Math.min(size - 2, Math.floor(z))
      const tx = x - x0
      const tz = z - z0
      const i = z0 * size + x0
      const a = field[i]! * (1 - tx) + field[i + 1]! * tx
      const b = field[i + size]! * (1 - tx) + field[i + size + 1]! * tx
      return a * (1 - tz) + b * tz
    }

    const warpSeed = (world.seed ^ 0xc0a5c0a5) >>> 0
    const warpSeed2 = (warpSeed ^ 0x9e3779b9) >>> 0
    const WARP = 0.65
    const raw = new Float32Array(grid * grid)
    for (let gz = 0; gz < grid; gz++) {
      for (let gx = 0; gx < grid; gx++) {
        const wx = gx / TERRAIN_RES
        const wz = gz / TERRAIN_RES
        // Low-frequency domain warp on the shore edge.
        const n1 = valueNoise2D(warpSeed, wx * 0.07, wz * 0.07)
        const n2 = valueNoise2D(warpSeed2, wx * 0.07 + 17.3, wz * 0.07 + 9.1)
        const sx = wx - 0.5 + (n1 - 0.5) * WARP
        const sz = wz - 0.5 + (n2 - 0.5) * WARP
        const landness = sampleBilinear(softMask, sx, sz)
        const landH = sampleBilinear(tileElev, sx, sz)
        // Smooth land ↔ seabed blend (curved shore, not binary steps).
        const edge = landness * landness * (3 - 2 * landness)
        const bed = landH < SEA_LEVEL ? landH : SEA_BED
        raw[gz * grid + gx] = bed + (Math.max(landH, SEA_LEVEL + 0.04) - bed) * edge
      }
    }

    // Two 1-2-1 blur passes on the height field.
    const blurHeight = (src: Float32Array): Float32Array => {
      const tmp = new Float32Array(grid * grid)
      const out = new Float32Array(grid * grid)
      for (let gz = 0; gz < grid; gz++) {
        for (let gx = 0; gx < grid; gx++) {
          const l = src[gz * grid + Math.max(0, gx - 1)]!
          const c = src[gz * grid + gx]!
          const r = src[gz * grid + Math.min(grid - 1, gx + 1)]!
          tmp[gz * grid + gx] = l * 0.25 + c * 0.5 + r * 0.25
        }
      }
      for (let gz = 0; gz < grid; gz++) {
        for (let gx = 0; gx < grid; gx++) {
          const u = tmp[Math.max(0, gz - 1) * grid + gx]!
          const c = tmp[gz * grid + gx]!
          const d = tmp[Math.min(grid - 1, gz + 1) * grid + gx]!
          out[gz * grid + gx] = u * 0.25 + c * 0.5 + d * 0.25
        }
      }
      return out
    }
    const heights = this.heights
    heights.set(blurHeight(blurHeight(raw)))

    // Keep sea / ponds below the water plane after blur (small basins otherwise
    // fill in and read as dry sand pits with a pink shore halo).
    for (let gz = 0; gz < grid; gz++) {
      for (let gx = 0; gx < grid; gx++) {
        const tx = Math.min(size - 1, Math.max(0, Math.floor(gx / TERRAIN_RES)))
        const tz = Math.min(size - 1, Math.max(0, Math.floor(gz / TERRAIN_RES)))
        const type = world.get(tx, tz)
        if (type !== 'sea' && type !== 'freshwater') continue
        const bed = type === 'freshwater' ? POND_BED : SEA_BED
        const i = gz * grid + gx
        heights[i] = Math.min(heights[i]!, bed + 0.02)
      }
    }

    const elevationData = this.elevationTexture.image.data as Uint16Array
    for (let i = 0; i < heights.length; i++) {
      elevationData[i] = THREE.DataUtils.toHalfFloat(heights[i]!)
    }
  }

  private writeTextures(includeElevation: boolean): void {
    const world = this.world
    if (!world) return
    const size = world.size
    const data = this.dataTexture.image.data as Uint8Array
    const biome = this.biomeTexture.image.data as Uint8Array
    const weights: [number, number, number, number] = [0, 0, 0, 0]

    // Water depth from distance to shore (sea) / bank (freshwater).
    const seaDist = distanceField(size, (i) => world.tiles[(i / size) | 0]![i % size] !== 'sea')
    const freshDist = distanceField(size, (i) => world.tiles[(i / size) | 0]![i % size] !== 'freshwater')

    const spawn = world.findSpawn()

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = world.get(x, y)
        const i = y * size + x
        const i4 = i * 4
        const elevation = this.tileElev[i]!
        data[i4] = Math.round(Math.min(1, Math.max(0, elevation / ELEVATION_RANGE)) * 255)
        data[i4 + 1] = Math.round(
          grassDensity(world, x, y, type, spawn.x, spawn.y) * 255,
        )

        let depth = 0
        if (type === 'sea') depth = Math.min(1, Math.max(0, (seaDist[i]! - 0.5) / DEEP_TILES))
        else if (type === 'freshwater') depth = Math.min(0.55, 0.14 + freshDist[i]! * 0.1)
        this.depth[i] = depth
        data[i4 + 2] = Math.round(depth * 255)
        data[i4 + 3] = type === 'freshwater' ? 255 : 0

        const bare = bareGroundMask(world, x, y, type)
        // Inland sand (no water neighbour) → grass meadow, not dry pits.
        let biomeType = type
        if (type === 'sand' && !adjacentToWater(world, x, y)) biomeType = 'grass'
        biomeWeights(biomeType, landT(world, x, y, biomeType), bare, weights)
        biome[i4] = Math.round(weights[0] * 255)
        biome[i4 + 1] = Math.round(weights[1] * 255)
        biome[i4 + 2] = Math.round(weights[2] * 255)
        biome[i4 + 3] = Math.round(weights[3] * 255)
        // Inland remapped sand still gets meadow grass density.
        if (biomeType === 'grass' && type === 'sand') {
          data[i4 + 1] = Math.round(
            grassDensity(world, x, y, 'grass', spawn.x, spawn.y) * 255,
          )
        }
      }
    }

    this.dataTexture.needsUpdate = true
    this.biomeTexture.needsUpdate = true
    if (includeElevation) this.elevationTexture.needsUpdate = true
  }
}