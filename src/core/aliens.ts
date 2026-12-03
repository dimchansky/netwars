/**
 * Alien AI state machines, spawning, ramming, and crosshair lock checks.
 * Sources: src/aliens.c, src/tables.c, docs/how-netwars-works/ch07-opponents.html & ch17-algorithms.html.
 */

import { isAlienInCrosshair } from './combat'
import {
  cloneOrientation,
  cloneVec3,
  MSG_MISSILE_DETECTED,
  MSG_POD_DESTROYED,
  MSG_POD_IN_DANGER
} from './constants'
import {
  lvec3Add,
  lvec3ToVec3,
  orientationToQ14,
  q14ToOrientation,
  rotateFramePitchRollYaw,
  toInt16,
  vec3ToLvec3,
  vec3ToLvec3Mul,
  vec3ToLvec3Shl
} from './math'
import { playerBump } from './player'
import type { Rng } from './rng'
import { driftBodyForward, moveBody, steerChase, steerFlee, steerToObject, steerToPoint, steerTow } from './steer'
import type {
  AlienKind,
  AlienState,
  AlienStateName,
  FlashKind,
  Orientation,
  PodStateName,
  Vec3
} from './types'

export const ALIEN_KINDS: readonly AlienKind[] = ['pirate', 'fighter', 'guardian', 'commander']

export interface AlienBaseSpec {
  readonly kind: AlienKind
  readonly hitPoints: number
  readonly maxSpeed: number // world units per frame (raw / 4)
  readonly maxTurn: number
  readonly missileKind: 1 | 2 | 0
  readonly points: number
}

export const ALIEN_BASE_SPECS: readonly AlienBaseSpec[] = [
  { kind: 'pirate', hitPoints: 2, maxSpeed: 250, maxTurn: 24, missileKind: 1, points: 100 },
  { kind: 'fighter', hitPoints: 2, maxSpeed: 175, maxTurn: 24, missileKind: 0, points: 150 },
  { kind: 'guardian', hitPoints: 4, maxSpeed: 275, maxTurn: 32, missileKind: 0, points: 200 },
  { kind: 'commander', hitPoints: 8, maxSpeed: 225, maxTurn: 32, missileKind: 2, points: 400 }
]

const RALLY_POINT: Vec3 = [0, 0, 0]

/**
 * API #6: fighter_step(a, player_pos, frame) -> [newAlien, fired].
 * Runs ai_fighter + motion (does NOT recompute displayExponent).
 */
export function fighterStep(
  aIn: {
    pos: Vec3
    ori: Orientation
    speed: number
    state: 'attack' | 'retreat'
    pitchRate: number
    yawRate: number
    rollRate: number
    displayExponent: number
    maxTurn: number
    maxSpeed?: number
    accel?: number
  },
  playerPos: Vec3,
  frame: number
): [
  {
    pos: Vec3
    ori: Orientation
    speed: number
    state: 'attack' | 'retreat'
    pitchRate: number
    yawRate: number
    rollRate: number
  },
  boolean
] {
  const a = {
    pos: cloneVec3(aIn.pos),
    ori: cloneOrientation(aIn.ori),
    speed: aIn.speed,
    state: aIn.state,
    pitchRate: aIn.pitchRate,
    yawRate: aIn.yawRate,
    rollRate: aIn.rollRate,
    displayExponent: aIn.displayExponent,
    maxTurn: aIn.maxTurn,
    maxSpeed: aIn.maxSpeed ?? 175,
    accel: aIn.accel ?? 0
  }

  let fired = false
  if (a.state === 'attack') {
    if (steerChase(a, playerPos) && (frame & 3) === 0) {
      fired = true
    }
    if (a.displayExponent >= 4) {
      a.state = 'retreat'
      // falls through to retreat (matches src/aliens.c line 323)
      steerFlee(a, playerPos)
      if (a.displayExponent < 2) {
        a.state = 'attack'
      }
    }
  } else {
    steerFlee(a, playerPos)
    if (a.displayExponent < 2) {
      a.state = 'attack'
    }
  }

  // Apply rotation and forward motion (without recomputing displayExponent)
  const rotated = rotateFramePitchRollYaw(
    orientationToQ14(a.ori),
    a.pitchRate,
    a.rollRate,
    a.yawRate
  )
  a.ori = q14ToOrientation(rotated)
  const spdRaw = toInt16(Math.round(a.speed * 4))
  if (spdRaw !== 0) {
    const delta = vec3ToLvec3Mul(rotated.fwd, spdRaw)
    a.pos = lvec3ToVec3(lvec3Add(delta, vec3ToLvec3(a.pos)))
  }

  return [
    {
      pos: a.pos,
      ori: a.ori,
      speed: a.speed,
      state: a.state,
      pitchRate: a.pitchRate,
      yawRate: a.yawRate,
      rollRate: a.rollRate
    },
    fired
  ]
}

