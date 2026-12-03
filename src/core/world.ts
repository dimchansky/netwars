/**
 * World entities: pods, satellites (pick-ups & spawning), and level setup.
 * Sources: src/pods.c, src/satellite.c, src/main.c (level setup), src/tables.c.
 */

import { ALIEN_BASE_SPECS } from './aliens'
import {
  cloneOrientation,
  cloneVec3,
  MSG_EXTRA_FIREPOWER,
  MSG_EXTRA_SHIELDS,
  MSG_EXTRA_THRUST,
  MSG_MISSILES
} from './constants'
import { orientationToQ14, q14ToOrientation, toInt16, vec3CrossQ14, vec3RotateQ14 } from './math'
import type { Rng } from './rng'
import { moveBody, steerToObject, steerToPoint } from './steer'
import type {
  AlienKind,
  AlienTypeStats,
  Orientation,
  PodState,
  PodStateName,
  SatelliteState,
  Vec3
} from './types'
import { computeBodyVisibility } from './visibility'

// Octahedron pod home positions (1000 world units along +-x, +-y, +-z)
export const POD_HOME_POSITIONS: readonly Vec3[] = [
  [-1000, 0, 0],
  [0, 0, -1000],
  [1000, 0, 0],
  [0, 0, 1000],
  [0, -1000, 0],
  [0, 1000, 0]
]

export interface PodCaptorInput {
  pos: Vec3
  speed: number
  exploding: boolean
}

/**
 * API #13: pod_step(p, captor, player_pos, player_ori) -> pod after (src/pods.c).
 */
export function stepPod(
  pIn: PodState,
  captor: PodCaptorInput | null,
  playerPos: Vec3,
  playerOri: Orientation
): PodState & { exists: boolean } {
  const p: PodState & { exists: boolean } = {
    pos: cloneVec3(pIn.pos),
    ori: cloneOrientation(pIn.ori),
    speed: pIn.speed,
    pitchRate: pIn.pitchRate,
    yawRate: pIn.yawRate,
    rollRate: pIn.rollRate,
    displayExponent: pIn.displayExponent,
    state: pIn.state,
    home: cloneVec3(pIn.home),
    maxTurn: pIn.maxTurn,
    claimedBy: pIn.claimedBy,
    exists: true
  }

  switch (p.state) {
    case 'exploding':
      p.displayExponent += 1
      if (p.displayExponent >= 0x40) {
        p.exists = false
      }
      return p
    case 'idle':
      p.rollRate = 0x20
      p.pitchRate = 0x20
      p.yawRate = 0
      p.speed = 0
      break
    case 'claimed':
      if (captor?.exploding) {
        p.state = 'idle'
      }
      break
    case 'towed':
      if (captor) {
        if (captor.exploding) {
          p.state = 'returning'
        }
        const steerHelper = {
          pos: p.pos,
          ori: p.ori,
          speed: p.speed,
          pitchRate: p.pitchRate,
          yawRate: p.yawRate,
          rollRate: p.rollRate,
          displayExponent: p.displayExponent,
          maxSpeed: 0,
          accel: 0,
          maxTurn: p.maxTurn
        }
        steerToObject(steerHelper, captor.pos)
        p.pitchRate = steerHelper.pitchRate
        p.yawRate = steerHelper.yawRate
        p.rollRate = steerHelper.rollRate
        p.speed = captor.speed
      }
      break
    case 'returning': {
      const steerHelper = {
        pos: p.pos,
        ori: p.ori,
        speed: p.speed,
        pitchRate: p.pitchRate,
        yawRate: p.yawRate,
        rollRate: p.rollRate,
        displayExponent: p.displayExponent,
        maxSpeed: 0,
        accel: 0,
        maxTurn: p.maxTurn
      }
      const e = steerToPoint(steerHelper, p.home)
      p.pitchRate = steerHelper.pitchRate
      p.yawRate = steerHelper.yawRate
      p.rollRate = steerHelper.rollRate
      p.speed = 200 / 4 // 50 world units per frame (raw 200)
      if (e >= 7) {
        p.state = 'idle'
        p.speed = 0
      }
      break
    }
  }

  moveBody(p, playerPos, playerOri, 1)
  return p
}

