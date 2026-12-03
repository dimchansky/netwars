/**
 * Complete single-player frame step (src/main.c lines 372-449, ch17-algorithms.html).
 * Verified against doccheck `frame_step` (45 stratified cases across levels and outcomes).
 * Note: stepMultiplayer() is deferred to Phase 3.
 */

import { spawnAlien } from './aliens'
import { alienShotHits, isAlienInCrosshair, shotHits } from './combat'
import {
  addScore,
  ALIEN_SCORES,
  cloneOrientation,
  cloneVec3,
  identityOrientation,
  MSG_EXTRA_FIREPOWER,
  MSG_EXTRA_SHIELDS,
  MSG_EXTRA_THRUST,
  MSG_MISSILE_DETECTED,
  MSG_MISSILE_LAUNCHED,
  MSG_MISSILES,
  MSG_NO_TARGET,
  MSG_POD_DESTROYED,
  MSG_POD_IN_DANGER,
  PLAYER_SHOT_COOLDOWN,
  PLAYER_SHOT_LIFE,
  RADAR_ZOOM_MAX,
  RADAR_ZOOM_MIN
} from './constants'
import {
  lvec3Add,
  lvec3ToVec3,
  orientationToQ14,
  q14ToOrientation,
  toInt16,
  vec3CrossQ14,
  vec3RotateQ14,
  vec3ToLvec3,
  vec3ToLvec3Shl
} from './math'
import { playerBump, shipStep, type MouseSteeringInput } from './player'
import type { Rng } from './rng'
import {
  driftBodyForward,
  moveBody,
  steerChase,
  steerFlee,
  steerToObject,
  steerToPoint,
  steerTow
} from './steer'
import type {
  AlienShot,
  AlienState,
  FlashKind,
  FrameKeyMap,
  FrameStepResult,
  MissileState,
  PodState,
  SatelliteState,
  ShipKeyName,
  SinglePlayerWorldState,
  Vec3
} from './types'
import { computeBodyVisibility } from './visibility'
import { spawnSatellite } from './world'

const RALLY_POINT: Vec3 = [0, 0, 0]

function cloneWorld(st: SinglePlayerWorldState): SinglePlayerWorldState {
  return {
    player: {
      ...st.player,
      pos: cloneVec3(st.player.pos),
      vel: cloneVec3(st.player.vel),
      ori: cloneOrientation(st.player.ori),
      tumbleRates: [st.player.tumbleRates[0], st.player.tumbleRates[1], st.player.tumbleRates[2]]
    },
    aliens: st.aliens.map((a) =>
      a
        ? {
            ...a,
            pos: cloneVec3(a.pos),
            ori: cloneOrientation(a.ori)
          }
        : null
    ),
    pods: st.pods.map((p) =>
      p
        ? {
            ...p,
            pos: cloneVec3(p.pos),
            ori: cloneOrientation(p.ori),
            home: cloneVec3(p.home)
          }
        : null
    ),
    enemyMissiles: st.enemyMissiles.map((m) =>
      m
        ? {
            ...m,
            pos: cloneVec3(m.pos),
            ori: cloneOrientation(m.ori)
          }
        : null
    ),
    playerMissiles: st.playerMissiles.map((m) =>
      m
        ? {
            ...m,
            pos: cloneVec3(m.pos),
            ori: cloneOrientation(m.ori)
          }
        : null
    ),
    playerShots: st.playerShots.map((s) =>
      s
        ? {
            ...s,
            pos: cloneVec3(s.pos),
            vel: cloneVec3(s.vel),
            ori: cloneOrientation(s.ori)
          }
        : null
    ),
    alienShots: st.alienShots.map((s) =>
      s
        ? {
            ...s,
            pos: cloneVec3(s.pos),
            ori: cloneOrientation(s.ori)
          }
        : null
    ),
    satellite: st.satellite
      ? {
          ...st.satellite,
          pos: cloneVec3(st.satellite.pos),
          ori: cloneOrientation(st.satellite.ori)
        }
      : null,
    frame: st.frame,
    aliensLeft: st.aliensLeft,
    podsLeft: st.podsLeft,
    alienMax: st.alienMax,
    alienCounts: [st.alienCounts[0], st.alienCounts[1], st.alienCounts[2], st.alienCounts[3]],
    pirateMaxSpeed: st.pirateMaxSpeed,
    spawnDir: st.spawnDir,
    spawnTypeRot: st.spawnTypeRot,
    satelliteCounter: st.satelliteCounter,
    haveTarget: st.haveTarget,
    messageTimer: st.messageTimer,
    explosionParticles: st.explosionParticles,
    freeAlienOri: st.freeAlienOri
      ? st.freeAlienOri.map((o) => (o ? cloneOrientation(o) : null))
      : undefined,
    freeSatelliteOri: st.freeSatelliteOri ? cloneOrientation(st.freeSatelliteOri) : undefined
  }
}

