import * as THREE from 'three/webgpu'
import { Fn, If, color, float, mix, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { isWaterTile, type TileType, type World } from '../../world'
import { createRng } from '../../worldgen'
import { Palette } from '../palette'
import type { EnvContext } from './context'

/** Salt for the clumpy grass-density value noise. */
const GRASS_CLUMP_SALT = 0x67a55e5

/** Max land elevation (0.22 + 2.15) with a little headroom, used to pack R. */
const ELEVATION_RANGE = 2.5

/**
 * Vertices per tile edge on the terrain mesh / elevation texture.
 * 4× upsample of the tile grid so coasts can curve instead of stair-step.
 */
export const TERRAIN_RES = 4

/** World y of the water plane (sea and freshwater share it). */
export const SEA_LEVEL = 0.02

/** Shallow shelf just off the beach (metres below sea level). */
const SEA_SHELF = 0.12
/** Open-sea bed depth (metres below sea level) — hits full deep colour. */
const SEA_DEEP = 1.55
/** Pond centre depth (metres below sea level). */
const POND_DEEP = 1.1

/** Metres of water column that map to full deep colour (matches WaterSurface). */
const DEEP_METRES = 1.5

/** Max coast slope (~25°). tan(25°) ≈ 0.466. */
const MAX_COAST_SLOPE = 0.466

/** Domain-warp amplitude near the coast (tiles). */
const COAST_WARP = 0.6

const GRASS_HEX = Palette.grassMain
const DIRT_HEX = Palette.ground
const SAND_HEX = Palette.sand
const ROCK_HEX = Palette.rock

/**
 * Chebyshev distance in tiles to the nearest land cell (0 on land / shore).
 * Caps at 8 so deep colour settles a short way offshore.
 */
function distToLand(world: World, x: number, y: number): number {
  let best = 8
  for (let r = 0; r <= 8; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
        const nx = x + dx
        const ny = y + dy
        if (!world.inBounds(nx, ny)) continue
        const t = world.get(nx, ny)
        if (t !== 'sea' && t !== 'freshwater') return r
      }
    }
  }
  return best
}

/** Land tile top (before smoothing). Sea / freshwater become the seabed / pond dip. */
function tileElevation(world: World, x: number, y: number, type: TileType): number {
  if (type === 'sea') {
    // Smooth 0…1.5 m ramp: shelf at the beach → full deep a few tiles out.
    const d = distToLand(world, x, y)
    const t = Math.min(1, d / 5)
    const smooth = t * t * (3 - 2 * t)
    return SEA_LEVEL - (SEA_SHELF + (SEA_DEEP - SEA_SHELF) * smooth)
  }
  if (type === 'freshwater') {
    const d = distToLand(world, x, y)
    const t = Math.min(1, d / 3)
    const smooth = t * t * (3 - 2 * t)
    return SEA_LEVEL - (SEA_SHELF + (POND_DEEP - SEA_SHELF) * smooth)
  }
  return 0.22 + landT(world, x, y, type) * 2.15
}

