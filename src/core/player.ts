/**
 * Player ship flight physics, steering, velocity controller, and collision bump.
 * Sources: src/control.c, src/players.c (player_bump), docs/how-netwars-works/ch04-motion.html.
 */

import {
  cloneOrientation,
  cloneVec3,
  KEY_TURN_MAX,
  KEY_TURN_STEP,
  MSG_COLLISION,
  SCREEN_ORIGIN_X,
  SCREEN_ORIGIN_Y,
  THROTTLE_MAX,
  THROTTLE_MIN,
  THROTTLE_STEP,
  VEL_PRESETS
} from './constants'
import {
  lvec3Add,
  lvec3MiddleWord,
  lvec3ToVec3,
  orientationToQ14,
  q14ToOrientation,
  rotateFramePitchRollYaw,
  toInt16,
  vec3DotQ14,
  vec3ToLvec3,
  vec3ToLvec3Shl
} from './math'
import type { Rng } from './rng'
import type { ShipKeyName, ShipState, Vec3 } from './types'

export interface MouseSteeringInput {
  enabled: boolean
  mouseX: number
  mouseY: number
}

function thrustSteps(v: number, extraThrust: number): { n: number; extraThrust: number } {
  let n = 1
  if (v > 2 || v < -2) n++
  if (v > 4 || v < -4) n++
  if (v > 8 || v < -8) n++
  if (v > 0x10 || v < -0x10) n++
  let et = extraThrust
  if (et > 0 && (v > 0x20 || v < -0x20)) {
    n++
    et--
  }
  return { n, extraThrust: et }
}

/**
 * Compute mouse pitch/yaw rates from pointer position inside the 640x350 flight box
 * (src/control.c lines 78-114).
 */
export function computeMouseTurnRates(
  mouseX: number,
  mouseY: number
): { pitchRate: number; yawRate: number } {
  let pitchRate = (mouseY - SCREEN_ORIGIN_Y + 4) >> 2
  let yawRate = (mouseX - SCREEN_ORIGIN_X + 4) >> 3
  if (pitchRate < 0) pitchRate++
  if (yawRate < 0) yawRate++

  if (yawRate === 0) {
    if (mouseX > SCREEN_ORIGIN_X) yawRate = 1
    if (SCREEN_ORIGIN_X - 8 > mouseX) yawRate = -1
  }
  if (pitchRate === 0) {
    if (mouseY > SCREEN_ORIGIN_Y) pitchRate = 1
    if (SCREEN_ORIGIN_Y - 8 > mouseY) pitchRate = -1
  }
  return { pitchRate, yawRate }
}

/**
 * API #2: ship_step(s, keys) -> new ShipState (does not mutate input).
 * Note (API.md L25): `s.tumble` has ALREADY been decremented for this frame by the main loop.
 */