/**
 * Execute one complete single-player frame in exact NetWars 2.06 order.
 */
export function stepSinglePlayer(
  stIn: SinglePlayerWorldState,
  keys: FrameKeyMap,
  rng: Rng,
  mouse?: MouseSteeringInput
): FrameStepResult {
  const st = cloneWorld(stIn)
  const randStart = rng.drawCount
  const sounds: number[] = []
  let flash: FlashKind = null
  let message: string | null = null

  const setMessage = (text: string, timer: number): void => {
    message = text
    st.messageTimer = timer
  }

  // 1. Top-of-frame level-end check (src/main.c L372)
  if (st.aliensLeft === 0 && st.player.shields > 0) {
    return {
      state: st,
      message,
      flash,
      sounds,
      randUsed: rng.drawCount - randStart,
      loopExit: 'level_complete',
      deadScreen: false
    }
  }

  // 2. Frame counter & collision timers (src/main.c L392-396)
  st.frame = toInt16(st.frame + 1)
  if (st.player.bumpImmunity > 0) st.player.bumpImmunity -= 1
  if (st.player.tumble > 0) st.player.tumble -= 1

  // 3. player_update (src/control.c)
  const heldShipKeys = new Set<ShipKeyName>()
  for (const k of ['up', 'down', 'left', 'right', 'shift', 'ctrl'] as const) {
    if (keys[k] === 'held') {
      heldShipKeys.add(k)
    }
  }

  // Radar zoom runs before shields===0 return
  if (keys.zoom_in !== undefined && st.player.radarZoom < RADAR_ZOOM_MAX) {
    st.player.radarZoom += 1
  }
  if (keys.zoom_out !== undefined && st.player.radarZoom > RADAR_ZOOM_MIN) {
    st.player.radarZoom -= 1
  }

  const nextShip = shipStep(st.player, heldShipKeys, mouse)
  // Note: firing & missiles use the rotated camera axes & pre-move position?
  // Wait: in control.c, rotation happens first (L194-208), THEN fire/missile (L247-275) using
  // the NEW camera axes and OLD g_ship_position/g_ship_velocity (before velocity control & move L291-337)!
  const rotatedOri = nextShip.ori
  const preMovePos = cloneVec3(st.player.pos)
  const preMoveVel = cloneVec3(st.player.vel)

  if (st.player.shields > 0) {
    // Guns (control.c L247-264)
    const firePressed = keys.fire !== undefined
    if (firePressed) {
      if (st.player.fireCooldown === 0) {
        // player_fire (shots.c L39-77)
        const freeSlot = st.playerShots.findIndex((s) => s === null)
        if (freeSlot !== -1) {
          const camQ14 = orientationToQ14(rotatedOri)
          const posOff = vec3ToLvec3Shl(camQ14.up, 8)
          const shotPos = lvec3ToVec3(lvec3Add(posOff, vec3ToLvec3(preMovePos)))
          const velOff = vec3ToLvec3Shl(camQ14.fwd, 12)
          const shotVel = lvec3ToVec3(lvec3Add(vec3ToLvec3(preMoveVel), velOff))
          let powered = false
          if (st.player.firePower > 0) {
            st.player.firePower -= 1
            powered = true
          }
          st.playerShots[freeSlot] = {
            pos: shotPos,
            vel: shotVel,
            ori: cloneOrientation(rotatedOri),
            life: PLAYER_SHOT_LIFE,
            powered
          }
          sounds.push(5)
        }
        st.player.fireCooldown = PLAYER_SHOT_COOLDOWN
      } else {
        st.player.fireCooldown -= 1
      }
    }
    if (keys.fire !== 'held') {
      st.player.fireCooldown = 0
    }

    // Missile launch (control.c L268-275, aliens.c L162-212)
    if (keys.missile !== undefined) {
      if (!st.haveTarget) {
        setMessage(MSG_NO_TARGET, 0x10)
      } else if (st.player.missiles > 0) {
        const freeM = st.playerMissiles.findIndex((m) => m === null)
        if (freeM !== -1) {
          st.player.missiles -= 1
          setMessage(MSG_MISSILE_LAUNCHED, 0x10)
          const camQ14 = orientationToQ14(rotatedOri)
          const posOff = vec3ToLvec3Shl(camQ14.up, 8)
          const launchPos = lvec3ToVec3(lvec3Add(vec3ToLvec3(preMovePos), posOff))
          let targetIdx: number | null = null
          for (let i = 0; i < 8; i++) {
            const a = st.aliens[i]
            if (a && a.state !== 'exploding' && a.targeted) {
              targetIdx = i
              break
            }
          }
          st.playerMissiles[freeM] = {
            owner: 'player',
            state: targetIdx !== null ? 'homing' : 'unguided',
            pos: launchPos,
            ori: cloneOrientation(rotatedOri),
            speed: 0x640 / 4,
            maxSpeed: 0x640 / 4,
            accel: 0x64 / 4,
            maxTurn: 0x80,
            pitchRate: 0,
            yawRate: 0,
            rollRate: 0,
            displayExponent: 0,
            target: targetIdx
          }
        }
      }
    }
  }

  // Commit shipStep motion outputs to st.player
  st.player.pos = nextShip.pos
  st.player.vel = nextShip.vel
  st.player.ori = nextShip.ori
  st.player.pitchRate = nextShip.pitchRate
  st.player.yawRate = nextShip.yawRate
  st.player.rollRate = nextShip.rollRate
  st.player.throttle = nextShip.throttle
  st.player.extraThrust = nextShip.extraThrust
  st.player.tumbleRates = nextShip.tumbleRates

  // 4. player_shots_update (shots.c L101-236)
  for (let i = 0; i < 8; i++) {
    const s = st.playerShots[i]
    if (!s) continue

    if (s.explosion !== undefined) {
      s.explosion += 1
      if (s.explosion >= 0) {
        st.playerShots[i] = null
      }
      continue
    }

    const life = s.life ?? 0
    if (life === 0) {
      st.playerShots[i] = null
      continue
    }

    s.life = life - 1
    s.pos = lvec3ToVec3(lvec3Add(vec3ToLvec3(s.vel), vec3ToLvec3(s.pos)))

    let hitSomething = false
    // Aliens
    for (let j = 0; j < 8; j++) {
      const a = st.aliens[j]
      if (a && a.state !== 'exploding' && shotHits(s.pos, s.ori, a.pos, 1)) {
        st.playerShots[i] = { pos: s.pos, vel: s.vel, ori: s.ori, explosion: -8 }
        a.hitPoints -= 1
        if (st.player.firePower > 0) a.hitPoints -= 1
        if (a.hitPoints <= 0) {
          a.state = 'exploding'
          a.displayExponent = 1
          st.player.score = addScore(st.player.score, ALIEN_SCORES[a.kind])
          sounds.push(0)
        }
        hitSomething = true
        break
      }
    }
    if (hitSomething) continue

    // Enemy missiles
    for (let j = 0; j < 4; j++) {
      const m = st.enemyMissiles[j]
      if (m && m.state !== 'exploding' && shotHits(s.pos, s.ori, m.pos, 0)) {
        st.playerShots[i] = { pos: s.pos, vel: s.vel, ori: s.ori, explosion: -8 }
        m.state = 'exploding'
        m.displayExponent = 0
        st.player.score = addScore(st.player.score, 25)
        sounds.push(0)
        hitSomething = true
        break
      }
    }
    if (hitSomething) continue

    // Pods
    for (let j = 0; j < 6; j++) {
      const p = st.pods[j]
      if (p && p.state !== 'exploding' && shotHits(s.pos, s.ori, p.pos, 1)) {
        st.playerShots[i] = { pos: s.pos, vel: s.vel, ori: s.ori, explosion: -8 }
        p.state = 'exploding'
        p.displayExponent = 0
        st.podsLeft -= 1
        sounds.push(0)
        hitSomething = true
        break
      }
    }
    if (hitSomething) continue

    // Own satellite
    if (st.satellite && !st.satellite.exploding && shotHits(s.pos, s.ori, st.satellite.pos, 0)) {
      st.satellite.exploding = true
      st.satellite.displayExponent = 0
      sounds.push(0)
      st.playerShots[i] = { pos: s.pos, vel: s.vel, ori: s.ori, explosion: -8 }
      continue
    }

    // An unpowered shot whose life just reached 0 has state word 0 (free slot).
    // A powered shot keeps state 0x100 ({ life: 0, powered: true }) until next frame.
    if (s.life === 0 && !s.powered) {
      st.playerShots[i] = null
    }
  }

  // 5. alien_spawn every 64th frame (main.c L417)
  if ((st.frame & 0x3f) === 0) {
    const res = spawnAlien({
      playerPos: st.player.pos,
      playerOri: st.player.ori,
      aliensBusy: st.aliens.map((a) => a !== null),
      alienMax: st.alienMax,
      counts: st.alienCounts,
      spawnDir: st.spawnDir,
      spawnTypeRot: st.spawnTypeRot,
      podsLeft: st.podsLeft,
      pirateMaxSpeed: st.pirateMaxSpeed,
      explosionParticles: st.explosionParticles
    })
    st.alienCounts = res.counts
    st.spawnDir = res.spawnDir
    st.spawnTypeRot = res.spawnTypeRot
    if (res.spawned) {
      const inheritedOri = st.freeAlienOri?.[res.spawned.slot]
      st.aliens[res.spawned.slot] = {
        kind: res.spawned.kind,
        state: res.spawned.state,
        pos: res.spawned.pos,
        ori: inheritedOri ? cloneOrientation(inheritedOri) : identityOrientation(),
        speed: res.spawned.speed,
        maxSpeed: res.spawned.maxSpeed,
        accel: res.spawned.accel,
        maxTurn: res.spawned.maxTurn,
        pitchRate: 0,
        yawRate: 0,
        rollRate: 0,
        displayExponent: res.spawned.displayExponent,
        hitPoints: res.spawned.hitPoints,
        target: null,
        mutantModel: res.spawned.mutantModel,
        targeted: false
      }
    }
  }

  // Helpers for alien firing & missile launch
  const fireAlienShot = (a: AlienState): void => {
    const slot = st.alienShots.findIndex((s) => s === null)
    if (slot === -1) return
    const shot: AlienShot = {
      pos: cloneVec3(a.pos),
      ori: cloneOrientation(a.ori),
      life: 0x18
    }
    st.alienShots[slot] = shot
  }

  const launchEnemyMissile = (a: AlienState, kind: 1 | 2): boolean => {
    const slot = st.enemyMissiles.findIndex((m) => m === null)
    if (slot === -1) return false
    const m: MissileState = {
      owner: kind === 1 ? 'pirate' : 'commander',
      state: 'homing',
      pos: cloneVec3(a.pos),
      ori: cloneOrientation(a.ori),
      speed: 0x640 / 4,
      maxSpeed: 0x640 / 4,
      accel: kind === 1 ? 0 : 0x32 / 4,
      maxTurn: kind === 1 ? 8 : 0x20,
      pitchRate: 0,
      yawRate: 0,
      rollRate: 0,
      displayExponent: 0
    }
    st.enemyMissiles[slot] = m
    setMessage(MSG_MISSILE_DETECTED, 0x10)
    sounds.push(3)
    return true
  }

  // 6. aliens_update (aliens.c L452-530)
  st.haveTarget = false
  for (let i = 0; i < 8; i++) {
    const a = st.aliens[i]
    if (!a) continue

    if (a.state === 'exploding') {
      a.pos = driftBodyForward(a.pos, a.ori, a.speed)
      a.displayExponent += 1
      if (a.displayExponent > 0x40) {
        if (st.freeAlienOri) st.freeAlienOri[i] = cloneOrientation(a.ori)
        st.aliens[i] = null
        st.aliensLeft -= 1
      }
      continue
    }

    a.targeted = false
    let freedThisFrame = false

    if (a.kind === 'pirate') {
      switch (a.state) {
        case 'attack':
          if (steerChase(a, st.player.pos) && a.displayExponent >= 2 && launchEnemyMissile(a, 1)) {
            a.state = 'retreat'
          }
          if (a.displayExponent > 3) a.state = 'retreat'
          break
        case 'retreat':
          steerFlee(a, st.player.pos)
          if (a.displayExponent < 2) {
            const podIdx = st.pods.findIndex((p) => p !== null && p.state === 'idle')
            if (podIdx === -1) {
              a.state = 'attack'
            } else {
              a.target = podIdx
              st.pods[podIdx]!.state = 'claimed'
              st.pods[podIdx]!.claimedBy = i
              a.state = 'approach'
            }
          }
          break
        case 'approach': {
          const tgtPod = a.target !== null ? st.pods[a.target] : null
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
            setMessage(MSG_POD_IN_DANGER, 0x10)
            sounds.push(3)
          }
          break
        }
        case 'turn': {
          const tgtPod = a.target !== null ? st.pods[a.target] : null
          if (!tgtPod || tgtPod.state === 'exploding') {
            a.state = 'attack'
            break
          }
          if (steerTow(a, tgtPod.pos)) a.state = 'escape'
          break
        }
        case 'escape': {
          const tgtPod = a.target !== null ? st.pods[a.target] : null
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
            freedThisFrame = true
            st.aliensLeft -= 1
            if (a.target !== null) st.pods[a.target] = null
            st.podsLeft -= 1
            setMessage(MSG_POD_DESTROYED, 0x10)
          }
          break
        }
      }
    } else if (a.kind === 'fighter') {
      if (a.state === 'attack') {
        if (steerChase(a, st.player.pos) && (st.frame & 3) === 0) fireAlienShot(a)
        if (a.displayExponent >= 4) {
          a.state = 'retreat'
          steerFlee(a, st.player.pos)
          if (a.displayExponent < 2) a.state = 'attack'
        }
      } else if (a.state === 'retreat') {
        steerFlee(a, st.player.pos)
        if (a.displayExponent < 2) a.state = 'attack'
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
        if (steerChase(a, st.player.pos) && (st.frame & 1) !== 0) fireAlienShot(a)
      }
    } else if (a.kind === 'commander') {
      switch (a.state) {
        case 'pick': {
          const podIdx = st.pods.findIndex((p) => p !== null && p.state === 'idle')
          if (podIdx === -1) {
            a.state = 'attack'
          } else {
            a.state = 'approach'
            a.target = podIdx
            st.pods[podIdx]!.state = 'claimed'
            st.pods[podIdx]!.claimedBy = i
          }
          break
        }
        case 'attack':
          if (steerChase(a, st.player.pos)) {
            launchEnemyMissile(a, 2)
            a.state = 'retreat'
          }
          if (a.displayExponent >= 5) a.state = 'retreat'
          break
        case 'retreat':
          steerFlee(a, st.player.pos)
          if (a.displayExponent < 1) a.state = 'pick'
          break
        case 'approach': {
          const tgtPod = a.target !== null ? st.pods[a.target] : null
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
            st.podsLeft -= 1
            setMessage(MSG_POD_DESTROYED, 0x10)
            sounds.push(0)
          }
          break
        }
        case 'mutant':
          a.accel = 0x32 / 4
          if (steerChase(a, st.player.pos)) fireAlienShot(a)
          break
      }
    }

    const mv = moveBody(a, st.player.pos, st.player.ori, 1, st.player.bumpImmunity)
    if (mv.touching && st.player.shields > 0) {
      sounds.push(1)
      st.player.shields -= 1
      flash = 'collision'
      if (st.player.shields <= 0) {
        st.player.shields = 0
        st.player.deathCountdown = 0x40
      } else {
        const bump = playerBump(rng, 0)
        st.player.bumpImmunity = bump.bumpImmunity
        st.player.tumble = bump.tumble
        st.player.tumbleRates = bump.tumbleRates
        st.player.vel = bump.playerVel
        flash = bump.flash
        setMessage(bump.message, bump.messageTimer)
      }
      a.hitPoints -= 1
      if (a.hitPoints === 0) {
        a.state = 'exploding'
        a.displayExponent = 1
      }
    }

    if (isAlienInCrosshair(a.displayExponent, mv.camX, mv.camY, mv.camZ)) {
      st.haveTarget = true
      a.targeted = true
    }

    if (freedThisFrame) {
      if (st.freeAlienOri) st.freeAlienOri[i] = cloneOrientation(a.ori)
      st.aliens[i] = null
    }
  }

  // 7. enemy_missiles_update (missiles.c L23-55)
  for (let i = 0; i < 4; i++) {
    const m = st.enemyMissiles[i]
    if (!m) continue
    if (m.state === 'exploding') {
      m.displayExponent += 1
      if (m.displayExponent > 0x40) st.enemyMissiles[i] = null
      continue
    }
    steerChase(m, st.player.pos)
    moveBody(m, st.player.pos, st.player.ori, 0)
    if (m.displayExponent < 0 && m.owner === 'pirate') {
      st.enemyMissiles[i] = null
    }
    if (m.displayExponent >= 6 && st.player.shields > 0) {
      sounds.push(1)
      st.player.shields -= 1
      flash = 'hit'
      if (st.player.shields <= 0) {
        st.player.shields = 0
        st.player.deathCountdown = 0x40
      }
      m.state = 'exploding'
      m.displayExponent = 0
    }
  }

  // 8. player_missiles_update (missiles.c L73-119)
  for (let i = 0; i < 4; i++) {
    const m = st.playerMissiles[i]
    if (!m) continue

    if (m.state === 'exploding') {
      m.displayExponent += 1
      if (m.displayExponent > 0x40) st.playerMissiles[i] = null
      continue
    }

    if (m.state === 'homing') {
      const tgt = m.target !== null && m.target !== undefined ? st.aliens[m.target] : null
      if (!tgt || tgt.state === 'exploding') {
        m.state = 'unguided'
      } else {
        const e = steerToObject(m, tgt.pos)
        if (e >= 6) {
          tgt.hitPoints -= 0x10
          if (tgt.hitPoints <= 0) {
            tgt.hitPoints = 0
            tgt.state = 'exploding'
            tgt.displayExponent = 1
            st.player.score = addScore(st.player.score, ALIEN_SCORES[tgt.kind])
          }
          m.state = 'exploding'
          m.displayExponent = 1
          sounds.push(0)
          i -= 1 // redo this slot immediately (original quirk: case -1 increments dist_exp 1->2)
          continue
        }
      }
    } else {
      m.yawRate = 0
      m.pitchRate = 0
      if (m.displayExponent < 0) {
        st.playerMissiles[i] = null
      }
    }

    moveBody(m, st.player.pos, st.player.ori, 0)
  }

  // 9. pods_update (pods.c L76-119)
  for (let i = 0; i < 6; i++) {
    const p: PodState | null = st.pods[i] ?? null
    if (!p) continue
    if (p.state === 'exploding') {
      p.displayExponent += 1
      if (p.displayExponent >= 0x40) st.pods[i] = null
      continue
    }
    switch (p.state) {
      case 'idle':
        p.rollRate = 0x20
        p.pitchRate = 0x20
        p.yawRate = 0
        p.speed = 0
        break
      case 'claimed': {
        const captor = p.claimedBy !== null ? st.aliens[p.claimedBy] : null
        if (captor?.state === 'exploding') p.state = 'idle'
        break
      }
      case 'towed': {
        const captor = p.claimedBy !== null ? st.aliens[p.claimedBy] : null
        if (captor?.state === 'exploding') p.state = 'returning'
        const captorPos: Vec3 = captor ? captor.pos : [0, 0, 0]
        const steerHelper = { ...p, maxSpeed: 0, accel: 0 }
        steerToObject(steerHelper, captorPos)
        p.pitchRate = steerHelper.pitchRate
        p.yawRate = steerHelper.yawRate
        p.rollRate = steerHelper.rollRate
        p.speed = captor ? captor.speed : 0
        break
      }
      case 'returning': {
        const steerHelper = { ...p, maxSpeed: 0, accel: 0 }
        const e = steerToPoint(steerHelper, p.home)
        p.pitchRate = steerHelper.pitchRate
        p.yawRate = steerHelper.yawRate
        p.rollRate = steerHelper.rollRate
        p.speed = 200 / 4
        if (e >= 7) {
          p.state = 'idle'
          p.speed = 0
        }
        break
      }
    }
    moveBody(p, st.player.pos, st.player.ori, 1)
  }

  // 10. alien_shots_update (pods.c L160-207)
  for (let i = 0; i < 8; i++) {
    const s = st.alienShots[i]
    if (!s) continue
    s.life -= 1
    const fwdQ14 = orientationToQ14(s.ori).fwd
    const step = vec3ToLvec3Shl(fwdQ14, 12)
    s.pos = lvec3ToVec3(lvec3Add(step, vec3ToLvec3(s.pos)))

    if (st.player.shields > 0 && alienShotHits(s.pos, s.ori, st.player.pos)) {
      sounds.push(1)
      flash = 'hit'
      st.alienShots[i] = null
      st.player.shields -= 1
      if (st.player.shields === 0) {
        st.player.deathCountdown = 0x40
      }
      continue
    }

    if (s.life <= 0) {
      st.alienShots[i] = null
    }
  }

  // 11. satellite_spawn every 128th frame (main.c L427)
  if ((st.frame & 0x7f) === 0) {
    const res = spawnSatellite(st.satelliteCounter, rng, st.satellite !== null)
    st.satelliteCounter = res.counter
    if (res.satellite) {
      const satOri = st.freeSatelliteOri
        ? cloneOrientation(st.freeSatelliteOri)
        : identityOrientation()
      const sat: SatelliteState = {
        kind: res.satellite.kind,
        exploding: false,
        pos: res.satellite.pos,
        ori: satOri,
        displayExponent: 0
      }
      st.satellite = sat
    }
  }

  // 12. satellite_update (satellite.c L196-217)
  if (st.satellite) {
    const sat = st.satellite
    if (!sat.exploding) {
      const q = orientationToQ14(sat.ori)
      const nextFwd = vec3RotateQ14(q.fwd, q.right, 0x20)
      const nextRight = vec3CrossQ14(q.up, nextFwd)
      sat.ori = q14ToOrientation({ fwd: nextFwd, right: nextRight, up: q.up })

      const vis = computeBodyVisibility(
        st.player.pos,
        st.player.ori,
        sat.pos,
        0,
        st.player.bumpImmunity
      )
      sat.displayExponent = vis.displayExponent
      let removed = false
      if (sat.displayExponent < -1) {
        removed = true
      }
      if (vis.touching) {
        switch (sat.kind) {
          case 1:
            st.player.shields = Math.min(st.player.shields + 8, 0x20)
            setMessage(MSG_EXTRA_SHIELDS, 0x20)
            break
          case 2:
            st.player.missiles = Math.min(st.player.missiles + 3, 0x20)
            setMessage(MSG_MISSILES, 0x20)
            break
          case 3:
            st.player.extraThrust = Math.min(st.player.extraThrust + 0x400, 0x1000)
            setMessage(MSG_EXTRA_THRUST, 0x20)
            break
          case 4:
            st.player.firePower = Math.min(st.player.firePower + 0x40, 0x100)
            setMessage(MSG_EXTRA_FIREPOWER, 0x20)
            break
        }
        sounds.push(2)
        removed = true
      }
      if (removed) {
        st.freeSatelliteOri = cloneOrientation(sat.ori)
        st.satellite = null
      }
    } else {
      sat.displayExponent += 1
      if (sat.displayExponent > 0x40) {
        st.freeSatelliteOri = cloneOrientation(sat.ori)
        st.satellite = null
      }
    }
  }

  // 13. End-of-frame HUD message timer / dead screen check (main.c L434-449)
  let deadScreen = false
  if (st.player.shields > 0) {
    if (st.messageTimer > 0) st.messageTimer -= 1
  } else {
    deadScreen = true
  }

  return {
    state: st,
    message,
    flash,
    sounds,
    randUsed: rng.drawCount - randStart,
    loopExit: null,
    deadScreen
  }
}
