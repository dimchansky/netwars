/**
 * Pure snapshot interpolation between previous and current fixed-step simulation states.
 * Produces smooth 60–240 FPS positions & orientations over the 18.2065 Hz (or 70 Hz) core.
 */

import * as THREE from 'three'
import type {
  AlienShot,
  AlienState,
  MissileState,
  Orientation,
  PlayerShot,
  PodState,
  SatelliteState,
  SinglePlayerWorldState,
  Vec3
} from '../core/types'
import { nwOriToThreeQuaternion } from './coords'

export function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * alpha,
    a[1] + (b[1] - a[1]) * alpha,
    a[2] + (b[2] - a[2]) * alpha
  ]
}

export function slerpOrientationToQuaternion(
  prev: Orientation,
  curr: Orientation,
  alpha: number,
  out = new THREE.Quaternion()
): THREE.Quaternion {
  const qa = nwOriToThreeQuaternion(prev)
  const qb = nwOriToThreeQuaternion(curr)
  return out.copy(qa).slerp(qb, alpha)
}

export interface InterpolatedEntity {
  pos: Vec3
  quat: THREE.Quaternion
}

export function interpolateTransform(
  prevPos: Vec3 | null,
  prevOri: Orientation | null,
  currPos: Vec3,
  currOri: Orientation,
  alpha: number
): InterpolatedEntity {
  if (!prevPos || !prevOri) {
    return {
      pos: [currPos[0], currPos[1], currPos[2]],
      quat: nwOriToThreeQuaternion(currOri)
    }
  }
  return {
    pos: lerpVec3(prevPos, currPos, alpha),
    quat: slerpOrientationToQuaternion(prevOri, currOri, alpha)
  }
}

export function canInterpolateAlien(prev: AlienState | null, curr: AlienState): boolean {
  return prev !== null && prev.kind === curr.kind
}

export function canInterpolatePod(prev: PodState | null, curr: PodState): boolean {
  return prev !== null && !(prev.state === 'exploding' && curr.state !== 'exploding')
}

export function canInterpolateMissile(prev: MissileState | null, curr: MissileState): boolean {
  return prev !== null && prev.owner === curr.owner
}

export function canInterpolateSatellite(
  prev: SatelliteState | null,
  curr: SatelliteState
): boolean {
  return prev !== null && prev.kind === curr.kind
}

/**
 * Guard against shot slot reuse: only interpolate when both shots are flying
 * (non-exploding) and the current shot's remaining life strictly decreased.
 */
export function canInterpolatePlayerShot(prev: PlayerShot | null, curr: PlayerShot): boolean {
  if (!prev) return false
  if (prev.explosion !== undefined || curr.explosion !== undefined) return false
  if (prev.life === undefined || curr.life === undefined) return false
  return curr.life < prev.life
}

export function canInterpolateAlienShot(prev: AlienShot | null, curr: AlienShot): boolean {
  return prev !== null && curr.life < prev.life
}

export function interpolatePlayerCamera(
  prev: SinglePlayerWorldState | null,
  curr: SinglePlayerWorldState,
  alpha: number
): InterpolatedEntity {
  return interpolateTransform(
    prev ? prev.player.pos : null,
    prev ? prev.player.ori : null,
    curr.player.pos,
    curr.player.ori,
    alpha
  )
}