export interface AlienStepPodInput {
  exists: boolean
  state: PodStateName
  pos: Vec3
}

export interface AlienStepWorldInput {
  playerPos: Vec3
  playerOri: Orientation
  playerVel: Vec3
  shields: number
  bumpImmunity: number
  frame: number
  pods: AlienStepPodInput[]
  enemyMissilesBusy: boolean[]
  alienShotsBusy: boolean[]
  aliensLeft: number
  podsLeft: number
  rng: Rng
}

export interface AlienStepOutput {
  alien: AlienState & { exists: boolean }
  world: {
    shields: number
    bumpImmunity: number
    deathCountdown: number
    tumble: number
    tumbleRates: [number, number, number]
    playerVel: Vec3
    flash: FlashKind
    message: string | null
    sounds: number[]
    targeted: boolean
    haveTarget: boolean
    shotsFired: number
    missileLaunched: 1 | 2 | null
    pods: Array<{ exists: boolean; state: PodStateName }>
    aliensLeft: number
    podsLeft: number
  }
}

/**
 * API #10: alien_step(a, w) — one alien's part of aliens_update (src/aliens.c).
 */
export function stepAlien(aIn: AlienState, w: AlienStepWorldInput): AlienStepOutput {
  const a: AlienState & { exists: boolean } = {
    kind: aIn.kind,
    state: aIn.state,
    pos: cloneVec3(aIn.pos),
    ori: cloneOrientation(aIn.ori),
    speed: aIn.speed,
    pitchRate: aIn.pitchRate,
    yawRate: aIn.yawRate,
    rollRate: aIn.rollRate,
    displayExponent: aIn.displayExponent,
    maxSpeed: aIn.maxSpeed,
    accel: aIn.accel,
    maxTurn: aIn.maxTurn,
    hitPoints: aIn.hitPoints,
    target: aIn.target,
    mutantModel: aIn.mutantModel,
    exists: true
  }

  let shields = w.shields
  let bumpImmunity = w.bumpImmunity
  let deathCountdown = 0
  let tumble = 0
  let tumbleRates: [number, number, number] = [0, 0, 0]
  let playerVel = cloneVec3(w.playerVel)
  let flash: FlashKind = null
  let message: string | null = null
  const sounds: number[] = []
  let targeted = false
  let haveTarget = false
  let shotsFired = 0
  let missileLaunched: 1 | 2 | null = null
  const pods = w.pods.map((p) => ({ exists: p.exists, state: p.state, pos: cloneVec3(p.pos) }))
  const enemyMissilesBusy = [...w.enemyMissilesBusy]
  const alienShotsBusy = [...w.alienShotsBusy]
  let aliensLeft = w.aliensLeft
  let podsLeft = w.podsLeft

  const tryFireAlienShot = (): void => {
    const idx = alienShotsBusy.findIndex((b) => !b)
    if (idx !== -1) {
      alienShotsBusy[idx] = true
      shotsFired += 1
    }
  }

  const tryLaunchEnemyMissile = (kind: 1 | 2): boolean => {
    const idx = enemyMissilesBusy.findIndex((b) => !b)
    if (idx === -1) return false
    enemyMissilesBusy[idx] = true
    missileLaunched = kind
    message = MSG_MISSILE_DETECTED
    sounds.push(3)
    return true
  }

  if (a.state === 'exploding') {
    a.pos = driftBodyForward(a.pos, a.ori, a.speed)
    a.displayExponent += 1
    if (a.displayExponent > 0x40) {
      a.exists = false
      aliensLeft -= 1
    }
    return {
      alien: a,
      world: {
        shields,
        bumpImmunity,
        deathCountdown,
        tumble,
        tumbleRates,
        playerVel,
        flash,
        message,
        sounds,
        targeted,
        haveTarget,
        shotsFired,
        missileLaunched,
        pods: pods.map((p) => ({ exists: p.exists, state: p.state })),
        aliensLeft,
        podsLeft
      }
    }
  }

  // --- AI by kind ---
  if (a.kind === 'pirate') {
    switch (a.state) {
      case 'attack': {
        if (steerChase(a, w.playerPos) && a.displayExponent >= 2 && tryLaunchEnemyMissile(1)) {
          a.state = 'retreat'
        }
        if (a.displayExponent > 3) {
          a.state = 'retreat'
        }
        break
      }
      case 'retreat': {
        steerFlee(a, w.playerPos)
        if (a.displayExponent < 2) {
          const podIdx = pods.findIndex((p) => p.exists && p.state === 'idle')
          if (podIdx === -1) {
            a.state = 'attack'
          } else {
            a.target = podIdx
            pods[podIdx]!.state = 'claimed'
            a.state = 'approach'
          }
        }
        break
      }
      case 'approach': {
        const tgtPod = a.target !== null ? pods[a.target] : undefined
        if (!tgtPod || tgtPod.state === 'exploding') {
          a.state = 'attack'
          break
        }
        const r = steerToObject(a, tgtPod.pos)
        let spdRaw = toInt16(Math.round(a.speed * 4))
        if (r >= 3 && spdRaw > 200) {
          spdRaw = toInt16(spdRaw - 50)
          a.speed = spdRaw / 4
        }
        if (r >= 6) {
          a.speed = 0
          a.state = 'turn'
          tgtPod.state = 'towed'
          message = MSG_POD_IN_DANGER
          sounds.push(3)
        }
        break
      }
      case 'turn': {
        const tgtPod = a.target !== null ? pods[a.target] : undefined
        if (!tgtPod || tgtPod.state === 'exploding') {
          a.state = 'attack'
          break
        }
        if (steerTow(a, tgtPod.pos)) {
          a.state = 'escape'
        }
        break
      }
      case 'escape': {
        const tgtPod = a.target !== null ? pods[a.target] : undefined
        if (!tgtPod || tgtPod.state === 'exploding') {
          a.state = 'attack'
          break
        }
        let spdRaw = toInt16(Math.round(a.speed * 4))
        const maxRaw = toInt16(Math.round(a.maxSpeed * 4))
        if (spdRaw < maxRaw) {
          spdRaw = toInt16(spdRaw + 50)
          a.speed = spdRaw / 4
        }
        a.yawRate = 0
        a.pitchRate = 0
        if (a.displayExponent < 0) {
          a.exists = false
          aliensLeft -= 1
          tgtPod.exists = false
          podsLeft -= 1
          message = MSG_POD_DESTROYED
        }
        break
      }
    }
  } else if (a.kind === 'fighter') {
    if (a.state === 'attack') {
      if (steerChase(a, w.playerPos) && (w.frame & 3) === 0) {
        tryFireAlienShot()
      }
      if (a.displayExponent >= 4) {
        a.state = 'retreat'
        // falls through
        steerFlee(a, w.playerPos)
        if (a.displayExponent < 2) {
          a.state = 'attack'
        }
      }
    } else if (a.state === 'retreat') {
      steerFlee(a, w.playerPos)
      if (a.displayExponent < 2) {
        a.state = 'attack'
      }
    }
  } else if (a.kind === 'guardian') {
    if (a.state === 'travel') {
      const r = steerToPoint(a, RALLY_POINT)
      let spdRaw = toInt16(Math.round(a.speed * 4))
      if (r >= 2) {
        if (spdRaw > 0) {
          spdRaw = toInt16(spdRaw - 100)
          a.speed = spdRaw / 4
        } else {
          a.speed = 0
          a.state = 'turret'
        }
      } else {
        a.speed = a.maxSpeed
      }
    } else if (a.state === 'turret') {
      if (steerChase(a, w.playerPos) && (w.frame & 1) !== 0) {
        tryFireAlienShot()
      }
    }
  } else if (a.kind === 'commander') {
    switch (a.state) {
      case 'pick': {
        const podIdx = pods.findIndex((p) => p.exists && p.state === 'idle')
        if (podIdx === -1) {
          a.state = 'attack'
        } else {
          a.state = 'approach'
          a.target = podIdx
          pods[podIdx]!.state = 'claimed'
        }
        break
      }
      case 'attack': {
        if (steerChase(a, w.playerPos)) {
          tryLaunchEnemyMissile(2)
          a.state = 'retreat'
        }
        if (a.displayExponent >= 5) {
          a.state = 'retreat'
        }
        break
      }
      case 'retreat': {
        steerFlee(a, w.playerPos)
        if (a.displayExponent < 1) {
          a.state = 'pick'
        }
        break
      }
      case 'approach': {
        const tgtPod = a.target !== null ? pods[a.target] : undefined
        if (!tgtPod || tgtPod.state === 'exploding') {
          a.state = 'attack'
          break
        }
        const r = steerToObject(a, tgtPod.pos)
        let spdRaw = toInt16(Math.round(a.speed * 4))
        if (r >= 3 && spdRaw > 200) {
          spdRaw = toInt16(spdRaw - 100)
          a.speed = spdRaw / 4
        }
        if (r >= 6) {
          a.speed = 0
          a.state = 'mutant'
          tgtPod.state = 'exploding'
          a.mutantModel = true
          podsLeft -= 1
          message = MSG_POD_DESTROYED
          sounds.push(0)
        }
        break
      }
      case 'mutant': {
        a.accel = 0x32 / 4 // 12.5 world units/frame^2
        if (steerChase(a, w.playerPos)) {
          tryFireAlienShot()
        }
        break
      }
    }
  }

  // --- object_move (runs even if pirate escaped this frame, matching src/aliens.c L485) ---
  const mv = moveBody(a, w.playerPos, w.playerOri, 1, bumpImmunity)

  // --- ramming ---
  if (mv.touching && shields > 0) {
    sounds.push(1)
    shields -= 1
    flash = 'collision'
    if (shields <= 0) {
      shields = 0
      deathCountdown = 0x40
    } else {
      const bump = playerBump(w.rng, 0)
      bumpImmunity = bump.bumpImmunity
      tumble = bump.tumble
      tumbleRates = bump.tumbleRates
      playerVel = bump.playerVel
      flash = bump.flash
      message = bump.message
    }
    a.hitPoints -= 1
    if (a.hitPoints === 0) {
      a.state = 'exploding'
      a.displayExponent = 1 // alien model scale = 1
    }
  }

  // --- crosshair lock check ---
  if (isAlienInCrosshair(a.displayExponent, mv.camX, mv.camY, mv.camZ)) {
    haveTarget = true
    targeted = true
  }

  return {
    alien: a,
    world: {
      shields,
      bumpImmunity,
      deathCountdown,
      tumble,
      tumbleRates,
      playerVel,
      flash,
      message,
      sounds,
      targeted,
      haveTarget,
      shotsFired,
      missileLaunched,
      pods: pods.map((p) => ({ exists: p.exists, state: p.state })),
      aliensLeft,
      podsLeft
    }
  }
}

