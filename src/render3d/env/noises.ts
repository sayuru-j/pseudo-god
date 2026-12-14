import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  ceil,
  dot,
  float,
  floor,
  fract,
  int,
  length,
  mix,
  mod,
  mul,
  sin,
  smoothstep,
  uv,
  vec2,
  vec3,
  vec4,
  viewportUV,
} from 'three/tsl'

type Vec2Node = THREE.Node<'vec2'>
type FloatNode = THREE.Node<'float'>

const hash = /*#__PURE__*/ Fn(([p_immutable]: [Vec2Node]) => {
  const p = vec2(p_immutable).toVar()
  p.assign(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))))

  return fract(sin(p).mul(43758.5453123))
})

const voronoiNode = /*#__PURE__*/ Fn(([uv_immutable, repeat_immutable]: [Vec2Node, FloatNode]) => {
  const repeat = float(repeat_immutable).toVar()
  const uvVar = vec2(uv_immutable).toVar()
  const cellId = vec2(0.0).toVar()
  uvVar.mulAssign(repeat)
  const i = vec2(floor(uvVar)).toVar()
  const f = vec2(fract(uvVar)).toVar()
  const minDist = float(1.0).toVar()
  const minEdge = float(1.0).toVar()
  const bestId = vec2(0.0).toVar()

  // Folio names the loop variables `y` (outer) and `x` (inner); the typed API
  // calls them `i` and `j`.
  Loop(
    { start: int(-1), end: int(1), condition: '<=' },
    { start: int(-1), end: int(1), condition: '<=' },
    ({ i: y, j: x }) => {
      const neighbor = vec2(x, y).toVar()
      const cell = vec2(mod(i.add(neighbor), repeat)).toVar()
      const point = vec2(hash(cell)).toVar()
      const diff = vec2(neighbor.add(point.sub(f))).toVar()
      const dist = float(length(diff)).toVar()

      If(dist.lessThan(minDist), () => {
        minEdge.assign(minDist)
        minDist.assign(dist)
        bestId.assign(i.add(neighbor))
      }).ElseIf(dist.lessThan(minEdge), () => {
        minEdge.assign(dist)
      })
    },
  )

  cellId.assign(fract(bestId.div(repeat)))

  return vec3(minDist, minEdge.sub(minDist), hash(cellId).x)
})

export const modulo = /*#__PURE__*/ Fn(([divident_immutable, divisor_immutable]: [Vec2Node, Vec2Node]) => {
  const divisor = vec2(divisor_immutable).toVar()
  const divident = vec2(divident_immutable).toVar()
  const positiveDivident = vec2(mod(divident, divisor).add(divisor)).toVar()

  return mod(positiveDivident, divisor)
})

export const random = /*#__PURE__*/ Fn(([value_immutable]: [Vec2Node]) => {
  const value = vec2(value_immutable).toVar()
  value.assign(vec2(dot(value, vec2(127.1, 311.7)), dot(value, vec2(269.5, 183.3))))

  return float(-1.0).add(mul(2.0, fract(sin(value).mul(43758.5453123))))
})

export const perlinNode = /*#__PURE__*/ Fn(
  ([uv_immutable, cell_amount_immutable, period_immutable]: [Vec2Node, FloatNode, Vec2Node]) => {
    const period = vec2(period_immutable).toVar()
    const cell_amount = float(cell_amount_immutable).toVar()
    const uvVar = vec2(uv_immutable).toVar()
    uvVar.assign(uvVar.mul(float(cell_amount)))
    const cellsMinimum = vec2(floor(uvVar)).toVar()
    const cellsMaximum = vec2(ceil(uvVar)).toVar()
    const uv_fract = vec2(fract(uvVar)).toVar()
    cellsMinimum.assign(modulo(cellsMinimum, period))
    cellsMaximum.assign(modulo(cellsMaximum, period))
    const blur = vec2(smoothstep(0.0, 1.0, uv_fract)).toVar()
    const lowerLeftDirection = vec2(random(vec2(cellsMinimum.x, cellsMinimum.y))).toVar()
    const lowerRightDirection = vec2(random(vec2(cellsMaximum.x, cellsMinimum.y))).toVar()
    const upperLeftDirection = vec2(random(vec2(cellsMinimum.x, cellsMaximum.y))).toVar()
    const upperRightDirection = vec2(random(vec2(cellsMaximum.x, cellsMaximum.y))).toVar()
    const fraction = vec2(fract(uvVar)).toVar()

    return mix(
      mix(
        dot(lowerLeftDirection, fraction.sub(vec2(int(0), int(0)))),
        dot(lowerRightDirection, fraction.sub(vec2(int(1), int(0)))),
        blur.x,
      ),
      mix(
        dot(upperLeftDirection, fraction.sub(vec2(int(0), int(1)))),
        dot(upperRightDirection, fraction.sub(vec2(int(1), int(1)))),
        blur.x,
      ),
      blur.y,
    )
      .mul(0.8)
      .add(0.5)
  },
)

