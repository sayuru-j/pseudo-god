import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  float,
  max,
  mix,
  positionWorld,
  select,
  smoothstep,
  texture,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import type { Water } from './water'

/** Shallow #5bc2b9 only in the first 0.3 m; deeper is #13375f. */
const SHALLOW_METRES = 0.3

/** Base mesh; scaled to 4× the map in `fitToView`. */
const WATER_SHEET = 1

/** `?debugWater=1` — greyscale depth to prove the shader reads the heightfield. */
function debugWaterEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('debugWater') === '1'
  } catch {
    return false
  }
}

/**
 * Sea / pond plane. Colour from depth (sea level − smoothed terrain height):
 * shallow #5bc2b9 → deep #13375f over 0…1.5 m. Unlit (MeshBasic) so lighting
 * cannot flatten the ramp into one tone. No foam rings. Fixed 2000×2000 sheet
 * centred on the island; outside the heightfield the bed is forced deep.
 */
export class WaterSurface {
  readonly geometry: THREE.PlaneGeometry
  readonly material: THREE.MeshBasicNodeMaterial
  readonly mesh: THREE.Mesh

  readonly time = uniform(0)
  readonly seaShallow = uniform(new THREE.Color(Palette.seaShallow))
  readonly seaDeep = uniform(new THREE.Color(Palette.seaDeep))

  private readonly ctx: EnvContext
  private readonly surfaceY: number
  private readonly debug = debugWaterEnabled()
  private mapSize = 1
  private readonly onTick = (): void => this.update()

  constructor(ctx: EnvContext, water: Water) {
    this.ctx = ctx
    this.surfaceY = water.surfaceElevation

    this.geometry = new THREE.PlaneGeometry(WATER_SHEET, WATER_SHEET, 1, 1)
    this.geometry.rotateX(-Math.PI * 0.5)

    const terrain = ctx.terrain
    const perlin = ctx.noises.perlin
    const wind = ctx.wind
    const fog = ctx.fog
    const mapSizeU = terrain.worldSizeUniform
    const deepBed = float(1.5)

    if (this.debug) {
      console.info('[render3d] water debug (?debugWater=1): greyscale depth 0…0.3 m')
    }

    this.material = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
      side: THREE.FrontSide,
    })
    this.material.toneMapped = false
    this.material.opacity = 1

    this.material.outputNode = Fn(() => {
      const xz = positionWorld.xz
      // Metres past the map AABB (0 inside). A hard inMap bool made the ocean
      // stop as a rectangle against the sky — that was the "map edge" slab.
      const outX = max(float(0).sub(xz.x), xz.x.sub(mapSizeU)).max(0)
      const outZ = max(float(0).sub(xz.y), xz.y.sub(mapSizeU)).max(0)
      const outside = max(outX, outZ)
      const inMap = outside.lessThan(0.001)
      const elev = terrain.elevationNode(xz)
      const elevSafe = select(inMap, elev, water.surfaceElevationUniform.sub(deepBed))
      const localDepth = water.surfaceElevationUniform.sub(elevSafe)
      If(inMap, () => {
        localDepth.lessThan(0.003).discard()
      })

      // 0 at the waterline → 1 by 0.3 m. Blend to full deep before the map
      // border so the 4× sheet has no rectangular seam.
      const edgeDist = xz.x.min(mapSizeU.sub(xz.x)).min(xz.y.min(mapSizeU.sub(xz.y)))
      const toDeep = smoothstep(float(24), float(4), edgeDist)
      const depth01 = select(
        inMap,
        mix(localDepth.div(SHALLOW_METRES).clamp(0, 1), float(1), toDeep),
        float(1),
      )

      if (this.debug) {
        return vec4(vec3(depth01), float(1))
      }

      const rgb = mix(this.seaShallow, this.seaDeep, depth01).toVar()

      const scrollSlow = wind.direction.mul(wind.localTime.mul(0.35))
      const deepRipple = texture(perlin, xz.mul(0.02).add(scrollSlow)).r
      rgb.addAssign(deepRipple.sub(0.5).mul(0.015).mul(depth01.add(0.2)))

      // Same fog factor as MeshDefaultMaterial — sea is not foggier than land.
      if (fog) rgb.assign(mix(rgb, fog.color, fog.strength))

      // Opaque so the violet slope shadow under the sheet doesn't read as a milky rim.
      return vec4(rgb.min(vec3(1)), float(1))
    })()

    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.name = 'env-water'
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    this.mesh.frustumCulled = false
    this.mesh.position.y = this.surfaceY
    this.mesh.renderOrder = 1
    ctx.scene.add(this.mesh)

    this.fitToView()
    ctx.ticker.events.on('tick', this.onTick, 10)
  }

  /** Sheet is 4× the map, centred, same deep-sea colour past the coast. */
  fitToView(): void {
    const side = Math.max(1, this.mapSize) * 4
    this.mesh.scale.set(side, 1, side)
    this.mesh.position.set(this.mapSize * 0.5, this.surfaceY, this.mapSize * 0.5)
  }

  setWorld(size: number): void {
    this.mapSize = Math.max(1, size)
    this.fitToView()
  }

  update(): void {
    this.time.value += this.ctx.ticker.deltaScaled
    this.fitToView()
  }

  dispose(): void {
    this.ctx.ticker.events.off('tick', this.onTick)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
  }
}
