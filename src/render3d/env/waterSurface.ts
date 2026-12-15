import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  color,
  float,
  interleavedGradientNoise,
  max,
  mix,
  positionWorld,
  screenCoordinate,
  smoothstep,
  texture,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'
import type { Water } from './water'

/** Fade across the five-tile shelf encoded by IslandTerrain. */
const SHELF_ATTENUATION = 3.5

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
 * Sea and pond plane. The shallow colour attenuates continuously with depth
 * and blends into the open ocean at the edge of the heightfield.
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
    if (this.debug) {
      console.info('[render3d] water debug (?debugWater=1): greyscale depth attenuation')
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
      const localDepth = water.surfaceElevationUniform.sub(terrain.elevationNode(xz))
      If(inMap, () => {
        localDepth.lessThan(0.003).discard()
      })

      const edgeDist = xz.x.min(mapSizeU.sub(xz.x)).min(xz.y.min(mapSizeU.sub(xz.y)))
      // Use the depth from the mesh for coverage, and the coastal shelf for
      // colour. Small heightfield corrections no longer draw bright rings.
      const shallow = terrain.terrainNode(xz).a.mul(-SHELF_ATTENUATION).exp()
        .mul(smoothstep(0, 6, edgeDist))
      const depth01 = shallow.oneMinus()

      if (this.debug) {
        return vec4(vec3(depth01), float(1))
      }

      const rgb = mix(this.seaShallow, this.seaDeep, depth01).toVar()

      const scroll = wind.direction.mul(wind.localTime.mul(0.025))
      const ripple = texture(perlin, xz.mul(0.14).add(scroll)).r
      rgb.addAssign(ripple.sub(0.5).mul(0.006))
      const foamDepth = localDepth.add(ripple.sub(0.5).mul(0.022))
      const foam = smoothstep(0.004, 0.018, foamDepth)
        .mul(smoothstep(0.021, 0.062, foamDepth).oneMinus())
        .mul(ripple.mul(0.58))
        .mul(smoothstep(0, 0.5, edgeDist))
      rgb.assign(mix(rgb, color(Palette.seaFoam), foam))

      // Same fog factor as MeshDefaultMaterial — sea is not foggier than land.
      if (fog) rgb.assign(mix(rgb, fog.color, fog.strength))

      // Break up colour quantisation without putting another contour in world space.
      const dither = interleavedGradientNoise(screenCoordinate.xy).sub(0.5).mul(0.002)
      return vec4(rgb.add(dither).clamp(0, 1), float(1))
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
