/**
 * Shared AI/missile/pod steering & body movement (src/steer.c, src/render.c object_move).
 */

import {
  lvec3Add,
  lvec3Sub,
  lvec3ToVec3,
  normalizeLvec3,
  orientationToQ14,
  q14ToOrientation,
  rotateFramePitchRollYaw,
  toInt16,
  vec3DotQ14,
  vec3ToLvec3,
  vec3ToLvec3Mul
} from './math'
import type { BodyMotion, Orientation, Vec3 } from './types'
import { computeBodyVisibility } from './visibility'

export interface SteerBody extends BodyMotion {
  maxSpeed: number
  accel: number
  maxTurn: number
}

function rawSpeed(worldUnitsPerFrame: number): number {
  return toInt16(Math.round(worldUnitsPerFrame * 4))
}

function fromRawSpeed(raw: number): number {
  return toInt16(raw) / 4
}

function aimToward(
  body: SteerBody,
  goalPos: Vec3
): { e: number; r: number; u: number; f: number } {
  const rel = lvec3Sub(vec3ToLvec3(goalPos), vec3ToLvec3(body.pos))
  const { exp, dir } = normalizeLvec3(rel, 0, 8)
  const ori = orientationToQ14(body.ori)
  const r = vec3DotQ14(ori.right, dir)
  const u = vec3DotQ14(ori.up, dir)
  const f = vec3DotQ14(ori.fwd, dir)
  body.pitchRate = 0
  body.rollRate = 0
  body.yawRate = 0
  return { e: exp, r, u, f }
}

function turnToward(body: SteerBody, r: number, u: number): void {
  let pr = toInt16(u) >> 7
  if (pr === 0) pr = 1
  if (pr > body.maxTurn) pr = body.maxTurn
  if (pr < -body.maxTurn) pr = -body.maxTurn
  body.pitchRate = pr

  let yr = toInt16(r) >> 7
  if (yr === 0) yr = 1
  if (yr > body.maxTurn) yr = body.maxTurn
  if (yr < -body.maxTurn) yr = -body.maxTurn
  body.yawRate = yr
}

/** steer_chase (src/steer.c): chase target position; returns true if aimed within +-0x80 cone. */
export function steerChase(body: SteerBody, goalPos: Vec3): boolean {
  const { r, u, f } = aimToward(body, goalPos)
  let spd = rawSpeed(body.speed)
  const maxSpd = rawSpeed(body.maxSpeed)
  const acc = rawSpeed(body.accel)

  if (f < 0) {
    if (spd > 200) spd = toInt16(spd - acc)
    body.speed = fromRawSpeed(spd)
    body.pitchRate = u < 0 ? -body.maxTurn : body.maxTurn
    return false
  }
  if (r < 0x80 && r > -0x80 && u < 0x80 && u > -0x80) {
    if (spd < maxSpd) spd = toInt16(spd + acc)
    body.speed = fromRawSpeed(spd)
    return true
  }
  turnToward(body, r, u)
  return false
}

/** steer_flee (src/steer.c): flee away from target position. */
export function steerFlee(body: SteerBody, threatPos: Vec3): void {
  const { r, u, f } = aimToward(body, threatPos)
  let spd = rawSpeed(body.speed)
  const maxSpd = rawSpeed(body.maxSpeed)
  const acc = rawSpeed(body.accel)

  if (f > 0) {
    if (spd > 200) spd = toInt16(spd - acc)
    body.speed = fromRawSpeed(spd)
    body.pitchRate = u > 0 ? -body.maxTurn : body.maxTurn
    return
  }
  if (spd < maxSpd) spd = toInt16(spd + acc)
  body.speed = fromRawSpeed(spd)
  if (r < 0x80 && r > -0x80 && u < 0x80 && u > -0x80) {
    return
  }
  turnToward(body, r, u)
  body.yawRate = -body.yawRate
  body.pitchRate = -body.pitchRate
}

/** steer_to_object (src/steer.c): steer toward goal object; returns distance exponent. */
export function steerToObject(body: SteerBody, goalPos: Vec3): number {
  const { e, r, u, f } = aimToward(body, goalPos)
  let spd = rawSpeed(body.speed)
  const maxSpd = rawSpeed(body.maxSpeed)
  const acc = rawSpeed(body.accel)

  if (f < 0) {
    if (spd > 0) spd = toInt16(spd - acc)
    body.speed = fromRawSpeed(spd)
    body.pitchRate = u < 0 ? -body.maxTurn : body.maxTurn
    return e
  }
  if (r < 0x100 && r > -0x100 && u < 0x100 && u > -0x100) {
    if (spd < maxSpd) spd = toInt16(spd + acc)
    body.speed = fromRawSpeed(spd)
    return e
  }
  turnToward(body, r, u)
  return e
}

/** steer_tow (src/steer.c): turn tail toward pod without changing speed; returns true if dead astern. */
export function steerTow(body: SteerBody, podPos: Vec3): boolean {
  const { r, u, f } = aimToward(body, podPos)
  if (f > 0) {
    body.pitchRate = u < 0 ? body.maxTurn : -body.maxTurn
    return false
  }
  if (r < 0x100 && r > -0x100 && u < 0x100 && u > -0x100) {
    return true
  }
  turnToward(body, r, u)
  body.pitchRate = -body.pitchRate
  body.yawRate = -body.yawRate
  return false
}

/** steer_to_point (src/steer.c): steer toward a world point without changing speed; returns exponent. */
export function steerToPoint(body: SteerBody, point: Vec3): number {
  const { e, r, u, f } = aimToward(body, point)
  if (f < 0) {
    body.pitchRate = u < 0 ? -body.maxTurn : body.maxTurn
    return e
  }
  if (r < 0x100 && r > -0x100 && u < 0x100 && u > -0x100) {
    return e
  }
  turnToward(body, r, u)
  return e
}

/**
 * object_move (src/render.c lines 359-383): apply pitch/roll/yaw, advance pos by fwd * speed,
 * and update camera-relative visibility/displayExponent.
 */
export function moveBody(
  body: BodyMotion,
  camPos: Vec3,
  camOri: Orientation,
  modelScale: number,
  bumpImmunity = 0
): { touching: boolean; camX: number; camY: number; camZ: number } {
  const rotated = rotateFramePitchRollYaw(
    orientationToQ14(body.ori),
    body.pitchRate,
    body.rollRate,
    body.yawRate
  )
  body.ori = q14ToOrientation(rotated)

  const spdRaw = rawSpeed(body.speed)
  if (spdRaw !== 0) {
    const delta = vec3ToLvec3Mul(rotated.fwd, spdRaw)
    const nextPos = lvec3Add(delta, vec3ToLvec3(body.pos))
    body.pos = lvec3ToVec3(nextPos)
  }

  const vis = computeBodyVisibility(camPos, camOri, body.pos, modelScale, bumpImmunity)
  body.displayExponent = vis.displayExponent
  return {
    touching: vis.touching,
    camX: vis.camX,
    camY: vis.camY,
    camZ: vis.camZ
  }
}

/** Move a body by its current orientation & speed without rotating or updating displayExponent. */
export function driftBodyForward(pos: Vec3, ori: Orientation, speed: number): Vec3 {
  const spdRaw = rawSpeed(speed)
  const fwdQ14 = orientationToQ14(ori).fwd
  const delta = vec3ToLvec3Mul(fwdQ14, spdRaw)
  return lvec3ToVec3(lvec3Add(vec3ToLvec3(pos), delta))
}
