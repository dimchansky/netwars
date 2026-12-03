/**
 * Combat hit tests (player & alien lasers) and missile lock / homing logic.
 * Sources: src/shots.c, src/pods.c (alien_shots_update), src/aliens.c (player_fire_missile),
 * src/missiles.c.
 */

import {
  addScore,
  ALIEN_SCORES,
  cloneOrientation,
  cloneVec3,
  MSG_MISSILE_LAUNCHED,
  MSG_NO_TARGET
} from './constants'
import {
  lvec3Add,
  lvec3MiddleWord,
  lvec3Sub,
  lvec3ToVec3,
  orientationToQ14,
  toInt16,
  vec3DotQ14,
  vec3ToLvec3,
  vec3ToLvec3Shl
} from './math'
import { moveBody, steerChase, steerToObject } from './steer'
import type { AlienKind, FlashKind, MissileState, Orientation, Vec3 } from './types'
import { computeBodyVisibility } from './visibility'

/** Extract signed 32-bit middle dword (bits 16..47) of a 64-bit lvec3 component. */
function midDword(v: bigint): bigint {
  return BigInt.asIntN(32, v >> 16n)
}

/**
 * API #3: shot_hits(shot_pos, shot_ori, target_pos, target_scale) -> bool.
 * Exact match to shot_hits_object (src/shots.c lines 256-298).
 */
export function shotHits(
  shotPos: Vec3,
  shotOri: Orientation,
  targetPos: Vec3,
  targetScale: number
): boolean {
  let r = 0x200
  if (targetScale > 1) {
    r = toInt16(r << (targetScale - 1))
  }
  const h = toInt16(0x60 << targetScale)
  const lr = BigInt(r)

  const diff = lvec3Sub(vec3ToLvec3(targetPos), vec3ToLvec3(shotPos))
  for (let i = 0; i < 3; i++) {
    const m = midDword(diff[i]!)
    if (m > lr || -lr > m) {
      return false
    }
  }

  const v: [number, number, number] = [
    lvec3MiddleWord(diff[0]),
    lvec3MiddleWord(diff[1]),
    lvec3MiddleWord(diff[2])
  ]
  const sOri = orientationToQ14(shotOri)
  const dr = vec3DotQ14(v, sOri.right)
  const du = vec3DotQ14(v, sOri.up)
  const df = vec3DotQ14(v, sOri.fwd)

  if (df > r || -r > df) return false
  if (dr > h || -h > dr) return false
  if (du > h || -h > du) return false
  return true
}

/**
 * API #4: alien_shot_hits(shot_pos, shot_ori, player_pos) -> bool.
 * Exact match to alien_shots_update hit test (src/pods.c lines 178-198).
 */
export function alienShotHits(
  shotPos: Vec3,
  shotOri: Orientation,
  playerPos: Vec3
): boolean {
  const lim = 0x400
  const lim2 = 0x100
  const llim = BigInt(lim)

  const diff = lvec3Sub(vec3ToLvec3(playerPos), vec3ToLvec3(shotPos))
  for (let i = 0; i < 3; i++) {
    const m = midDword(diff[i]!)
    if (m > llim || m < -llim) {
      return false
    }
  }

  const d: [number, number, number] = [
    lvec3MiddleWord(diff[0]),
    lvec3MiddleWord(diff[1]),
    lvec3MiddleWord(diff[2])
  ]
  const sOri = orientationToQ14(shotOri)
  const a = vec3DotQ14(d, sOri.fwd)
  const u = vec3DotQ14(d, sOri.up)
  const r = vec3DotQ14(d, sOri.right)

  if (r > lim || -lim > r || a > lim2 || -lim2 > a || u > lim2 || -lim2 > u) {
    return false
  }
  return true
}

/** Crosshair target lock test (src/aliens.c lines 520-528). */
export function isAlienInCrosshair(
  displayExponent: number,
  camX: number,
  camY: number,
  camZ: number
): boolean {
  const lim =
    displayExponent >= 0
      ? toInt16(0xc0 << displayExponent)
      : toInt16(0xc0 >> -displayExponent)
  return camZ > 0 && camY > -lim && camY < lim && camX > -lim && camX < lim
}

export interface MissileLockAlienInput {
  kind: AlienKind
  pos: Vec3
  exploding: boolean
}

export interface MissileLockOutput {
  targeted: boolean[]
  haveTarget: boolean
  fired: boolean
  homingOn: number | null
  missile: {
    slot: number
    pos: Vec3
    ori: Orientation
    state: 'homing' | 'unguided'
  } | null
  missiles: number
  message: string | null
}

/**
 * API #12: missile_lock(cam_pos, cam_ori, aliens, missiles, missiles_busy).
 */
