import * as THREE from 'three/webgpu'
import { pass, renderOutput } from 'three/tsl'
import { createRng } from '../../worldgen'
import type { TileType, World } from '../../world'
import { Palette } from '../palette'
import { Bushes } from './bushes'
import type { EnvContext, EnvQuality } from './context'
import { DayCycles } from './dayCycles'
import { Floor } from './floor'
import { EnvFog } from './fog'
import { Flowers, type FlowerSite } from './flowers'
import { createFoliageSdfTexture } from './foliageTexture'
import { Grass } from './grass'
import { Leaves } from './leaves'
import { EnvLighting } from './lighting'
import { Lightnings } from './lightnings'
import { loadEnvModels, type EnvModels } from './models'
import { Noises } from './noises'
import { createBloom, type BloomNode } from './passes/bloom'
import { cheapDof, type CheapDof } from './passes/cheapDof'
import { RainLines } from './rainLines'
import { Snow } from './snow'
import { IslandTerrain } from './terrain'
import { TerrainMesh } from './terrainMesh'
import { Ticker } from './ticker'
import { Tracks } from './tracks'
import { Trees } from './trees'
import { Water } from './water'
import { Wind } from './wind'
import { WindLines } from './windLines'
import {
  burntTreeAsModel,
  worldAssetMaterial,
  type FittedWorldMesh,
  type WorldAssets,
} from './worldAssets'

/** What the caller must provide; everything else is created by `Environment`. */
export interface EnvInit {
  scene: THREE.Scene
  camera: THREE.Camera
  renderer: THREE.Renderer
  quality?: EnvQuality
  viewRadius?: number
}

const DEFAULT_VIEW_RADIUS = 30

/** Optional per-frame inputs from the sim (read only; the sim is never touched). */
export interface EnvSyncExtras {
  /** Absolute in-game hours; drives the day cycle. */
  gameHours?: number
  /**
   * When true with `gameHours`, drive the sun even if View freeze / presets
   * are on (empty Play clock).
   */
  forceDayCycle?: boolean
  raining?: boolean
  storming?: boolean
  /** Dark sky / storm mood without rain (god Thunder). */
  thundering?: boolean
  /** Not produced by the sim yet: snow stays off unless this is true. */
  snowing?: boolean
}