export interface NoisesContext {
  renderer: THREE.Renderer
}

/**
 * Baked noise textures (voronoi / perlin / hash), rendered once on the GPU.
 * The renderer must already be initialised (`await renderer.init()`).
 */
export class Noises {
  readonly resolution = 128
  readonly voronoi: THREE.Texture
  readonly perlin: THREE.Texture
  readonly hash: THREE.Texture

  private readonly renderer: THREE.Renderer
  private readonly targets: THREE.RenderTarget[] = []
  private readonly materials: THREE.MeshBasicNodeMaterial[] = []

  constructor(ctx: NoisesContext) {
    this.renderer = ctx.renderer
    this.voronoi = this.bake(
      { type: THREE.HalfFloatType },
      (material) => {
        material.outputNode = vec4(voronoiNode(uv(), 8), 0)
      },
      { repeat: true, nearest: false },
    )
    this.perlin = this.bake(
      { format: THREE.RedFormat, type: THREE.HalfFloatType },
      (material) => {
        material.outputNode = vec4(
          perlinNode(uv(), 6.0, vec2(6.0)).remap(0.1, 0.9, 0.0, 1.0),
          hash(uv().mul(128).floor().div(128)).x,
          0,
          0,
        )
      },
      { repeat: true, nearest: false },
    )
    this.hash = this.bake(
      { format: THREE.RedFormat, type: THREE.HalfFloatType },
      (material) => {
        material.outputNode = vec4(hash(viewportUV).x, 0, 0, 0)
      },
      { repeat: true, nearest: true },
    )
  }

  private bake(
    options: { format?: THREE.PixelFormat; type: THREE.TextureDataType },
    setup: (material: THREE.MeshBasicNodeMaterial) => void,
    wrap: { repeat: boolean; nearest: boolean },
  ): THREE.Texture {
    const target = new THREE.RenderTarget(this.resolution, this.resolution, {
      depthBuffer: false,
      ...options,
    })
    const texture = target.texture
    if (wrap.repeat) {
      texture.wrapS = THREE.RepeatWrapping
      texture.wrapT = THREE.RepeatWrapping
    }
    if (wrap.nearest) {
      texture.minFilter = THREE.NearestFilter
      texture.magFilter = THREE.NearestFilter
      texture.generateMipmaps = false
    }

    const material = new THREE.MeshBasicNodeMaterial()
    setup(material)
    const quadMesh = new THREE.QuadMesh(material)

    const state = THREE.RendererUtils.resetRendererState(
      this.renderer,
      {} as THREE.RendererUtils.RendererState,
    )
    this.renderer.setRenderTarget(target)
    quadMesh.render(this.renderer)
    this.renderer.setRenderTarget(null)
    THREE.RendererUtils.restoreRendererState(this.renderer, state)

    // The GPU work is queued; keep the material alive until `dispose()`.
    this.materials.push(material)
    this.targets.push(target)
    return texture
  }

  dispose(): void {
    for (const target of this.targets) target.dispose()
    for (const material of this.materials) material.dispose()
    this.targets.length = 0
    this.materials.length = 0
  }
}