export interface SatelliteStepWorldInput {
  playerPos: Vec3
  playerOri: Orientation
  bumpImmunity: number
  shields: number
  missiles: number
  extraThrust: number
  firePower: number
}

export interface SatelliteStepOutput {
  satellite: {
    exists: boolean
    exploding: boolean
    ori: Orientation
    displayExponent: number
  }
  world: {
    shields: number
    missiles: number
    extraThrust: number
    firePower: number
    message: string | null
    sounds: number[]
  }
}

/**
 * API #14: satellite_step(s, w) — single-player satellite update & pick-up (src/satellite.c).
 */
export function stepSatellite(
  sIn: SatelliteState,
  w: SatelliteStepWorldInput
): SatelliteStepOutput {
  let exists = true
  let exploding = sIn.exploding
  let ori = cloneOrientation(sIn.ori)
  let displayExponent = sIn.displayExponent

  let shields = w.shields
  let missiles = w.missiles
  let extraThrust = w.extraThrust
  let firePower = w.firePower
  let message: string | null = null
  const sounds: number[] = []

  if (!exploding) {
    // Spin own satellite: yaw fwd toward right by 0x20, then right = up x fwd
    const q = orientationToQ14(ori)
    const nextFwd = vec3RotateQ14(q.fwd, q.right, 0x20)
    const nextRight = vec3CrossQ14(q.up, nextFwd)
    ori = q14ToOrientation({ fwd: nextFwd, right: nextRight, up: q.up })

    const vis = computeBodyVisibility(w.playerPos, w.playerOri, sIn.pos, 0, w.bumpImmunity)
    displayExponent = vis.displayExponent

    if (displayExponent < -1) {
      exists = false
    }
    if (vis.touching) {
      // apply_pickup (single player)
      switch (sIn.kind) {
        case 1:
          shields = Math.min(shields + 8, 0x20)
          message = MSG_EXTRA_SHIELDS
          break
        case 2:
          missiles = Math.min(missiles + 3, 0x20)
          message = MSG_MISSILES
          break
        case 3:
          extraThrust = Math.min(extraThrust + 0x400, 0x1000)
          message = MSG_EXTRA_THRUST
          break
        case 4:
          firePower = Math.min(firePower + 0x40, 0x100)
          message = MSG_EXTRA_FIREPOWER
          break
      }
      sounds.push(2)
      exists = false
    }
  } else {
    displayExponent += 1
    if (displayExponent > 0x40) {
      exists = false
      exploding = false
      displayExponent = 0
    }
  }

  return {
    satellite: {
      exists,
      exploding,
      ori,
      displayExponent
    },
    world: {
      shields,
      missiles,
      extraThrust,
      firePower,
      message,
      sounds
    }
  }
}

export interface SatelliteSpawnResult {
  counter: number
  satellite: { kind: number; pos: Vec3 } | null
}

/**
 * API #15: satellite_spawn(counter, rand, exists) (src/satellite.c lines 52-93).
 * Counter is a signed 16-bit integer (wraps 32767 -> -32768).
 */
export function spawnSatellite(
  counter: number,
  rng: Rng,
  exists: boolean
): SatelliteSpawnResult {
  if (exists) {
    return { counter: toInt16(counter), satellite: null }
  }
  const nextCounter = toInt16(counter + 1)
  const x = Math.trunc((rng.nextInt15() * 20000) / 32768) - 10000
  const y = Math.trunc((rng.nextInt15() * 20000) / 32768) - 10000
  const z = Math.trunc((rng.nextInt15() * 20000) / 32768) - 10000

  let kind: number
  switch (nextCounter & 3) {
    case 0:
      kind = 2
      break
    case 1:
      kind = 3
      break
    case 2:
      kind = 4
      break
    default:
      kind = 1
      break
  }

  return {
    counter: nextCounter,
    satellite: {
      kind,
      pos: [x, y, z]
    }
  }
}