/** Per-tile deterministic hash: same seed + tile -> same placement. */
function hashTile(seed: number, x: number, y: number): number {
  let h = (seed ^ Math.imul(x + 1, 0x85ebca6b) ^ Math.imul(y + 1, 0xc2b2ae35)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0
  return (h ^ (h >>> 16)) >>> 0
}

function isTreeTile(type: TileType): boolean {
  return type === 'tree' || type === 'burningTree'
}

function isBushTile(type: TileType): boolean {
  return type === 'berry' || type === 'poisonBerry'
}

/** Tiles around a tree that make it a "waterside" (birch) tree. */
const WATERSIDE_RADIUS = 3
/** Cherry minority (~15%); remainder is oak inland / birch waterside. */
const CHERRY_CHANCE = 0.15
/** Visual thinning: keep about one trunk per two tree tiles. */
const TREE_KEEP_CHANCE = 0.52
/** Minimum spacing between visible trunks (tiles). */
const TREE_MIN_SPACING = 1.7
/** Trunk scale vs the man (1.3×): trees should tower over him. */
const TREE_SCALE_MIN = 1.85
const TREE_SCALE_MAX = 2.7

type Species = 'oak' | 'birch' | 'cherry'

/** Sand / freshwater / sea within `WATERSIDE_RADIUS` tiles (Chebyshev). */
function nearWater(world: World, x: number, y: number): boolean {
  for (let dy = -WATERSIDE_RADIUS; dy <= WATERSIDE_RADIUS; dy++) {
    for (let dx = -WATERSIDE_RADIUS; dx <= WATERSIDE_RADIUS; dx++) {
      const nx = x + dx
      const ny = y + dy
      if (!world.inBounds(nx, ny)) continue
      const type = world.get(nx, ny)
      if (type === 'sand' || type === 'freshwater' || type === 'sea') return true
    }
  }
  return false
}

function pickSpecies(world: World, x: number, y: number, roll: number): Species {
  if (roll < CHERRY_CHANCE) return 'cherry'
  return nearWater(world, x, y) ? 'birch' : 'oak'
}

/**
 * Environment layer (grass, bushes, trees, flowers, fog, wind, lighting)
 * driven by our tile `World`. Owns every visual system and rebuilds when
 * tiles change. No sim state is touched.
 */
export class Environment {
  readonly ctx: EnvContext

  grass: Grass | null = null
  bushes: Bushes | null = null
  /** Oak (most trees), birch (waterside) and cherry (rare) visuals. */
  oakTrees: Trees | null = null
  birchTrees: Trees | null = null
  cherryTrees: Trees | null = null
  burningTrees: Trees | null = null
  flowers: Flowers | null = null
  terrainMesh: TerrainMesh | null = null
  water: Water | null = null
  /** Polish systems (all optional; each degrades to a no-op on failure). */
  dayCycles: DayCycles | null = null
  tracks: Tracks | null = null
  floor: Floor | null = null
  leaves: Leaves | null = null
  windLines: WindLines | null = null
  rainLines: RainLines | null = null
  snow: Snow | null = null
  lightnings: Lightnings | null = null
  private models: EnvModels | null = null
  /** Instanced berry bush GLBs from world_assets (replaces foliage bushes when present). */
  private readonly berryMeshes: THREE.InstancedMesh[] = []
  private readonly berryMaterials: THREE.Material[] = []
  private useWorldBerryMeshes = false

  /** Folio-style post: scenePass → cheapDOF (high) + bloom (+ man outline). */
  private pipeline: THREE.RenderPipeline | null = null
  private bloomPass: BloomNode | null = null
  private dofPass: CheapDof | null = null
  private pipelineFailed = false
  private bloomStrength = 0.25
  private dofStrength = 1.5

  private readonly ticker = new Ticker()
  private elapsedMs = 0
  private initialized = false
  private world: World | null = null
  private seed = 1
  private propSignature = ''
  private readonly manProjection = new THREE.Vector3()

  constructor(partial: EnvInit) {
    // Systems are filled in by `init()`, in dependency order.
    this.ctx = {
      scene: partial.scene,
      camera: partial.camera,
      renderer: partial.renderer,
      ticker: this.ticker,
      quality: partial.quality ?? 'high',
      manWorld: new THREE.Vector3(),
      manVelocity: new THREE.Vector3(),
      manScreen: new THREE.Vector2(0.5, 0.5),
      focusXZ: new THREE.Vector2(),
      viewRadius: partial.viewRadius ?? DEFAULT_VIEW_RADIUS,
    } as unknown as EnvContext
  }

  async init(
    onProgress?: (ratio: number, label: string) => void,
  ): Promise<void> {
    if (this.initialized) return
    const ctx = this.ctx
    const report = (ratio: number, label: string) => {
      onProgress?.(Math.min(1, Math.max(0, ratio)), label)
    }

    // Noise baking renders to textures: the renderer must be ready.
    report(0.05, 'Warming GPU…')
    await ctx.renderer.init()

    // Folio GLBs + foliage SDF first: trees are built from them. Anything that
    // fails to load falls back to the procedural stand-ins.
    report(0.12, 'Loading world assets…')
    let modelsP = 0
    let floorP = 0
    const syncLoad = () => {
      report(0.12 + modelsP * 0.7 + floorP * 0.08, 'Loading world assets…')
    }
    const [models, slabTexture] = await Promise.all([
      loadEnvModels(ctx.renderer, (p, label) => {
        modelsP = p
        report(0.12 + modelsP * 0.7 + floorP * 0.08, label)
      }),
      Floor.loadTexture().then((tex) => {
        floorP = 1
        syncLoad()
        return tex
      }),
    ])
    this.models = models
    report(0.92, 'Building environment…')

    ctx.seed = this.seed
    ctx.foliageTexture = models.foliageTexture ?? createFoliageSdfTexture()
    ctx.noises = new Noises(ctx)
    ctx.wind = new Wind(ctx)
    // Day cycles come first so the first lighting / fog update already samples them.
    this.dayCycles = new DayCycles(ctx)
    ctx.dayCycles = this.dayCycles
    ctx.lighting = new EnvLighting(ctx)
    ctx.fog = new EnvFog(ctx)
    ctx.terrain = new IslandTerrain(ctx)

    // Terrain reads these lazily (shader build), so they just need to exist
    // before the first render.
    this.floor = new Floor(ctx, slabTexture)
    ctx.floor = this.floor
    this.tracks = new Tracks(ctx)
    ctx.tracks = this.tracks

    this.terrainMesh = new TerrainMesh(ctx)
    this.water = new Water(ctx)
    this.grass = new Grass(ctx, this.seed)
    this.bushes = new Bushes(ctx, [], this.seed)
    const wa = models.worldAssets
    this.useWorldBerryMeshes = !!(
      wa.berryBlueFull ||
      wa.berryBlueEmpty ||
      wa.berryRedFull ||
      wa.berryRedEmpty
    )
    this.oakTrees = new Trees(ctx, {
      name: 'Oak Trees',
      colorA: Palette.oakLeafA,
      colorB: Palette.oakLeafB,
      model: models.oak,
      seed: this.seed,
    })
    this.birchTrees = new Trees(ctx, {
      name: 'Birch Trees',
      colorA: Palette.birchLeafA,
      colorB: Palette.birchLeafB,
      model: models.birch,
      seed: this.seed ^ 0xb1c4,
    })
    this.cherryTrees = new Trees(ctx, {
      name: 'Cherry Trees',
      colorA: Palette.cherryLeaf,
      colorB: Palette.cherryShade,
      model: models.cherry,
      seed: this.seed ^ 0xc4e2,
    })
    const burntModel = wa.burntTree ? burntTreeAsModel(wa.burntTree) : models.oak
    this.burningTrees = new Trees(ctx, {
      name: 'Burning Trees',
      colorA: Palette.fire,
      colorB: Palette.fireHot,
      model: burntModel,
      trunkColor: Palette.burntTrunk,
      burning: true,
      seed: this.seed ^ 0xb0b,
    })
    this.flowers = new Flowers(ctx, this.seed)
    this.flowers.setOffsets(models.flowerOffsets)

    // Weather / ambient polish
    this.leaves = new Leaves(ctx, this.seed)
    this.windLines = new WindLines(ctx, this.seed)
    this.rainLines = new RainLines(ctx, this.seed)
    this.snow = new Snow(ctx)
    this.lightnings = new Lightnings(ctx, this.seed)
    this.lightnings.onImpact = (x, z) => this.leaves?.explode(x, z, 3.5)

    this.initialized = true
    if (this.world) this.setWorld(this.world, this.seed)
    report(1, 'Environment ready')
  }

  /** Tile prop GLBs (rocks, stumps, berries) for the Renderer3D prop layer. */
  getWorldAssets(): WorldAssets | null {
    return this.models?.worldAssets ?? null
  }

  get bloom(): BloomNode | null {
    return this.bloomPass
  }

  get dof(): CheapDof | null {
    return this.dofPass
  }

  /** Bloom strength in 0..1 (folio default 0.25). */
  setBloomStrength(value: number): void {
    this.bloomStrength = Math.min(1, Math.max(0, value))
    if (this.bloomPass) this.bloomPass.strength.value = this.bloomStrength
  }

  /** DOF mix strength in 0..3 (default 1.5 = Bruno full tilt). */
  setDofStrength(value: number): void {
    this.dofStrength = Math.min(3, Math.max(0, value))
    this.dofPass?.setStrength(this.dofStrength)
  }

  /** Sharp row of the tilt-shift, in viewport v (camera target). */
  setDofCenter(viewportV: number): void {
    if (this.dofPass) this.dofPass.center.value = Math.min(1, Math.max(0, viewportV))
  }

  /** View toggle: dither-fade tree/bush foliage near the camera→man line. */
  setFoliageNearManFade(on: boolean): void {
    this.bushes?.foliage.setNearManFade(on)
    this.oakTrees?.leaves.setNearManFade(on)
    this.birchTrees?.leaves.setNearManFade(on)
    this.cherryTrees?.leaves.setNearManFade(on)
    this.burningTrees?.leaves.setNearManFade(on)
  }

  setWorld(world: World, seed: number): void {
    this.world = world
    this.seed = seed
    if (!this.initialized) return

    this.ctx.seed = seed
    this.ctx.terrain.setWorld(world)
    this.terrainMesh?.rebuild()
    this.water?.setWorld(world.size)
    this.tracks?.setWorld(world.size)
    this.grass?.setWorld(world.size, seed)
    this.leaves?.setSeed(seed)
    this.windLines?.setSeed(seed)
    this.rainLines?.setSeed(seed)
    this.lightnings?.setSeed(seed)
    this.rebuildProps(true)
    this.rebuildFlowers()
  }

  /** Force bush/tree/berry instance rebuild (e.g. after picking berries). */
  refreshProps(): void {
    if (!this.initialized || !this.world) return
    this.rebuildProps(true)
  }

  /** Smooth ground height at a continuous world xz (0 before a world is set). */
  sampleSurfaceY(worldX: number, worldZ: number): number {
    if (!this.initialized) return 0
    return this.ctx.terrain.sampleSurfaceY(worldX, worldZ)
  }

  setQuality(quality: EnvQuality): void {
    this.ctx.quality = quality
    if (!this.initialized) return
    this.ctx.lighting.setQuality(quality)
    this.grass?.setQuality(quality)
    this.oakTrees?.setQuality(quality)
    this.birchTrees?.setQuality(quality)
    this.cherryTrees?.setQuality(quality)
    // Expensive systems are gated by quality (DOF is high only).
    this.leaves?.setQuality(quality)
    this.windLines?.setQuality(quality)
    this.rainLines?.setQuality(quality)
    this.snow?.setQuality(quality)
    this.dofPass?.setQuality(quality)
    // Rebuild pipeline graph (high: DOF+bloom, low: scene+bloom).
    this.releasePipeline()
  }

  /**
   * Draw the frame through the post pipeline (DOF + bloom on high, bloom only on low).
   * Returns false when nothing was drawn and the caller must render itself.
   */
  render(scene: THREE.Scene, camera: THREE.Camera): boolean {
    if (!this.initialized || this.pipelineFailed) return false
    try {
      if (!this.pipeline) this.buildPipeline(scene, camera)
      this.pipeline!.render()
      return true
    } catch (err) {
      console.warn('[render3d] post pipeline disabled', err)
      this.pipelineFailed = true
      this.releasePipeline()
      return false
    }
  }

  /** Folio Rendering.js graph: scenePass → cheapDOF (high) + bloom. */
  private buildPipeline(scene: THREE.Scene, camera: THREE.Camera): void {
    const renderer = this.ctx.renderer as THREE.WebGPURenderer
    const quality = this.ctx.quality
    const scenePass = pass(scene, camera)
    const scenePassColor = scenePass.getTextureNode('output')

    this.bloomPass = createBloom(scenePassColor, {
      quality,
      strength: this.bloomStrength,
    })
    this.dofPass = cheapDof(renderOutput(scenePass), {
      quality,
      strength: this.dofStrength,
    })

    this.pipeline = new THREE.RenderPipeline(renderer)
    if (quality === 'high') {
      // Additive composite: DOF'd beauty + bloom (folio Rendering.js).
      this.pipeline.outputNode = this.dofPass.node.add(this.bloomPass as unknown as THREE.Node<'vec4'>)
    } else {
      // Low: bloom only (no DOF), matching folio quality level 1.
      this.pipeline.outputNode = scenePassColor.add(this.bloomPass as unknown as THREE.Node<'vec4'>)
    }
    this.pipeline.needsUpdate = true
  }

  private depthWritersLogged = false

  /** Dev: log which env materials write depth (outline needs opaque writers). */
  logDepthWriters(extras?: { name: string; depthWrite: boolean }[]): void {
    if (!import.meta.env.DEV || this.depthWritersLogged) return
    if (!this.terrainMesh || !this.grass || !this.oakTrees) return
    const rows: { name: string; depthWrite: boolean }[] = []
    const note = (name: string, mat: { depthWrite?: boolean } | null | undefined) => {
      if (!mat) return
      rows.push({ name, depthWrite: mat.depthWrite !== false })
    }
    note('terrain', this.terrainMesh.material)
    note('grass', this.grass.material)
    note('oak-trunk', this.oakTrees.trunkMaterial)
    note('oak-foliage', this.oakTrees.leaves.material.instance)
    note('birch-trunk', this.birchTrees?.trunkMaterial)
    note('birch-foliage', this.birchTrees?.leaves.material.instance)
    note('cherry-trunk', this.cherryTrees?.trunkMaterial)
    note('cherry-foliage', this.cherryTrees?.leaves.material.instance)
    note('bush-foliage', this.bushes?.foliage.material.instance)
    note('water', this.water?.surface.material)
    if (extras) rows.push(...extras)
    console.info('[render3d] depthWrite', rows)
    this.depthWritersLogged = true
  }

  private releasePipeline(): void {
    this.pipeline?.dispose()
    this.pipeline = null
    this.bloomPass = null
    this.dofPass = null
  }

  /**
   * Visual-only lightning at a world xz. Call when the sim reports a strike;
   * nothing here feeds back into the sim.
   */
  strikeLightning(x: number, z: number): void {
    if (!this.initialized) return
    this.lightnings?.strike(x, z)
  }

  /** Half extent of the grass carpet / shadow frustum / sea sheet, in world units. */
  setViewRadius(radius: number): void {
    this.ctx.viewRadius = radius
    if (this.initialized) {
      this.ctx.lighting.updateShadow()
      this.water?.fitToView()
    }
  }

  /**
   * Per-frame update. `manPos` is the feet position in world space,
   * `focus` the camera follow target (xz are used).
   */
  sync(
    manPos: THREE.Vector3,
    manVel: THREE.Vector3,
    focus: THREE.Vector3 | THREE.Vector2,
    dt: number,
    tilesDirty: boolean,
    extras?: EnvSyncExtras,
  ): void {
    if (!this.initialized) return
    const ctx = this.ctx

    if (extras) {
      if (extras.gameHours !== undefined) {
        this.dayCycles?.setGameHours(extras.gameHours, extras.forceDayCycle === true)
      }
      const storming = extras.storming === true
      const thundering = extras.thundering === true
      // Storm rains; thunder alone is dry lightning + dark sky.
      const raining = extras.raining === true || storming
      this.dayCycles?.setStorm(
        storming ? 1 : thundering ? 0.75 : raining ? 0.5 : 0,
      )
      this.rainLines?.setWeather(raining, storming, extras.snowing === true)
      this.snow?.setSnowing(extras.snowing === true)
    }

    ctx.manWorld.copy(manPos)
    ctx.manVelocity.copy(manVel)
    if ('z' in focus) ctx.focusXZ.set(focus.x, focus.z)
    else ctx.focusXZ.set(focus.x, focus.y)

    // Man on screen for foliage see-through. Match TSL `screenUV`
    // (fragCoord / size, y=0 at bottom after WebGPU flipY).
    ctx.camera.updateMatrixWorld()
    this.manProjection.copy(manPos)
    this.manProjection.y += 0.9
    this.manProjection.project(ctx.camera)
    ctx.manScreen.set(
      this.manProjection.x * 0.5 + 0.5,
      this.manProjection.y * 0.5 + 0.5,
    )

    if (tilesDirty && this.world) {
      ctx.terrain.refreshGrassChannel()
      this.rebuildProps(false)
    }

    this.elapsedMs += Math.max(0, dt) * 1000
    this.ticker.update(this.elapsedMs)
  }

  dispose(): void {
    this.releasePipeline()
    this.lightnings?.dispose()
    this.snow?.dispose()
    this.rainLines?.dispose()
    this.windLines?.dispose()
    this.leaves?.dispose()
    this.tracks?.dispose()
    this.floor?.dispose()
    this.dayCycles?.dispose()
    this.lightnings = null
    this.snow = null
    this.rainLines = null
    this.windLines = null
    this.leaves = null
    this.tracks = null
    this.floor = null
    this.dayCycles = null
    if (this.initialized) {
      this.ctx.tracks = undefined
      this.ctx.floor = undefined
      this.ctx.dayCycles = undefined
    }

    this.clearBerryMeshes()
    this.grass?.dispose()
    this.bushes?.dispose()
    this.oakTrees?.dispose()
    this.birchTrees?.dispose()
    this.cherryTrees?.dispose()
    this.burningTrees?.dispose()
    this.flowers?.dispose()
    this.terrainMesh?.dispose()
    this.water?.dispose()
    this.grass = null
    this.bushes = null
    this.oakTrees = null
    this.birchTrees = null
    this.cherryTrees = null
    this.burningTrees = null
    this.flowers = null
    this.terrainMesh = null
    this.water = null
    this.models = null

    if (this.initialized) {
      this.ctx.terrain.dispose()
      this.ctx.fog.dispose()
      this.ctx.lighting.dispose()
      this.ctx.wind.dispose()
      this.ctx.noises.dispose()
      this.ctx.foliageTexture.dispose()
    }
    this.initialized = false
    this.world = null
  }

  /** Bushes + trees from tiles. Skips the rebuild when nothing relevant changed. */
  private rebuildProps(force: boolean): void {
    const world = this.world
    const { bushes, oakTrees, birchTrees, cherryTrees, burningTrees } = this
    if (!world || !bushes || !oakTrees || !birchTrees || !cherryTrees || !burningTrees) return
    const terrain = this.ctx.terrain
    const size = world.size
    const seed = this.seed
    const bushScales = this.models?.bushScales ?? []
    const wa = this.models?.worldAssets

    const bushRefs: THREE.Object3D[] = []
    type BerryKey = 'blueFull' | 'blueEmpty' | 'redFull' | 'redEmpty'
    const berryBuckets: Record<BerryKey, THREE.Object3D[]> = {
      blueFull: [],
      blueEmpty: [],
      redFull: [],
      redEmpty: [],
    }
    const oakRefs: THREE.Object3D[] = []
    const birchRefs: THREE.Object3D[] = []
    const cherryRefs: THREE.Object3D[] = []
    const burningRefs: THREE.Object3D[] = []
    const placedTrunks: { x: number; z: number }[] = []
    let signature = 0x811c9dc5
    let berrySig = 0

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const type = world.get(x, y)
        const tree = isTreeTile(type)
        const bush = isBushTile(type)
        if (!tree && !bush) continue

        // Placement is a pure function of (seed, tile): never Math.random.
        const rng = createRng(hashTile(seed, x, y))
        const object = new THREE.Object3D()

        if (tree) {
          // Thin forests: ~1 trunk per 2 tree tiles, with min spacing.
          if (rng() > TREE_KEEP_CHANCE) {
            signature = Math.imul(signature ^ 7, 0x01000193) >>> 0
            continue
          }
          const speciesRoll = rng()
          const scale = TREE_SCALE_MIN + rng() * (TREE_SCALE_MAX - TREE_SCALE_MIN)
          const px = x + 0.5 + (rng() - 0.5) * 0.35
          const pz = y + 0.5 + (rng() - 0.5) * 0.35
          let tooClose = false
          for (const prev of placedTrunks) {
            const dx = prev.x - px
            const dz = prev.z - pz
            if (dx * dx + dz * dz < TREE_MIN_SPACING * TREE_MIN_SPACING) {
              tooClose = true
              break
            }
          }
          if (tooClose) {
            signature = Math.imul(signature ^ 11, 0x01000193) >>> 0
            continue
          }
          object.position.set(px, terrain.sampleSurfaceY(px, pz), pz)
          object.rotation.y = Math.PI * 2 * rng()
          object.scale.setScalar(scale)
          object.updateMatrixWorld()
          placedTrunks.push({ x: px, z: pz })
          if (type === 'burningTree') {
            burningRefs.push(object)
          } else {
            const species = pickSpecies(world, x, y, speciesRoll)
            if (species === 'cherry') cherryRefs.push(object)
            else if (species === 'birch') birchRefs.push(object)
            else oakRefs.push(object)
          }
          signature = Math.imul(signature ^ (type === 'burningTree' ? 2 : 1), 0x01000193) >>> 0
        } else if (this.useWorldBerryMeshes && wa) {
          // Episode 1 reverses the default prop colours for its two berry scenes.
          const full = world.hasBerries[y]![x] === true
          berrySig = Math.imul(berrySig ^ (full ? 5 : 9) ^ (x * 17 + y), 0x01000193) >>> 0
          const px = x + 0.5 + (rng() - 0.5) * 0.2
          const pz = y + 0.5 + (rng() - 0.5) * 0.2
          object.position.set(px, terrain.sampleSurfaceY(px, pz), pz)
          object.rotation.y = Math.PI * 2 * rng()
          object.scale.setScalar(0.92 + rng() * 0.2)
          object.updateMatrixWorld()
          const red = world.episodeOneVisuals ? type === 'berry' : type === 'poisonBerry'
          const key: BerryKey =
            red
              ? full
                ? 'redFull'
                : 'redEmpty'
              : full
                ? 'blueFull'
                : 'blueEmpty'
          berryBuckets[key].push(object)
          signature = Math.imul(signature ^ 3, 0x01000193) >>> 0
        } else {
          // Fallback: folio foliage bush clusters.
          const template = bushScales.length
            ? (bushScales[Math.floor(rng() * bushScales.length)] ?? 1)
            : 1
          const scale = (0.34 + rng() * 0.1) * template
          const px = x + 0.5 + (rng() - 0.5) * 0.16
          const pz = y + 0.5 + (rng() - 0.5) * 0.16
          object.position.set(px, terrain.sampleSurfaceY(px, pz) + scale * 0.75, pz)
          object.scale.setScalar(scale)
          object.updateMatrixWorld()
          bushRefs.push(object)
          signature = Math.imul(signature ^ 3, 0x01000193) >>> 0
        }
        signature = Math.imul(signature ^ (x * 131 + y), 0x01000193) >>> 0
      }
    }

    const berryCount =
      berryBuckets.blueFull.length +
      berryBuckets.blueEmpty.length +
      berryBuckets.redFull.length +
      berryBuckets.redEmpty.length
    const counts = `${oakRefs.length}:${birchRefs.length}:${cherryRefs.length}:${burningRefs.length}:${bushRefs.length}:${berryCount}:${berrySig}`
    const key = `${seed}:${size}:${signature}:${counts}`
    if (!force && key === this.propSignature) return
    this.propSignature = key

    if (this.useWorldBerryMeshes && wa) {
      bushes.rebuild([], seed)
      this.rebuildBerryMeshes(wa, berryBuckets, world.episodeOneVisuals)
    } else {
      this.clearBerryMeshes()
      bushes.rebuild(bushRefs, seed)
    }
    oakTrees.rebuild(oakRefs, seed)
    birchTrees.rebuild(birchRefs, seed ^ 0xb1c4)
    cherryTrees.rebuild(cherryRefs, seed ^ 0xc4e2)
    burningTrees.rebuild(burningRefs, seed ^ 0xb0b)
  }

  private rebuildBerryMeshes(
    wa: WorldAssets,
    buckets: Record<'blueFull' | 'blueEmpty' | 'redFull' | 'redEmpty', THREE.Object3D[]>,
    darkPoisonBerries: boolean,
  ): void {
    this.clearBerryMeshes()
    // Prefer exact variant; fall back across empty/full of the same colour.
    const pairs: { asset: FittedWorldMesh | null; refs: THREE.Object3D[] }[] = [
      {
        asset: wa.berryBlueFull ?? wa.berryBlueEmpty,
        refs: buckets.blueFull,
      },
      {
        asset: wa.berryBlueEmpty ?? wa.berryBlueFull,
        refs: buckets.blueEmpty,
      },
      {
        asset: wa.berryRedFull ?? wa.berryRedEmpty,
        refs: buckets.redFull,
      },
      {
        asset: wa.berryRedEmpty ?? wa.berryRedFull,
        refs: buckets.redEmpty,
      },
    ]
    const dummy = new THREE.Object3D()
    for (const { asset, refs } of pairs) {
      if (!asset || !refs.length) continue
      const mat = worldAssetMaterial(this.ctx, asset, { darkBerries: darkPoisonBerries && refs === buckets.blueFull })
      this.berryMaterials.push(mat)
      const mesh = new THREE.InstancedMesh(asset.geometry, mat, refs.length)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      mesh.name = 'world-berry-bush'
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i]!
        dummy.position.copy(ref.position)
        dummy.rotation.copy(ref.rotation)
        dummy.scale.copy(ref.scale)
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      }
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      this.ctx.scene.add(mesh)
      this.berryMeshes.push(mesh)
    }
    console.info(
      `[render3d] world_assets berries: blue ${buckets.blueFull.length}+${buckets.blueEmpty.length}, red ${buckets.redFull.length}+${buckets.redEmpty.length}`,
    )
  }

  private clearBerryMeshes(): void {
    for (const mesh of this.berryMeshes) {
      mesh.removeFromParent()
      mesh.dispose()
    }
    this.berryMeshes.length = 0
    for (const mat of this.berryMaterials) mat.dispose()
    this.berryMaterials.length = 0
  }

  /** Flowers only inside dense grass clumps (terrain.g ≥ 0.5). */
  private rebuildFlowers(): void {
    const world = this.world
    if (!world || !this.flowers) return
    const terrain = this.ctx.terrain
    const sites: FlowerSite[] = []
    const data = terrain.dataTexture.image as { data: Uint8Array; width: number }
    const pixels = data.data
    const size = world.size
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (world.get(x, y) !== 'grass') continue
        const g = pixels[(y * size + x) * 4 + 1]! / 255
        if (g < 0.5) continue
        sites.push({ x: x + 0.5, y: terrain.sampleSurfaceY(x + 0.5, y + 0.5), z: y + 0.5 })
      }
    }
    this.flowers.rebuild(sites, this.seed)
  }
}