export interface AlienSpawnInput {
  playerPos: Vec3
  playerOri: Orientation
  aliensBusy: readonly boolean[]
  alienMax: number
  counts: readonly [number, number, number, number]
  spawnDir: number
  spawnTypeRot: number
  podsLeft: number
  pirateMaxSpeed: number
  explosionParticles: number
}

export interface AlienSpawnResult {
  spawned: {
    slot: number
    kind: AlienKind
    state: AlienStateName
    mutantModel: boolean
    pos: Vec3
    speed: number
    maxSpeed: number
    accel: number
    maxTurn: number
    hitPoints: number
    displayExponent: number
  } | null
  counts: [number, number, number, number]
  spawnDir: number
  spawnTypeRot: number
}

/**
 * API #17: alien_spawn(w) — every-64th-frame alien spawn (src/aliens.c lines 45-101).
 */
export function spawnAlien(w: AlienSpawnInput): AlienSpawnResult {
  const counts: [number, number, number, number] = [
    w.counts[0],
    w.counts[1],
    w.counts[2],
    w.counts[3]
  ]
  let slot = -1
  for (let i = 0; i < w.alienMax; i++) {
    if (!w.aliensBusy[i]) {
      slot = i
      break
    }
  }
  if (slot === -1) {
    return { spawned: null, counts, spawnDir: w.spawnDir, spawnTypeRot: w.spawnTypeRot }
  }

  let foundTypeIdx = -1
  for (let k = 0; k < 4; k++) {
    const candidate = (k + w.spawnTypeRot) & 3
    if (counts[candidate]! > 0) {
      foundTypeIdx = candidate
      break
    }
  }
  if (foundTypeIdx === -1) {
    return { spawned: null, counts, spawnDir: w.spawnDir, spawnTypeRot: w.spawnTypeRot }
  }

  counts[foundTypeIdx]! -= 1

  let kind: AlienKind
  let state: AlienStateName
  let mutantModel = false
  let specIdx = foundTypeIdx

  if (w.podsLeft === 0) {
    kind = 'commander'
    state = 'mutant'
    mutantModel = true
    specIdx = 3
  } else {
    kind = ALIEN_KINDS[foundTypeIdx]!
    state = kind === 'guardian' ? 'travel' : 'attack'
  }

  const spec = ALIEN_BASE_SPECS[specIdx]!
  const maxSpeed = specIdx === 0 ? w.pirateMaxSpeed : spec.maxSpeed

  const camQ14 = orientationToQ14(w.playerOri)
  let offset: [bigint, bigint, bigint]
  switch (w.spawnDir & 3) {
    case 0:
      offset = vec3ToLvec3Shl(camQ14.right, 16)
      break
    case 1:
      offset = vec3ToLvec3Shl(camQ14.right, -16)
      break
    case 2:
      offset = vec3ToLvec3Shl(camQ14.up, 16)
      break
    default:
      offset = vec3ToLvec3Shl(camQ14.up, -16)
      break
  }

  const pos = lvec3ToVec3(lvec3Add(vec3ToLvec3(w.playerPos), offset))

  return {
    spawned: {
      slot,
      kind,
      state,
      mutantModel,
      pos,
      speed: maxSpeed,
      maxSpeed,
      accel: 0,
      maxTurn: spec.maxTurn,
      hitPoints: spec.hitPoints,
      displayExponent: 0
    },
    counts,
    spawnDir: toInt16(w.spawnDir + 1),
    spawnTypeRot: toInt16(w.spawnTypeRot + 1)
  }
}