export function computeMissileLock(
  camPos: Vec3,
  camOri: Orientation,
  aliens: readonly (MissileLockAlienInput | null)[],
  missiles: number,
  missilesBusy: readonly boolean[]
): MissileLockOutput {
  const targeted: boolean[] = Array.from({ length: 8 }, () => false)
  let haveTarget = false

  for (let i = 0; i < 8; i++) {
    const a = aliens[i]
    if (!a || a.exploding) continue
    const vis = computeBodyVisibility(camPos, camOri, a.pos, 1)
    if (isAlienInCrosshair(vis.displayExponent, vis.camX, vis.camY, vis.camZ)) {
      targeted[i] = true
      haveTarget = true
    }
  }

  if (!haveTarget) {
    return {
      targeted,
      haveTarget: false,
      fired: false,
      homingOn: null,
      missile: null,
      missiles,
      message: MSG_NO_TARGET
    }
  }

  if (missiles === 0) {
    return {
      targeted,
      haveTarget: true,
      fired: false,
      homingOn: null,
      missile: null,
      missiles: 0,
      message: null
    }
  }

  let freeSlot = -1
  for (let k = 0; k < 4; k++) {
    if (!missilesBusy[k]) {
      freeSlot = k
      break
    }
  }
  if (freeSlot === -1) {
    return {
      targeted,
      haveTarget: true,
      fired: false,
      homingOn: null,
      missile: null,
      missiles,
      message: null
    }
  }

  const camQ14 = orientationToQ14(camOri)
  const offset = vec3ToLvec3Shl(camQ14.up, 8)
  const launchPos = lvec3ToVec3(lvec3Add(vec3ToLvec3(camPos), offset))

  let homingOn: number | null = null
  for (let i = 0; i < 8; i++) {
    const a = aliens[i]
    if (a && !a.exploding && targeted[i]) {
      homingOn = i
      break
    }
  }

  return {
    targeted,
    haveTarget: true,
    fired: true,
    homingOn,
    missile: {
      slot: freeSlot,
      pos: launchPos,
      ori: cloneOrientation(camOri),
      state: homingOn !== null ? 'homing' : 'unguided'
    },
    missiles: missiles - 1,
    message: MSG_MISSILE_LAUNCHED
  }
}

export interface MissileStepTarget {
  kind: AlienKind
  pos: Vec3
  hitPoints: number
  exploding: boolean
  exists: boolean
  mutantModel: boolean
  displayExponent?: number
}

export interface MissileStepWorld {
  playerPos: Vec3
  playerOri: Orientation
  shields: number
  deathCountdown?: number
  score: number
  target?: MissileStepTarget | null
}

export interface MissileStepOut {
  missile: MissileState & { exists: boolean }
  world: {
    shields: number
    deathCountdown: number
    flash: FlashKind
    sounds: number[]
    score: number
    target?: {
      exists: boolean
      exploding: boolean
      hitPoints: number
      displayExponent: number
    }
  }
}

/**
 * API #11: missile_step(m, w) — one frame of a player or enemy missile (src/missiles.c).
 */
export function stepMissile(mIn: MissileState, w: MissileStepWorld): MissileStepOut {
  const m: MissileState & { exists: boolean } = {
    owner: mIn.owner,
    state: mIn.state,
    pos: cloneVec3(mIn.pos),
    ori: cloneOrientation(mIn.ori),
    speed: mIn.speed,
    pitchRate: mIn.pitchRate,
    yawRate: mIn.yawRate,
    rollRate: mIn.rollRate,
    displayExponent: mIn.displayExponent,
    maxSpeed: mIn.maxSpeed,
    accel: mIn.accel,
    maxTurn: mIn.maxTurn,
    target: mIn.target,
    exists: true
  }

  let shields = w.shields
  let deathCountdown = w.deathCountdown ?? 0
  let flash: FlashKind = null
  const sounds: number[] = []
  let score = w.score

  if (m.owner === 'player') {
    const tgt = w.target
      ? {
          kind: w.target.kind,
          pos: cloneVec3(w.target.pos),
          hitPoints: w.target.hitPoints,
          exploding: w.target.exploding,
          exists: w.target.exists,
          mutantModel: w.target.mutantModel,
          displayExponent: w.target.displayExponent ?? 0
        }
      : undefined

    // Note: in player_missiles_update, contact sets state=-1, dist_exp=1, then `i--` re-runs
    // the slot immediately in the same frame, so draw_explosion increments dist_exp from 1 -> 2!
    let redo = true
    while (redo) {
      redo = false
      if (m.state === 'exploding') {
        m.displayExponent += 1
        if (m.displayExponent > 0x40) {
          m.exists = false
        }
        break
      }

      if (m.state === 'homing') {
        if (!tgt || !tgt.exists || tgt.exploding) {
          m.state = 'unguided'
        } else {
          const e = steerToObject(m, tgt.pos)
          if (e >= 6) {
            tgt.hitPoints -= 0x10
            if (tgt.hitPoints <= 0) {
              tgt.hitPoints = 0
              tgt.exploding = true
              tgt.displayExponent = 1 // alien model scale = 1
              score = addScore(score, ALIEN_SCORES[tgt.kind])
            }
            m.state = 'exploding'
            m.displayExponent = 1
            sounds.push(0)
            redo = true
            continue
          }
        }
      } else {
        // unguided (state === 1)
        m.yawRate = 0
        m.pitchRate = 0
        if (m.displayExponent < 0) {
          m.exists = false
        }
      }

      // Still moved once even if m.exists just became false (matches src/missiles.c L117)
      moveBody(m, w.playerPos, w.playerOri, 0)
    }

    return {
      missile: m,
      world: {
        shields,
        deathCountdown,
        flash,
        sounds,
        score,
        ...(tgt
          ? {
              target: {
                exists: tgt.exists,
                exploding: tgt.exploding,
                hitPoints: tgt.hitPoints,
                displayExponent: tgt.displayExponent
              }
            }
          : {})
      }
    }
  }

  // Enemy missile (pirate = type 1, commander = type 2)
  if (m.state === 'exploding') {
    m.displayExponent += 1
    if (m.displayExponent > 0x40) {
      m.exists = false
    }
  } else {
    steerChase(m, w.playerPos)
    moveBody(m, w.playerPos, w.playerOri, 0)
    if (m.displayExponent < 0 && m.owner === 'pirate') {
      m.exists = false
    }
    if (m.displayExponent >= 6 && shields > 0) {
      sounds.push(1)
      shields -= 1
      flash = 'hit'
      if (shields <= 0) {
        shields = 0
        deathCountdown = 0x40
      }
      m.state = 'exploding'
      m.displayExponent = 0
    }
  }

  return {
    missile: m,
    world: {
      shields,
      deathCountdown,
      flash,
      sounds,
      score
    }
  }
}
