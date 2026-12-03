/**
 * Pure NetWars -> Three.js coordinate, orientation, and face-winding transforms (ADR-003).
 *
 * Mapping:
 *   nwToThreePos([x, y, z]) = [x * WORLD_SCALE, -y * WORLD_SCALE, -z * WORLD_SCALE]
 * This is a proper 180° rotation around X (det = +1, zero mirroring).
 *
 * Basis mapping:
 *   Three.js +X (right) = R_x(ori.right)
 *   Three.js +Y (up)    = R_x(-ori.up)   (NetWars +up / axis c points downward on screen)
 *   Three.js +Z (back)  = R_x(-ori.fwd)  (Three.js camera looks along -Z)
 *
 * Winding:
 *   NetWars faces are clockwise (CW) outward. Under proper rotation R_x(180°),
 *   CW remains CW, so fan triangles are reversed [i0, i2, i1] for Three.js FrontSide (CCW).
 */

import * as THREE from 'three'
import type { Orientation, Vec3 } from '../core/types'

/** 1 Three.js world unit = 64 NetWars world units (keeps 24-bit depth crisp to 256,000 units). */
export const WORLD_SCALE = 1 / 64

export function nwPosToThree(pos: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(pos[0] * WORLD_SCALE, -pos[1] * WORLD_SCALE, -pos[2] * WORLD_SCALE)
}

export function nwVecToThree(v: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(v[0], -v[1], -v[2])
}

/**
 * Convert a NetWars right-handed orientation { fwd, right, up } (fwd x right = up)
 * into a Three.js rotation Matrix4 with determinant +1.
 */
export function nwOriToThreeMatrix4(ori: Orientation, out = new THREE.Matrix4()): THREE.Matrix4 {
  const xAxis = new THREE.Vector3(ori.right[0], -ori.right[1], -ori.right[2]).normalize()
  const yAxis = new THREE.Vector3(-ori.up[0], ori.up[1], ori.up[2]).normalize()
  const zAxis = new THREE.Vector3(-ori.fwd[0], ori.fwd[1], ori.fwd[2]).normalize()
  return out.makeBasis(xAxis, yAxis, zAxis)
}

export function nwOriToThreeQuaternion(
  ori: Orientation,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  return out.setFromRotationMatrix(nwOriToThreeMatrix4(ori))
}

/**
 * Convert a NetWars model vertex (in NetWars model-local [right, up, fwd] units)
 * to Three.js mesh-local coordinates, applying startup scale (2^scale) and optional offset.
 */
export function nwModelVertexToThree(
  v: readonly [number, number, number],
  scale: number,
  offset?: readonly [number, number, number]
): [number, number, number] {
  const vx = v[0] + (offset ? offset[0] : 0)
  const vy = v[1] + (offset ? offset[1] : 0)
  const vz = v[2] + (offset ? offset[2] : 0)
  const factor = (1 << scale) * WORLD_SCALE
  return [vx * factor + 0, -vy * factor + 0, -vz * factor + 0]
}

/**
 * Fan-triangulate a NetWars CW polygon (3..5 vertices) into CCW triangles for THREE.FrontSide.
 */
export function triangulateCwFaceToCcw(indices: readonly number[]): [number, number, number][] {
  const tris: [number, number, number][] = []
  for (let i = 1; i + 1 < indices.length; i++) {
    tris.push([indices[0]!, indices[i + 1]!, indices[i]!])
  }
  return tris
}
