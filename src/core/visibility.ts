/**
 * Core camera-relative visibility & distance exponent computation.
 * Matches render_object() preamble (src/render.c lines 157-180) without
 * any drawing or Three.js dependencies.
 */

import {
  lvec3Sub,
  normalizeLvec3,
  orientationToQ14,
  vec3DotQ14,
  vec3ToLvec3
} from './math'
import type { BodyVisibility, Orientation, Vec3 } from './types'

export function computeBodyVisibility(
  camPos: Vec3,
  camOri: Orientation,
  bodyPos: Vec3,
  modelScale: number,
  bumpImmunity = 0
): BodyVisibility {
  const rel = lvec3Sub(vec3ToLvec3(bodyPos), vec3ToLvec3(camPos))
  const { exp, dir } = normalizeLvec3(rel, modelScale, 8)
  const camQ14 = orientationToQ14(camOri)

  const camX = vec3DotQ14(camQ14.right, dir)
  const camY = vec3DotQ14(camQ14.up, dir)
  const camZ = vec3DotQ14(camQ14.fwd, dir)

  return {
    displayExponent: exp,
    dirQ14: dir,
    camX,
    camY,
    camZ,
    touching: exp >= 7 && bumpImmunity === 0
  }
}