/** 0..1 normalised land height of a tile (0 for water). */
function landT(world: World, x: number, y: number, type: TileType): number {
  if (type === 'sea' || type === 'freshwater') return 0
  // Use a fixed scale for authored heights so a uniform meadow still has relief
  // above the beach band, even on maps with no low or high tiles.
  const min = world.isCustomMap ? 0.05 : world.landHMin
  const max = world.isCustomMap ? 0.75 : world.landHMax
  const span = Math.max(1e-4, max - min)
  const t = (world.heightAt(x, y) - min) / span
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
  // Inland bare: rarer soft clearings (~8%), not dark mud blotches.
  let bare = soft > 0.82 ? (soft - 0.82) / 0.18 : 0
  bare = bare * bare * (3 - 2 * bare) * 0.55
  // Beach colour comes from the continuous height band in groundColorNode —
  // do not force an orange dirt halo around every water neighbour.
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
  /** Continuous surface height at the tile centre; sand band kills grass. */
  surfaceY?: number,
): number {
  if (!isGrassBiomeTile(type)) return 0
  if (type === 'sand' || type === 'sea' || type === 'freshwater' || type === 'stone') return 0
  // No grass on the beach band (sea level .. +0.35 m).
  if (surfaceY !== undefined && surfaceY < SEA_LEVEL + 0.35) return 0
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
 * Bakes tile data into textures the grass / ground / water shaders sample by
 * world xz, and owns the smooth height field the terrain mesh stands on.
 *
 * Textures (linear filtered, clamped, `size × size` tiles unless noted):
 * - `data`   RGBA8: R elevation / 2.5, G grass density, B water depth 0..1
 *            (0 on land), A normalised distance from shore for water colour.
 * - `biome`  RGBA8: grass / sand / rock / dirt weights.
 * - `elevation` R16F, `(size·RES + 1)²` vertices: the height field itself.
 */
export class IslandTerrain {
  readonly worldSizeUniform = uniform(1)
  /** Vertices along one edge of the height grid. */
  readonly gridSizeUniform = uniform(1)
  readonly surfaceLevel = uniform(SEA_LEVEL)
  readonly shoreTime = uniform(0)

  /** Returns vec4 (elevation, grass density, water depth, distance from shore). */
  readonly terrainNode: (position: THREE.Node<'vec2'>) => THREE.TextureNode
  /** Smooth surface height (world y) for a world xz position -> float. */
  readonly elevationNode: (position: THREE.Node<'vec2'>) => THREE.Node<'float'>
  readonly seaExposureNode: (position: THREE.Node<'vec2'>) => THREE.Node<'float'>
  readonly waterShelfNode: (position: THREE.Node<'vec2'>) => THREE.Node<'float'>
  readonly waterColorNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>
  /** Sea surf at a signed height above the waterline: wash, foam, ocean exposure. */
  readonly shoreWashNode: (
    position: THREE.Node<'vec2'>,
    aboveSea: THREE.Node<'float'>,
  ) => THREE.Node<'vec3'>
  /** Grass palette (olive -> yellow-green with orange patches) at a world xz -> vec3. */
  readonly grassPaletteNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>
  /** How strongly grass grows on the dry side of the beach. */
  readonly grassFringeNode: (
    position: THREE.Node<'vec2'>,
    aboveSea: THREE.Node<'float'>,
  ) => THREE.Node<'float'>
  /** Soft biome-blended ground colour at a world xz -> vec3. */
  readonly groundColorNode: (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>

  readonly dataTexture: THREE.DataTexture
  readonly biomeTexture: THREE.DataTexture
  readonly elevationTexture: THREE.DataTexture
  private readonly seaExposureTexture: THREE.DataTexture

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
    this.seaExposureTexture = this.createLinearTexture(THREE.RedFormat, new Uint8Array(1), THREE.UnsignedByteType)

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

    this.seaExposureNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const size = this.worldSizeUniform
      const edge = position.x.min(position.y).min(size.sub(position.x)).min(size.sub(position.y))
      const exposure = texture(this.seaExposureTexture, worldPositionToUv(position)).level(float(0)).r
      return smoothstep(0.15, 0.9, exposure)
        .mul(smoothstep(0, 1.5, edge))
    }) as unknown as typeof this.seaExposureNode

    this.waterShelfNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const size = this.worldSizeUniform
      const edge = position.x.min(position.y).min(size.sub(position.x)).min(size.sub(position.y))
      const shelf = texture(this.dataTexture, worldPositionToUv(position)).level(float(0)).a
      return shelf.mul(-3.5).exp().mul(smoothstep(0, 6, edge))
    }) as unknown as typeof this.waterShelfNode

    this.waterColorNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const wind = ctx.wind
      const scroll = wind.direction.mul(wind.localTime.mul(0.025))
      const ripple = texture(ctx.noises.perlin, position.mul(0.14).add(scroll)).level(float(0)).r
      return mix(color(Palette.seaDeep), color(Palette.seaShallow), this.waterShelfNode(position))
        .add(ripple.sub(0.5).mul(0.006))
    }) as unknown as typeof this.waterColorNode

    this.shoreWashNode = Fn(([position, aboveSea]: [THREE.Node<'vec2'>, THREE.Node<'float'>]) => {
      const exposure = this.seaExposureNode(position)
      const deepWash = smoothstep(-0.62, -0.48, aboveSea).oneMinus()
      const result = vec3(deepWash.mul(exposure), 0, exposure).toVar()
      If(exposure.greaterThan(0.01).and(aboveSea.greaterThan(-0.62)).and(aboveSea.lessThan(0.48)), () => {
        const perlin = this.ctx.noises.perlin
        const swell = texture(perlin, position.mul(0.055)).level(float(0)).r
        const bubbles = texture(perlin, position.mul(0.48)).level(float(0)).r
        // Stagger neighbouring waves and let them recede more slowly than they arrive.
        const phase = this.shoreTime.mul(0.23).add(swell.mul(0.65)).fract()
        const surge = smoothstep(0.01, 0.42, phase)
          .mul(smoothstep(0.45, 0.99, phase).oneMinus())
        const reach = surge.mul(0.47).sub(0.17).add(bubbles.sub(0.5).mul(0.07))
        const behindFront = reach.sub(aboveSea)
        const wash = smoothstep(-0.035, 0.047, behindFront)
        const foam = smoothstep(-0.025, 0.016, behindFront)
          .mul(smoothstep(0.019, 0.085, behindFront).oneMinus())
          .mul(smoothstep(0.25, 0.64, bubbles).mul(0.64).add(0.36))
          .mul(mix(0.34, 1, surge))
        result.assign(vec3(wash.mul(exposure), foam.mul(exposure), exposure))
      })
      return result
    }) as unknown as typeof this.shoreWashNode

    const grassBase = uniform(color(GRASS_HEX))
    this.grassPaletteNode = Fn(([position]: [THREE.Node<'vec2'>]) => {
      const grain = texture(this.ctx.noises.perlin, position.mul(1.6)).r
      return grassBase.mul(mix(0.91, 1.05, grain))
    }) as unknown as (position: THREE.Node<'vec2'>) => THREE.Node<'vec3'>

    this.grassFringeNode = Fn(([position, aboveSea]: [THREE.Node<'vec2'>, THREE.Node<'float'>]) => {
      const patches = texture(ctx.noises.perlin, position.mul(0.115).add(vec2(0.19, 0.61)))
        .level(float(0)).r.clamp(0, 1)
      // The waves top out below this band. World-space patches break up
      // the dry-side edge without tracing the tile grid.
      const dry = smoothstep(0.35, 0.54, aboveSea)
      const patchHeight = aboveSea.add(patches.sub(0.5).mul(0.40))
      return dry.mul(smoothstep(0.42, 0.90, patchHeight))
    }) as unknown as typeof this.grassFringeNode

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
      // Continuous elevation texture (hi-res). data.r is the same height at
      // tile centres / ELEVATION_RANGE — keep as a soft max so a failed
      // half-float upload cannot paint the whole island as seabed.
      const elev = this.elevationNode(position).max(data.r.mul(ELEVATION_RANGE))
      const aboveSea = elev.sub(this.surfaceLevel)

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
      // Grass gaps use the same green as the blades.
      const grass = this.grassPaletteNode(position)
      const wet = smoothstep(0.025, 0.27, aboveSea).oneMinus()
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
      // Keep meadow green even where light dirt or stone weights overlap.
      const meadow = grassW.max(smoothstep(0.15, 0.55, data.g)).clamp(0, 1)
      let land = mix(blended, grass, meadow.max(0.7)).toVar()

      // Match the ground's patches to the blades, leaving sand between tufts.
      const fringe = this.grassFringeNode(position, aboveSea)
      const sandAmt = fringe.oneMinus().max(sandW).mul(rockW.oneMinus())
      land.assign(mix(land, sandCol, sandAmt))

      const under = float(1).sub(smoothstep(-0.04, 0.0, aboveSea))
      land.assign(mix(land, sandWet, under.mul(0.85).mul(float(1).sub(rockW.mul(0.35)))))

      return land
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
    if (import.meta.env.DEV) {
      console.info('[render3d] terrain grass colour', GRASS_HEX, '(Palette.grassMain)')
    }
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

  /**
   * Normalised depth (0 land .. 1 deep) at a world xz, from the continuous
   * heightfield: `(seaLevel - height) / DEEP_METRES`. Same field the mesh and
   * water plane read — no tile-distance staircases.
   */
  sampleWaterDepth(worldX: number, worldZ: number): number {
    if (!this.world) return 0
    const h = this.sampleSurfaceY(worldX, worldZ)
    return Math.min(1, Math.max(0, (SEA_LEVEL - h) / DEEP_METRES))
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
    this.seaExposureTexture.dispose()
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
    // Also rebuild when upsample density changes (HMR / TERRAIN_RES).
    const nextGrid = size * TERRAIN_RES + 1
    if (size === this.size && nextGrid === this.grid) return
    this.size = size
    this.grid = nextGrid
    this.worldSizeUniform.value = size
    this.gridSizeUniform.value = this.grid
    this.heights = new Float32Array(this.grid * this.grid)
    this.tileElev = new Float32Array(size * size)
    this.depth = new Float32Array(size * size)

    // Release the old GPU allocation without replacing the DataTexture objects
    // the materials reference. needsUpdate alone only uploads to the old size.
    this.dataTexture.dispose()
    this.biomeTexture.dispose()
    this.elevationTexture.dispose()
    this.seaExposureTexture.dispose()
    this.dataTexture.image = { data: new Uint8Array(size * size * 4), width: size, height: size }
    this.dataTexture.needsUpdate = true
    this.biomeTexture.image = { data: new Uint8Array(size * size * 4), width: size, height: size }
    this.biomeTexture.needsUpdate = true
    this.elevationTexture.image = {
      data: new Uint16Array(this.grid * this.grid),
      width: this.grid,
      height: this.grid,
    }
    this.elevationTexture.needsUpdate = true
    this.seaExposureTexture.image = { data: new Uint8Array(size * size), width: size, height: size }
    this.seaExposureTexture.needsUpdate = true
  }

  /**
   * Continuous heightfield: tile samples → 4× bicubic upsample → 2 Gaussian
   * blurs → coast-only domain warp (~0.6 tiles) → slope clamp (~25°).
   * Mesh, water depth, beach band and grass all read this same field.
   * The final shore follows the tile grid so water and traversable land remain
   * visible, including narrow channels and paths in hand-authored maps.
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

    // Catmull-Rom cubic on a 1D slice of a size×size field.
    const cubic1D = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
      const t2 = t * t
      const t3 = t2 * t
      return (
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
      )
    }
    const sampleAt = (field: Float32Array, ix: number, iy: number): number => {
      const x = ix < 0 ? 0 : ix > size - 1 ? size - 1 : ix
      const y = iy < 0 ? 0 : iy > size - 1 ? size - 1 : iy
      return field[y * size + x]!
    }
    const sampleBicubic = (field: Float32Array, fx: number, fz: number): number => {
      const x = Math.min(size - 1, Math.max(0, fx))
      const z = Math.min(size - 1, Math.max(0, fz))
      const x1 = Math.floor(x)
      const z1 = Math.floor(z)
      const tx = x - x1
      const tz = z - z1
      const col = (ox: number): number => {
        const c0 = sampleAt(field, x1 + ox, z1 - 1)
        const c1 = sampleAt(field, x1 + ox, z1)
        const c2 = sampleAt(field, x1 + ox, z1 + 1)
        const c3 = sampleAt(field, x1 + ox, z1 + 2)
        return cubic1D(c0, c1, c2, c3, tz)
      }
      return cubic1D(col(-1), col(0), col(1), col(2), tx)
    }

    // Separable 5-tap Gaussian ([1,4,6,4,1]/16). `passes` = full H+V pairs.
    const gaussianBlur = (src: Float32Array, dim: number, passes = 2): Float32Array => {
      const once = (input: Float32Array): Float32Array => {
        const tmp = new Float32Array(dim * dim)
        const out = new Float32Array(dim * dim)
        const at = (f: Float32Array, x: number, y: number) =>
          f[y * dim + Math.min(dim - 1, Math.max(0, x))]!
        for (let y = 0; y < dim; y++) {
          for (let x = 0; x < dim; x++) {
            tmp[y * dim + x] =
              (at(input, x - 2, y) +
                at(input, x - 1, y) * 4 +
                at(input, x, y) * 6 +
                at(input, x + 1, y) * 4 +
                at(input, x + 2, y)) /
              16
          }
        }
        for (let y = 0; y < dim; y++) {
          for (let x = 0; x < dim; x++) {
            out[y * dim + x] =
              (at(tmp, x, y - 2) +
                at(tmp, x, y - 1) * 4 +
                at(tmp, x, y) * 6 +
                at(tmp, x, y + 1) * 4 +
                at(tmp, x, y + 2)) /
              16
          }
        }
        return out
      }
      let cur = src
      for (let i = 0; i < passes; i++) cur = once(cur)
      return cur
    }

    // Extra mask blur so small ponds and coasts lose the tile stairstep.
    const softMask = gaussianBlur(landMask, size, 3)
    const softElev = gaussianBlur(tileElev, size, 2)

    const warpSeed = (world.seed ^ 0xc0a5c0a5) >>> 0
    const warpSeed2 = (warpSeed ^ 0x9e3779b9) >>> 0
    const raw = new Float32Array(grid * grid)
    for (let gz = 0; gz < grid; gz++) {
      for (let gx = 0; gx < grid; gx++) {
        const wx = gx / TERRAIN_RES
        const wz = gz / TERRAIN_RES
        // Warp only near the coast (landness ≈ 0.5); inland / open sea stay still.
        const preLand = sampleBicubic(softMask, wx - 0.5, wz - 0.5)
        const coast = Math.max(0, 1 - Math.abs(preLand - 0.5) * 2)
        const coastW = coast * coast
        const n1 = valueNoise2D(warpSeed, wx * 0.07, wz * 0.07)
        const n2 = valueNoise2D(warpSeed2, wx * 0.07 + 17.3, wz * 0.07 + 9.1)
        const sx = wx - 0.5 + (n1 - 0.5) * COAST_WARP * coastW
        const sz = wz - 0.5 + (n2 - 0.5) * COAST_WARP * coastW
        const landH = sampleBicubic(softElev, sx, sz)
        if (world.isCustomMap) {
          raw[gz * grid + gx] = landH
          continue
        }
        const landness = Math.min(1, Math.max(0, sampleBicubic(softMask, sx, sz)))
        const edge = landness * landness * (3 - 2 * landness)
        // Bed from sampled elevation when already underwater, else deep shelf.
        const bed = landH < SEA_LEVEL ? landH : SEA_LEVEL - SEA_DEEP
        const landTop = Math.max(landH, SEA_LEVEL + 0.04)
        const h = bed + (landTop - bed) * edge
        raw[gz * grid + gx] = Number.isFinite(h) ? h : SEA_LEVEL - SEA_DEEP
      }
    }

    const heights = this.heights
    heights.set(gaussianBlur(raw, grid, 2))
    for (let i = 0; i < heights.length; i++) {
      if (!Number.isFinite(heights[i]!)) heights[i] = SEA_LEVEL - SEA_DEEP
    }

    const maxDh = MAX_COAST_SLOPE / TERRAIN_RES
    if (world.isCustomMap) {
      // The blurred relief can swallow a narrow path or fill a small pond.
      // Use the authored mask for the sign, including between tile centres.
      // Reuse the raw buffer for heights relative to the waterline.
      for (let gz = 0; gz < grid; gz++) {
        for (let gx = 0; gx < grid; gx++) {
          const mask = sampleBicubic(landMask, gx / TERRAIN_RES - 0.5, gz / TERRAIN_RES - 0.5)
          const shore = Math.max(-1, Math.min(1, 2 * mask - 1))
          const i = gz * grid + gx
          const relief = Math.max(SEA_SHELF, Math.sign(shore) * (heights[i]! - SEA_LEVEL))
          raw[i] = shore * relief
        }
      }

      // Each end of an edge that crosses the waterline gets half the slope
      // budget. Spread that limit inland and offshore without changing signs.
      for (let gz = 0; gz < grid; gz++) {
        for (let gx = 0; gx < grid; gx++) {
          const i = gz * grid + gx
          const h = raw[i]!
          const crossesWaterline =
            (gx > 0 && h * raw[i - 1]! < 0) ||
            (gx < grid - 1 && h * raw[i + 1]! < 0) ||
            (gz > 0 && h * raw[i - grid]! < 0) ||
            (gz < grid - 1 && h * raw[i + grid]! < 0)
          heights[i] = crossesWaterline ? Math.min(Math.abs(h), maxDh / 2) : Math.abs(h)
        }
      }
      for (let i = 0; i < heights.length; i++) {
        if (i % grid > 0) heights[i] = Math.min(heights[i]!, heights[i - 1]! + maxDh)
        if (i >= grid) heights[i] = Math.min(heights[i]!, heights[i - grid]! + maxDh)
      }
      for (let i = heights.length - 1; i >= 0; i--) {
        if (i % grid < grid - 1) heights[i] = Math.min(heights[i]!, heights[i + 1]! + maxDh)
        if (i + grid < heights.length) heights[i] = Math.min(heights[i]!, heights[i + grid]! + maxDh)
      }
      for (let i = 0; i < heights.length; i++) {
        heights[i] = SEA_LEVEL + Math.sign(raw[i]!) * heights[i]!
      }
    } else {
      // Cap slope ≈ 25° so banks never read as vertical purple-shadow walls.
      for (let pass = 0; pass < 2; pass++) {
        for (let gz = 0; gz < grid; gz++) {
          for (let gx = 0; gx < grid; gx++) {
            const i = gz * grid + gx
            let h = heights[i]!
            if (gx > 0) {
              const n = heights[i - 1]!
              if (h - n > maxDh) h = n + maxDh
              else if (n - h > maxDh) h = n - maxDh
            }
            if (gz > 0) {
              const n = heights[i - grid]!
              if (h - n > maxDh) h = n + maxDh
              else if (n - h > maxDh) h = n - maxDh
            }
            heights[i] = h
          }
        }
      }
      // Soft tile-centre agreement with the sim (no whole-cell clamp = no stairs).
      for (let ty = 0; ty < size; ty++) {
        for (let tx = 0; tx < size; tx++) {
          const type = world.get(tx, ty)
          const cx = Math.round((tx + 0.5) * TERRAIN_RES)
          const cz = Math.round((ty + 0.5) * TERRAIN_RES)
          if (cx < 0 || cz < 0 || cx >= grid || cz >= grid) continue
          const i = cz * grid + cx
          const h = heights[i]!
          if (type === 'sea' || type === 'freshwater') {
            if (h >= SEA_LEVEL - 0.01) {
              const bed =
                type === 'freshwater' ? SEA_LEVEL - POND_DEEP * 0.45 : SEA_LEVEL - SEA_SHELF
              heights[i] = Math.min(h, bed)
            }
          } else if (h < SEA_LEVEL + 0.03) {
            heights[i] = SEA_LEVEL + 0.04
          }
        }
      }
    }

    const elevationData = this.elevationTexture.image.data as Uint16Array
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i]!
      elevationData[i] = THREE.DataUtils.toHalfFloat(Number.isFinite(h) ? h : SEA_LEVEL)
    }
    this.elevationTexture.needsUpdate = true
  }

  private writeTextures(includeElevation: boolean): void {
    const world = this.world
    if (!world) return
    const size = world.size
    const data = this.dataTexture.image.data as Uint8Array
    const biome = this.biomeTexture.image.data as Uint8Array
    const seaExposure = this.seaExposureTexture.image.data as Uint8Array
    const weights: [number, number, number, number] = [0, 0, 0, 0]

    const spawn = world.findSpawn()

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = world.get(x, y)
        const i = y * size + x
        const i4 = i * 4
        // Continuous height at the tile centre (same field as the mesh / water).
        const elevation = this.sampleSurfaceY(x + 0.5, y + 0.5)
        data[i4] = Math.round(Math.min(1, Math.max(0, elevation / ELEVATION_RANGE)) * 255)
        data[i4 + 1] = Math.round(
          grassDensity(world, x, y, type, spawn.x, spawn.y, elevation) * 255,
        )

        const depth = Math.min(1, Math.max(0, (SEA_LEVEL - elevation) / DEEP_METRES))
        this.depth[i] = depth
        data[i4 + 2] = Math.round(depth * 255)
        if (includeElevation) {
          // Colour the water from a smooth coastal shelf. Keep the real depth
          // in B for effects that need to know how far below water the mesh is.
          const shoreDistance = type === 'sea' || type === 'freshwater'
            ? distToLand(world, x, y)
            : 0
          data[i4 + 3] = Math.round(Math.min(1, shoreDistance / 5) * 255)
          // Give the wave room to run up the sand while keeping ponds quiet.
          let exposure = type === 'sea' ? 255 : 0
          if (!isWaterTile(type)) {
            for (let dy = -2; dy <= 2; dy++) {
              for (let dx = -2; dx <= 2; dx++) {
                if (!world.inBounds(x + dx, y + dy) || world.get(x + dx, y + dy) !== 'sea') continue
                const neighborExposure = Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? 255 : 160
                exposure = Math.max(exposure, neighborExposure)
              }
            }
          }
          seaExposure[i] = exposure
        }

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
            grassDensity(world, x, y, 'grass', spawn.x, spawn.y, elevation) * 255,
          )
        }
      }
    }

    this.dataTexture.needsUpdate = true
    this.biomeTexture.needsUpdate = true
    if (includeElevation) {
      this.elevationTexture.needsUpdate = true
      this.seaExposureTexture.needsUpdate = true
    }
  }
}