export interface LevelSetupResult {
  alienMax: number
  counts: [number, number, number, number]
  aliensLeft: number
  types: Record<AlienKind, AlienTypeStats>
  pods: Array<{ exists: boolean; state: PodStateName | null; pos: Vec3 | null }>
  podsLeft: number
  explosionParticles: number
  spawnDir: number
  spawnTypeRot: number
}

/**
 * API #16: level_setup(level, pods, pods_left, lines_mode) (src/main.c lines 248-323).
 * `level` is 1-based (g_level = level - 1).
 */
export function setupLevel(
  level: number,
  podsIn: readonly { exists: boolean; exploding: boolean }[],
  podsLeftIn: number,
  linesMode: boolean
): LevelSetupResult {
  const gLevel = level - 1
  const explosionParticles = linesMode ? 12 : 0x26

  let podsLeft = podsLeftIn
  const podsExist = podsIn.map((p) => p.exists)

  if ((gLevel & 3) === 0) {
    for (let i = 0; i < 6; i++) {
      podsExist[i] = true
    }
    podsLeft = 6
  }

  const pods = podsExist.map((exists, i) => ({
    exists,
    state: exists ? ('idle' as PodStateName) : null,
    pos: exists ? cloneVec3(POD_HOME_POSITIONS[i]!) : null
  }))

  let alienMax = 4
  if (gLevel > 12) {
    alienMax = Math.min(gLevel - 8, 8)
  }

  const pirateRawSpeed = gLevel > 7 ? Math.min((gLevel - 7) * 100 + 500, 1000) : 500
  const pirateMaxSpeed = pirateRawSpeed / 4

  const counts: [number, number, number, number] = [
    8,
    gLevel << 1,
    gLevel > 1 ? (gLevel - 1) << 1 : 0,
    gLevel > 3 ? (gLevel - 3) << 1 : 0
  ]

  let aliensLeft = 0
  for (let i = 0; i < 4; i++) {
    if (counts[i]! > 8) counts[i] = 8
    aliensLeft += counts[i]!
  }

  if (podsLeft === 0) {
    counts[0] = 0
    counts[1] = 0
    counts[2] = 0
    counts[3] = aliensLeft
  }

  const types: Record<AlienKind, AlienTypeStats> = {
    pirate: {
      hitPoints: ALIEN_BASE_SPECS[0]!.hitPoints,
      maxSpeed: pirateMaxSpeed,
      maxTurn: ALIEN_BASE_SPECS[0]!.maxTurn,
      points: ALIEN_BASE_SPECS[0]!.points
    },
    fighter: {
      hitPoints: ALIEN_BASE_SPECS[1]!.hitPoints,
      maxSpeed: ALIEN_BASE_SPECS[1]!.maxSpeed,
      maxTurn: ALIEN_BASE_SPECS[1]!.maxTurn,
      points: ALIEN_BASE_SPECS[1]!.points
    },
    guardian: {
      hitPoints: ALIEN_BASE_SPECS[2]!.hitPoints,
      maxSpeed: ALIEN_BASE_SPECS[2]!.maxSpeed,
      maxTurn: ALIEN_BASE_SPECS[2]!.maxTurn,
      points: ALIEN_BASE_SPECS[2]!.points
    },
    commander: {
      hitPoints: ALIEN_BASE_SPECS[3]!.hitPoints,
      maxSpeed: ALIEN_BASE_SPECS[3]!.maxSpeed,
      maxTurn: ALIEN_BASE_SPECS[3]!.maxTurn,
      points: ALIEN_BASE_SPECS[3]!.points
    }
  }

  return {
    alienMax,
    counts,
    aliensLeft,
    types,
    pods,
    podsLeft,
    explosionParticles,
    spawnDir: 0,
    spawnTypeRot: 0
  }
}