export function shipStep(
  s: ShipState,
  keys: ReadonlySet<ShipKeyName>,
  mouse?: MouseSteeringInput
): ShipState {
  let pitchRate = s.pitchRate
  let yawRate = s.yawRate
  let rollRate = s.rollRate
  let throttle = s.throttle
  let extraThrust = s.extraThrust
  const tumble = s.tumble
  const tumbleRates: [number, number, number] = [
    s.tumbleRates[0],
    s.tumbleRates[1],
    s.tumbleRates[2]
  ]

  // --- steering rates ---
  if (mouse?.enabled) {
    rollRate = 0
    const mRates = computeMouseTurnRates(mouse.mouseX, mouse.mouseY)
    pitchRate = mRates.pitchRate
    yawRate = mRates.yawRate
  } else {
    rollRate = 0
    if (pitchRate === -1 || pitchRate === 1) pitchRate = 0
    if (yawRate === -1 || yawRate === 1) yawRate = 0

    if (keys.has('down')) {
      if (pitchRate < 0) pitchRate = 0
      if (pitchRate < KEY_TURN_MAX) pitchRate += KEY_TURN_STEP
    } else if (keys.has('up')) {
      if (pitchRate > 0) pitchRate = 0
      if (pitchRate > -KEY_TURN_MAX) pitchRate -= KEY_TURN_STEP
    } else {
      if (pitchRate > 0) pitchRate -= KEY_TURN_STEP
      if (pitchRate < 0) pitchRate += KEY_TURN_STEP
    }

    if (keys.has('right')) {
      if (yawRate < 0) yawRate = 0
      if (yawRate < KEY_TURN_MAX) yawRate += KEY_TURN_STEP
    } else if (keys.has('left')) {
      if (yawRate > 0) yawRate = 0
      if (yawRate > -KEY_TURN_MAX) yawRate -= KEY_TURN_STEP
    } else {
      if (yawRate > 0) yawRate -= KEY_TURN_STEP
      if (yawRate < 0) yawRate += KEY_TURN_STEP
    }
  }

  // --- collision tumble ---
  if (tumble > 0) {
    for (let i = 0; i < 3; i++) {
      if (tumbleRates[i]! > 0) tumbleRates[i]! -= 1
      if (tumbleRates[i]! < 0) tumbleRates[i]! += 1
    }
    if (mouse?.enabled) {
      pitchRate += tumbleRates[0]
      rollRate += tumbleRates[1]
      yawRate += tumbleRates[2]
    } else {
      pitchRate = tumbleRates[0]
      rollRate = tumbleRates[1]
      yawRate = tumbleRates[2]
    }
  }

  // --- rotate axes ---
  const oriQ14 = rotateFramePitchRollYaw(orientationToQ14(s.ori), pitchRate, rollRate, yawRate)
  const ori = q14ToOrientation(oriQ14)

  // Dead ship (shields === 0) can still rotate, but skips throttle/velocity/position updates
  if (s.shields === 0) {
    return {
      pos: cloneVec3(s.pos),
      vel: cloneVec3(s.vel),
      ori: cloneOrientation(ori),
      pitchRate,
      yawRate,
      rollRate,
      throttle,
      extraThrust,
      tumble,
      tumbleRates,
      shields: s.shields
    }
  }

  // --- throttle ---
  if (keys.has('shift') && throttle < THROTTLE_MAX) {
    throttle += THROTTLE_STEP
  }
  if (keys.has('ctrl') && throttle > THROTTLE_MIN) {
    throttle -= THROTTLE_STEP
  }

  // --- velocity control ---
  let velRaw = vec3ToLvec3(s.vel)
  const velMid: [number, number, number] = [
    lvec3MiddleWord(velRaw[0]),
    lvec3MiddleWord(velRaw[1]),
    lvec3MiddleWord(velRaw[2])
  ]
  const velBody0 = vec3DotQ14(velMid, oriQ14.right)
  const velBody1 = vec3DotQ14(velMid, oriQ14.up)
  const velBody2 = vec3DotQ14(velMid, oriQ14.fwd)

  if (tumble === 0) {
    if (velBody0 !== 0) {
      const res = thrustSteps(velBody0, extraThrust)
      extraThrust = res.extraThrust
      const delta = vec3ToLvec3Shl(oriQ14.right, velBody0 < 0 ? res.n : -res.n)
      velRaw = lvec3Add(velRaw, delta)
    }
    if (velBody1 !== 0) {
      const res = thrustSteps(velBody1, extraThrust)
      extraThrust = res.extraThrust
      const delta = vec3ToLvec3Shl(oriQ14.up, velBody1 < 0 ? res.n : -res.n)
      velRaw = lvec3Add(velRaw, delta)
    }
    let d = toInt16(throttle)
    if (extraThrust !== 0) d = toInt16(d << 1)
    if (velBody2 !== d) {
      d = toInt16(d - velBody2)
      const res = thrustSteps(d, extraThrust)
      extraThrust = res.extraThrust
      const delta = vec3ToLvec3Shl(oriQ14.fwd, d > 0 ? res.n : -res.n)
      velRaw = lvec3Add(velRaw, delta)
    }
  }

  // --- move ---
  const posRaw = lvec3Add(velRaw, vec3ToLvec3(s.pos))

  return {
    pos: lvec3ToVec3(posRaw),
    vel: lvec3ToVec3(velRaw),
    ori,
    pitchRate,
    yawRate,
    rollRate,
    throttle,
    extraThrust,
    tumble,
    tumbleRates,
    shields: s.shields
  }
}

export interface BumpResult {
  bumpImmunity: number
  tumble: number
  tumbleRates: [number, number, number]
  playerVel: Vec3
  flash: 'collision'
  message: string
  messageTimer: number
}

/** player_bump (src/players.c lines 67-90). */
export function playerBump(rng: Rng, playerSlot = 0): BumpResult {
  const r0 = Math.trunc((rng.nextInt15() * 2) / 0x8000) * 0x60 - 0x30
  const r1 = Math.trunc((rng.nextInt15() * 2) / 0x8000) * 0x60 - 0x30
  const preset = VEL_PRESETS[playerSlot] ?? VEL_PRESETS[0]!
  return {
    bumpImmunity: 8,
    tumble: 0x30,
    tumbleRates: [r0, r1, 0],
    playerVel: cloneVec3(preset),
    flash: 'collision',
    message: MSG_COLLISION,
    messageTimer: 0x30
  }
}
