import * as THREE from 'three/webgpu'
import { Fn, If, color, float, frontFacing, max, mix, normalWorld, positionWorld, vec3, vec4 } from 'three/tsl'
import { Palette } from '../palette'
import type { EnvContext } from './context'

type AnyNode = THREE.Node<any>

export interface MeshDefaultMaterialParameters {
  depthWrite?: boolean
  depthTest?: boolean
  side?: THREE.Side
  wireframe?: boolean
  transparent?: boolean
  shadowSide?: THREE.Side | null
  hasCoreShadows?: boolean
  hasDropShadows?: boolean
  hasLightBounce?: boolean
  hasFog?: boolean
  colorNode?: AnyNode
  normalNode?: AnyNode
  alphaNode?: AnyNode
  shadowNode?: AnyNode
  shadowTintNode?: THREE.Node<'vec3'>
  alphaTest?: number
}

/**
 * Port of folio MeshDefaultMaterial: flat-lit Lambert with core shadows,
 * drop shadows (from the shadow map), light bounce off the terrain and fog.
 * Water and reveal are intentionally dropped.
 */
export class MeshDefaultMaterial extends THREE.MeshLambertNodeMaterial {
  readonly hasCoreShadows: boolean
  readonly hasDropShadows: boolean
  readonly hasLightBounce: boolean
  readonly hasFog: boolean

  private readonly baseColorNode: THREE.Node<'vec3'>
  private readonly baseNormalNode: THREE.Node<'vec3'>
  private readonly baseAlphaNode: THREE.Node<'float'>
  private readonly baseShadowNode: THREE.Node<'float'>

  constructor(ctx: EnvContext, parameters: MeshDefaultMaterialParameters = {}) {
    super()

    this.depthWrite = parameters.depthWrite ?? true
    this.depthTest = parameters.depthTest ?? true
    this.side = parameters.side ?? THREE.FrontSide
    this.wireframe = parameters.wireframe ?? false
    this.transparent = parameters.transparent ?? false
    this.shadowSide = parameters.shadowSide ?? THREE.FrontSide

    this.hasCoreShadows = parameters.hasCoreShadows ?? true
    this.hasDropShadows = parameters.hasDropShadows ?? true
    this.hasLightBounce = parameters.hasLightBounce ?? true
    this.hasFog = parameters.hasFog ?? true

    // Callers pass color / vec3 / float nodes; the shader code below treats them as vec3 / float.
    // Untinted base reads as sun/foam white from the scene palette.
    this.baseColorNode = (parameters.colorNode ?? color(Palette.foam)) as THREE.Node<'vec3'>
    this.baseNormalNode = (parameters.normalNode ?? normalWorld) as THREE.Node<'vec3'>
    this.baseAlphaNode = (parameters.alphaNode ?? float(1)) as THREE.Node<'float'>
    this.baseShadowNode = (parameters.shadowNode ?? float(0)) as THREE.Node<'float'>
    this.alphaTest = parameters.alphaTest ?? 0.1

    this.normalNode = this.baseNormalNode // Get rid of warning

    const lighting = ctx.lighting
    const fog = ctx.fog

    /**
     * Shadow catcher
     * Catch the shadow as a float and remove it from the initial pipeline.
     */
    const catchedShadow = float(1).toVar()

    if (this.hasDropShadows) {
      this.receivedShadowNode = Fn(([shadow]: [THREE.Node<'vec3'>]) => {
        catchedShadow.mulAssign(shadow.r)
        return float(1)
      }) as unknown as () => THREE.Node

    }

    /**
     * Output node
     */
    this.outputNode = Fn(() => {
      const baseColor = this.baseColorNode.toVar()
      const outputColor = this.baseColorNode.toVar()

      // Normal orientation
      const reorientedNormal = this.baseNormalNode.toVar()
      if (this.side === THREE.DoubleSide || this.side === THREE.BackSide) {
        If(frontFacing.not(), () => {
          reorientedNormal.mulAssign(-1)
        })
      }

      // Light bounce
      if (this.hasLightBounce) {
        const bounceOrientation = reorientedNormal
          .dot(vec3(0, -1, 0))
          .smoothstep(lighting.lightBounceEdgeLow, lighting.lightBounceEdgeHigh)
        const bounceDistance = lighting.lightBounceDistance
          .sub(max(0, positionWorld.y))
          .div(lighting.lightBounceDistance)
          .max(0)
          .pow(2)
        const bounceColor = ctx.terrain.groundColorNode(positionWorld.xz)
        outputColor.assign(
          mix(
            outputColor,
            bounceColor,
            bounceOrientation.mul(bounceDistance).mul(lighting.lightBounceMultiplier),
          ),
        )
      }

      // Light
      outputColor.mulAssign(lighting.colorUniform.mul(lighting.intensityUniform))

      // Core shadow
      let coreShadowMix: THREE.Node<'float'> = float(0)
      if (this.hasCoreShadows) {
        coreShadowMix = reorientedNormal
          .dot(lighting.directionUniform)
          .smoothstep(lighting.coreShadowEdgeHigh, lighting.coreShadowEdgeLow)
      }

      // Cast shadow
      let dropShadowMix: THREE.Node<'float'> = float(0)
      if (this.hasDropShadows) dropShadowMix = catchedShadow.oneMinus()

      // Combined shadows (source MeshDefaultMaterial: full mix, no gain).
      if (this.hasCoreShadows || this.hasDropShadows) {
        const combinedShadowMix = max(coreShadowMix, dropShadowMix, this.baseShadowNode).clamp(0, 1)
        const shadowTint = parameters.shadowTintNode ?? lighting.shadowColor.rgb
        const shadowColor = baseColor.rgb.mul(shadowTint)
        outputColor.assign(mix(outputColor, shadowColor, combinedShadowMix))
      }

      // Fog
      if (this.hasFog) outputColor.assign(fog.strength.mix(outputColor, fog.color))

      // Alpha test discard
      this.baseAlphaNode.lessThan(this.alphaTest).discard()

      // Output
      return vec4(outputColor, this.baseAlphaNode)
    })()
  }
}
