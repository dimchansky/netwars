import { describe, expect, it } from 'vitest'
import { runSoundSequence, type SoundSequenceStep } from '../../src/audio/sequencer'
import { fighterStep, spawnAlien, stepAlien } from '../../src/core/aliens'
import {
  alienShotHits,
  computeMissileLock,
  shotHits,
  stepMissile,
  type MissileLockAlienInput
} from '../../src/core/combat'
import { distanceExponent } from '../../src/core/math'
import { applyPeerEvents } from '../../src/core/peer'
import { shipStep } from '../../src/core/player'
import { computeRadarBlip } from '../../src/core/radar'
import { SequenceRng } from '../../src/core/rng'
import { stepSinglePlayer } from '../../src/core/step'
import type {
  AlienKind,
  AlienStateName,
  FrameKeyMap,
  MissileOwner,
  MissileStateName,
  Orientation,
  PeerHitReport,
  PodStateName,
  RadarObjectKind,
  ShipKeyName,
  SinglePlayerWorldState,
  Vec3
} from '../../src/core/types'
import { setupLevel, spawnSatellite, stepPod, stepSatellite } from '../../src/core/world'

import alienShotHitsFixture from './fixtures/alien_shot_hits.json'
import alienSpawnFixture from './fixtures/alien_spawn.json'
import alienStepFixture from './fixtures/alien_step.json'
import applyPeerEventsFixture from './fixtures/apply_peer_events.json'
import distanceExponentFixture from './fixtures/distance_exponent.json'
import fighterStepFixture from './fixtures/fighter_step.json'
import frameStepFixture from './fixtures/frame_step.json'
import levelSetupFixture from './fixtures/level_setup.json'
import missileLockFixture from './fixtures/missile_lock.json'
import missileStepFixture from './fixtures/missile_step.json'
import podStepFixture from './fixtures/pod_step.json'
import radarBlipFixture from './fixtures/radar_blip.json'
import satelliteSpawnFixture from './fixtures/satellite_spawn.json'
import satelliteStepFixture from './fixtures/satellite_step.json'
import shipStepFixture from './fixtures/ship_step.json'
import shotHitsFixture from './fixtures/shot_hits.json'
import soundSequenceFixture from './fixtures/sound_sequence.json'

// Exact tolerances from netwars-reconstruction/tools/doccheck/compare.py
const TOL_AXIS = 0.01
const TOL_POS = 1.0
const TOL_VEL = 0.05
const TOL_SPEED = 0.01
const TOL_PX = 1.5

const POS_KEYS = new Set(['pos', 'home', 'player_pos'])
const VEL_KEYS = new Set(['vel', 'player_vel'])
const SPEED_KEYS = new Set(['speed', 'accel', 'max_speed', 'pirate_max_speed'])
const PX_KEYS = new Set(['blip', 'stalk'])

interface OracleCase<TArgs = unknown[], TExpected = unknown> {
  tag: string
  args: TArgs
  expected: TExpected
}

interface OracleFixture<TArgs = unknown[], TExpected = unknown> {
  seed: number
  function: string
  count: number
  cases: OracleCase<TArgs, TExpected>[]
}

function maxVecErr(a: unknown, b: unknown): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return Number.POSITIVE_INFINITY
  }
  let maxErr = 0
  for (let i = 0; i < a.length; i++) {
    const av = a[i]
    const bv = b[i]
    if (Array.isArray(av) && Array.isArray(bv)) {
      maxErr = Math.max(maxErr, maxVecErr(av, bv))
    } else if (typeof av === 'number' && typeof bv === 'number') {
      maxErr = Math.max(maxErr, Math.abs(av - bv))
    } else {
      return Number.POSITIVE_INFINITY
    }
  }
  return maxErr
}

function assertWalkEqual(actual: unknown, expected: unknown, path = 'root', keyName = ''): void {
  if (expected === null || expected === undefined) {
    expect(actual, `${path}`).toBe(expected)
    return
  }

  if (keyName === 'ori' && typeof expected === 'object' && !Array.isArray(expected)) {
    const expOri = expected as Record<string, unknown>
    const actOri = actual as Record<string, unknown>
    expect(actOri, `${path} should be orientation object`).toBeTruthy()
    for (const axis of ['fwd', 'right', 'up']) {
      const err = maxVecErr(actOri[axis], expOri[axis])
      expect(err, `${path}.${axis} err=${err}`).toBeLessThanOrEqual(TOL_AXIS)
    }
    return
  }

  if (POS_KEYS.has(keyName)) {
    const err = maxVecErr(actual, expected)
    expect(err, `${path} pos err=${err}`).toBeLessThanOrEqual(TOL_POS)
    return
  }

  if (VEL_KEYS.has(keyName)) {
    const err = maxVecErr(actual, expected)
    expect(err, `${path} vel err=${err}`).toBeLessThanOrEqual(TOL_VEL)
    return
  }

  if (SPEED_KEYS.has(keyName) && typeof expected === 'number') {
    expect(typeof actual, `${path} should be number`).toBe('number')
    expect(Math.abs((actual as number) - expected), `${path} speed err`).toBeLessThanOrEqual(
      TOL_SPEED
    )
    return
  }

  if (PX_KEYS.has(keyName)) {
    const err = maxVecErr(actual, expected)
    expect(err, `${path} px err=${err}`).toBeLessThanOrEqual(TOL_PX)
    return
  }

  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), `${path} should be array`).toBe(true)
    const actArr = actual as unknown[]
    expect(actArr.length, `${path} length`).toBe(expected.length)
    for (let i = 0; i < expected.length; i++) {
      assertWalkEqual(actArr[i], expected[i], `${path}[${i}]`, '')
    }
    return
  }

  if (typeof expected === 'object') {
    expect(typeof actual === 'object' && actual !== null && !Array.isArray(actual), `${path}`).toBe(
      true
    )
    const expObj = expected as Record<string, unknown>
    const actObj = actual as Record<string, unknown>
    for (const key of Object.keys(expObj)) {
      assertWalkEqual(actObj[key], expObj[key], `${path}.${key}`, key)
    }
    return
  }

  expect(actual, `${path}`).toBe(expected)
}

describe('Oracle parity — Step 1C foundation modules', () => {
  it('distance_exponent matches 100% of oracle cases', () => {
    const fixture = distanceExponentFixture as unknown as OracleFixture<
      [number, number, number, number],
      number
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [dx, dy, dz, start] = c.args
      expect(distanceExponent(dx, dy, dz, start), `case #${i} (${c.tag})`).toBe(c.expected)
    }
  })

  it('radar_blip matches 100% of oracle cases', () => {
    const fixture = radarBlipFixture as unknown as OracleFixture<
      [Vec3, Orientation, Vec3, RadarObjectKind, number],
      Record<string, unknown> | null
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [camPos, camOri, objPos, kind, zoom] = c.args
      assertWalkEqual(
        computeRadarBlip(camPos, camOri, objPos, kind, zoom),
        c.expected,
        `radar_blip[${i}]`
      )
    }
  })

  it('apply_peer_events matches 100% of oracle cases', () => {
    interface RawPeerMe {
      slot: number
      shields: number
      cloak_time: number
      spectator: boolean
      death_countdown: number
      killer: number | null
      status_out: number
    }
    const fixture = applyPeerEventsFixture as unknown as OracleFixture<
      [RawPeerMe, PeerHitReport[]],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rawMe, events] = c.args
      const out = applyPeerEvents(
        {
          slot: rawMe.slot,
          shields: rawMe.shields,
          cloakTime: rawMe.cloak_time,
          spectator: rawMe.spectator,
          deathCountdown: rawMe.death_countdown,
          killer: rawMe.killer,
          statusOut: rawMe.status_out
        },
        events
      )
      assertWalkEqual(
        {
          slot: out.slot,
          spectator: out.spectator,
          shields: out.shields,
          cloak_time: out.cloakTime,
          death_countdown: out.deathCountdown,
          killer: out.killer,
          status_out: out.statusOut,
          flash: out.flash
        },
        c.expected,
        `apply_peer_events[${i}]`
      )
    }
  })
})

describe('Oracle parity — Step 1D player & combat modules', () => {
  it('ship_step matches 100% of oracle cases', () => {
    interface RawShip {
      pos: Vec3
      vel: Vec3
      ori: Orientation
      pitch_rate: number
      yaw_rate: number
      roll_rate: number
      throttle: number
      extra_thrust: number
      tumble: number
      tumble_rates: [number, number, number]
      shields: number
    }
    const fixture = shipStepFixture as unknown as OracleFixture<
      [RawShip, ShipKeyName[]],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [raw, keys] = c.args
      const out = shipStep(
        {
          pos: raw.pos,
          vel: raw.vel,
          ori: raw.ori,
          pitchRate: raw.pitch_rate,
          yawRate: raw.yaw_rate,
          rollRate: raw.roll_rate,
          throttle: raw.throttle,
          extraThrust: raw.extra_thrust,
          tumble: raw.tumble,
          tumbleRates: raw.tumble_rates,
          shields: raw.shields
        },
        new Set(keys)
      )
      assertWalkEqual(
        {
          pitch_rate: out.pitchRate,
          yaw_rate: out.yawRate,
          roll_rate: out.rollRate,
          throttle: out.throttle,
          extra_thrust: out.extraThrust,
          tumble: out.tumble,
          tumble_rates: out.tumbleRates,
          shields: out.shields,
          pos: out.pos,
          vel: out.vel,
          ori: out.ori
        },
        c.expected,
        `ship_step[${i}]`
      )
    }
  })

  it('shot_hits matches 100% of oracle cases', () => {
    const fixture = shotHitsFixture as unknown as OracleFixture<
      [Vec3, Orientation, Vec3, number],
      boolean
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [shotPos, shotOri, targetPos, targetScale] = c.args
      expect(shotHits(shotPos, shotOri, targetPos, targetScale), `shot_hits[${i}]`).toBe(c.expected)
    }
  })

  it('alien_shot_hits matches 100% of oracle cases', () => {
    const fixture = alienShotHitsFixture as unknown as OracleFixture<
      [Vec3, Orientation, Vec3],
      boolean
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [shotPos, shotOri, playerPos] = c.args
      expect(alienShotHits(shotPos, shotOri, playerPos), `alien_shot_hits[${i}]`).toBe(c.expected)
    }
  })

  it('missile_lock matches 100% of oracle cases', () => {
    const fixture = missileLockFixture as unknown as OracleFixture<
      [Vec3, Orientation, (MissileLockAlienInput | null)[], number, boolean[]],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [camPos, camOri, aliens, missiles, missilesBusy] = c.args
      const out = computeMissileLock(camPos, camOri, aliens, missiles, missilesBusy)
      assertWalkEqual(
        {
          targeted: out.targeted,
          have_target: out.haveTarget,
          fired: out.fired,
          homing_on: out.homingOn,
          missile: out.missile,
          missiles: out.missiles,
          message: out.message
        },
        c.expected,
        `missile_lock[${i}]`
      )
    }
  })

  it('missile_step matches 100% of oracle cases', () => {
    interface RawMissile {
      owner: MissileOwner
      state: MissileStateName
      pos: Vec3
      ori: Orientation
      speed: number
      pitch_rate: number
      yaw_rate: number
      roll_rate: number
      display_exponent: number
      max_speed: number
      accel: number
      max_turn: number
    }
    interface RawWorld {
      player_pos: Vec3
      player_ori: Orientation
      shields: number
      score: number
      target?: {
        kind: AlienKind
        pos: Vec3
        hit_points: number
        exploding: boolean
        exists: boolean
        mutant_model: boolean
      }
    }
    const fixture = missileStepFixture as unknown as OracleFixture<
      [RawMissile, RawWorld],
      [Record<string, unknown>, Record<string, unknown>]
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rm, rw] = c.args
      const out = stepMissile(
        {
          owner: rm.owner,
          state: rm.state,
          pos: rm.pos,
          ori: rm.ori,
          speed: rm.speed,
          pitchRate: rm.pitch_rate,
          yawRate: rm.yaw_rate,
          rollRate: rm.roll_rate,
          displayExponent: rm.display_exponent,
          maxSpeed: rm.max_speed,
          accel: rm.accel,
          maxTurn: rm.max_turn
        },
        {
          playerPos: rw.player_pos,
          playerOri: rw.player_ori,
          shields: rw.shields,
          score: rw.score,
          target: rw.target
            ? {
                kind: rw.target.kind,
                pos: rw.target.pos,
                hitPoints: rw.target.hit_points,
                exploding: rw.target.exploding,
                exists: rw.target.exists,
                mutantModel: rw.target.mutant_model
              }
            : null
        }
      )

      const mappedM = {
        owner: out.missile.owner,
        pos: out.missile.pos,
        ori: out.missile.ori,
        speed: out.missile.speed,
        pitch_rate: out.missile.pitchRate,
        yaw_rate: out.missile.yawRate,
        roll_rate: out.missile.rollRate,
        display_exponent: out.missile.displayExponent,
        max_speed: out.missile.maxSpeed,
        accel: out.missile.accel,
        max_turn: out.missile.maxTurn,
        state: out.missile.state,
        exists: out.missile.exists
      }
      const mappedW: Record<string, unknown> = {
        shields: out.world.shields,
        death_countdown: out.world.deathCountdown,
        flash: out.world.flash,
        sounds: out.world.sounds,
        score: out.world.score
      }
      if (out.world.target) {
        mappedW.target = {
          exists: out.world.target.exists,
          exploding: out.world.target.exploding,
          hit_points: out.world.target.hitPoints,
          display_exponent: out.world.target.displayExponent
        }
      }
      assertWalkEqual([mappedM, mappedW], c.expected, `missile_step[${i}]`)
    }
  })
})

describe('Oracle parity — Step 1E aliens & world modules', () => {
  it('fighter_step matches 100% of oracle cases', () => {
    interface RawFighter {
      pos: Vec3
      ori: Orientation
      speed: number
      state: 'attack' | 'retreat'
      pitch_rate: number
      yaw_rate: number
      roll_rate: number
      display_exponent: number
      max_turn: number
    }
    const fixture = fighterStepFixture as unknown as OracleFixture<
      [RawFighter, Vec3, number],
      [Record<string, unknown>, boolean]
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rf, playerPos, frame] = c.args
      const [outA, fired] = fighterStep(
        {
          pos: rf.pos,
          ori: rf.ori,
          speed: rf.speed,
          state: rf.state,
          pitchRate: rf.pitch_rate,
          yawRate: rf.yaw_rate,
          rollRate: rf.roll_rate,
          displayExponent: rf.display_exponent,
          maxTurn: rf.max_turn
        },
        playerPos,
        frame
      )
      assertWalkEqual(
        [
          {
            ...rf,
            pos: outA.pos,
            ori: outA.ori,
            speed: outA.speed,
            state: outA.state,
            pitch_rate: outA.pitchRate,
            yaw_rate: outA.yawRate,
            roll_rate: outA.rollRate
          },
          fired
        ],
        c.expected,
        `fighter_step[${i}]`
      )
    }
  })

  it('alien_step matches 100% of oracle cases', () => {
    interface RawAlien {
      kind: AlienKind
      state: AlienStateName
      pos: Vec3
      ori: Orientation
      speed: number
      pitch_rate: number
      yaw_rate: number
      roll_rate: number
      display_exponent: number
      max_speed: number
      accel: number
      max_turn: number
      hit_points: number
      target: number | null
      mutant_model: boolean
    }
    interface RawWorld {
      player_pos: Vec3
      player_ori: Orientation
      player_vel: Vec3
      shields: number
      bump_immunity: number
      frame: number
      pods: Array<{ exists: boolean; state: PodStateName; pos: Vec3 }>
      enemy_missiles_busy: boolean[]
      alien_shots_busy: boolean[]
      aliens_left: number
      pods_left: number
      rand: number[]
    }
    const fixture = alienStepFixture as unknown as OracleFixture<
      [RawAlien, RawWorld],
      [Record<string, unknown>, Record<string, unknown>]
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [ra, rw] = c.args
      const out = stepAlien(
        {
          kind: ra.kind,
          state: ra.state,
          pos: ra.pos,
          ori: ra.ori,
          speed: ra.speed,
          pitchRate: ra.pitch_rate,
          yawRate: ra.yaw_rate,
          rollRate: ra.roll_rate,
          displayExponent: ra.display_exponent,
          maxSpeed: ra.max_speed,
          accel: ra.accel,
          maxTurn: ra.max_turn,
          hitPoints: ra.hit_points,
          target: ra.target,
          mutantModel: ra.mutant_model
        },
        {
          playerPos: rw.player_pos,
          playerOri: rw.player_ori,
          playerVel: rw.player_vel,
          shields: rw.shields,
          bumpImmunity: rw.bump_immunity,
          frame: rw.frame,
          pods: rw.pods,
          enemyMissilesBusy: rw.enemy_missiles_busy,
          alienShotsBusy: rw.alien_shots_busy,
          aliensLeft: rw.aliens_left,
          podsLeft: rw.pods_left,
          rng: new SequenceRng(rw.rand)
        }
      )
      assertWalkEqual(
        [
          {
            kind: out.alien.kind,
            state: out.alien.state,
            pos: out.alien.pos,
            ori: out.alien.ori,
            speed: out.alien.speed,
            pitch_rate: out.alien.pitchRate,
            yaw_rate: out.alien.yawRate,
            roll_rate: out.alien.rollRate,
            display_exponent: out.alien.displayExponent,
            max_speed: out.alien.maxSpeed,
            accel: out.alien.accel,
            max_turn: out.alien.maxTurn,
            hit_points: out.alien.hitPoints,
            target: out.alien.target,
            mutant_model: out.alien.mutantModel,
            exists: out.alien.exists
          },
          {
            shields: out.world.shields,
            bump_immunity: out.world.bumpImmunity,
            death_countdown: out.world.deathCountdown,
            tumble: out.world.tumble,
            tumble_rates: out.world.tumbleRates,
            player_vel: out.world.playerVel,
            flash: out.world.flash,
            message: out.world.message,
            sounds: out.world.sounds,
            targeted: out.world.targeted,
            have_target: out.world.haveTarget,
            shots_fired: out.world.shotsFired,
            missile_launched: out.world.missileLaunched,
            pods: out.world.pods,
            aliens_left: out.world.aliensLeft,
            pods_left: out.world.podsLeft
          }
        ],
        c.expected,
        `alien_step[${i}]`
      )
    }
  })

  it('pod_step matches 100% of oracle cases', () => {
    interface RawPod {
      pos: Vec3
      ori: Orientation
      speed: number
      pitch_rate: number
      yaw_rate: number
      roll_rate: number
      display_exponent: number
      state: PodStateName
      home: Vec3
      max_turn: number
    }
    const fixture = podStepFixture as unknown as OracleFixture<
      [RawPod, { pos: Vec3; speed: number; exploding: boolean } | null, Vec3, Orientation],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rp, captor, playerPos, playerOri] = c.args
      const out = stepPod(
        {
          pos: rp.pos,
          ori: rp.ori,
          speed: rp.speed,
          pitchRate: rp.pitch_rate,
          yawRate: rp.yaw_rate,
          rollRate: rp.roll_rate,
          displayExponent: rp.display_exponent,
          state: rp.state,
          home: rp.home,
          maxTurn: rp.max_turn,
          claimedBy: null
        },
        captor,
        playerPos,
        playerOri
      )
      assertWalkEqual(
        {
          pos: out.pos,
          ori: out.ori,
          speed: out.speed,
          pitch_rate: out.pitchRate,
          yaw_rate: out.yawRate,
          roll_rate: out.rollRate,
          display_exponent: out.displayExponent,
          state: out.state,
          exists: out.exists
        },
        c.expected,
        `pod_step[${i}]`
      )
    }
  })

  it('satellite_step matches 100% of oracle cases', () => {
    interface RawSat {
      kind: number
      exploding: boolean
      pos: Vec3
      ori: Orientation
      display_exponent: number
    }
    interface RawSatWorld {
      player_pos: Vec3
      player_ori: Orientation
      bump_immunity: number
      shields: number
      missiles: number
      extra_thrust: number
      fire_power: number
    }
    const fixture = satelliteStepFixture as unknown as OracleFixture<
      [RawSat, RawSatWorld],
      [Record<string, unknown>, Record<string, unknown>]
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rs, rw] = c.args
      const out = stepSatellite(
        {
          kind: rs.kind,
          exploding: rs.exploding,
          pos: rs.pos,
          ori: rs.ori,
          displayExponent: rs.display_exponent
        },
        {
          playerPos: rw.player_pos,
          playerOri: rw.player_ori,
          bumpImmunity: rw.bump_immunity,
          shields: rw.shields,
          missiles: rw.missiles,
          extraThrust: rw.extra_thrust,
          firePower: rw.fire_power
        }
      )
      assertWalkEqual(
        [
          {
            exists: out.satellite.exists,
            exploding: out.satellite.exploding,
            ori: out.satellite.ori,
            display_exponent: out.satellite.displayExponent
          },
          {
            shields: out.world.shields,
            missiles: out.world.missiles,
            extra_thrust: out.world.extraThrust,
            fire_power: out.world.firePower,
            message: out.world.message,
            sounds: out.world.sounds
          }
        ],
        c.expected,
        `satellite_step[${i}]`
      )
    }
  })

  it('satellite_spawn matches 100% of oracle cases', () => {
    const fixture = satelliteSpawnFixture as unknown as OracleFixture<
      [number, number[], boolean],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [counter, rand, exists] = c.args
      const out = spawnSatellite(counter, new SequenceRng(rand), exists)
      assertWalkEqual(out, c.expected, `satellite_spawn[${i}]`)
    }
  })

  it('level_setup matches 100% of oracle cases', () => {
    const fixture = levelSetupFixture as unknown as OracleFixture<
      [number, Array<{ exists: boolean; exploding: boolean }>, number, boolean],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [level, pods, podsLeft, linesMode] = c.args
      const out = setupLevel(level, pods, podsLeft, linesMode)
      assertWalkEqual(
        {
          alien_max: out.alienMax,
          counts: out.counts,
          aliens_left: out.aliensLeft,
          types: {
            pirate: {
              hit_points: out.types.pirate.hitPoints,
              max_speed: out.types.pirate.maxSpeed,
              max_turn: out.types.pirate.maxTurn,
              points: out.types.pirate.points
            },
            fighter: {
              hit_points: out.types.fighter.hitPoints,
              max_speed: out.types.fighter.maxSpeed,
              max_turn: out.types.fighter.maxTurn,
              points: out.types.fighter.points
            },
            guardian: {
              hit_points: out.types.guardian.hitPoints,
              max_speed: out.types.guardian.maxSpeed,
              max_turn: out.types.guardian.maxTurn,
              points: out.types.guardian.points
            },
            commander: {
              hit_points: out.types.commander.hitPoints,
              max_speed: out.types.commander.maxSpeed,
              max_turn: out.types.commander.maxTurn,
              points: out.types.commander.points
            }
          },
          pods: out.pods,
          pods_left: out.podsLeft,
          explosion_particles: out.explosionParticles,
          spawn_dir: out.spawnDir,
          spawn_type_rot: out.spawnTypeRot
        },
        c.expected,
        `level_setup[${i}]`
      )
    }
  })

  it('alien_spawn matches 100% of oracle cases', () => {
    interface RawSpawnIn {
      player_pos: Vec3
      player_ori: Orientation
      aliens_busy: boolean[]
      alien_max: number
      counts: [number, number, number, number]
      spawn_dir: number
      spawn_type_rot: number
      pods_left: number
      pirate_max_speed: number
      explosion_particles: number
    }
    const fixture = alienSpawnFixture as unknown as OracleFixture<
      [RawSpawnIn],
      Record<string, unknown>
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rw] = c.args
      const out = spawnAlien({
        playerPos: rw.player_pos,
        playerOri: rw.player_ori,
        aliensBusy: rw.aliens_busy,
        alienMax: rw.alien_max,
        counts: rw.counts,
        spawnDir: rw.spawn_dir,
        spawnTypeRot: rw.spawn_type_rot,
        podsLeft: rw.pods_left,
        pirateMaxSpeed: rw.pirate_max_speed,
        explosionParticles: rw.explosion_particles
      })
      assertWalkEqual(
        {
          spawned: out.spawned
            ? {
                slot: out.spawned.slot,
                kind: out.spawned.kind,
                state: out.spawned.state,
                mutant_model: out.spawned.mutantModel,
                pos: out.spawned.pos,
                speed: out.spawned.speed,
                max_speed: out.spawned.maxSpeed,
                accel: out.spawned.accel,
                max_turn: out.spawned.maxTurn,
                hit_points: out.spawned.hitPoints,
                display_exponent: out.spawned.displayExponent
              }
            : null,
          counts: out.counts,
          spawn_dir: out.spawnDir,
          spawn_type_rot: out.spawnTypeRot
        },
        c.expected,
        `alien_spawn[${i}]`
      )
    }
  })
})

describe('Oracle parity — Step 1F full frame loop', () => {
  it('frame_step matches 100% of stratified oracle cases', () => {
    interface RawFrameState {
      player: {
        pos: Vec3
        vel: Vec3
        ori: Orientation
        pitch_rate: number
        yaw_rate: number
        roll_rate: number
        throttle: number
        extra_thrust: number
        tumble: number
        tumble_rates: [number, number, number]
        shields: number
        missiles: number
        fire_power: number
        fire_cooldown: number
        bump_immunity: number
        death_countdown: number
        score: number
        radar_zoom: number
      }
      aliens: Array<{
        kind: AlienKind
        state: AlienStateName
        pos: Vec3
        ori: Orientation
        speed: number
        pitch_rate: number
        yaw_rate: number
        roll_rate: number
        display_exponent: number
        max_speed: number
        accel: number
        max_turn: number
        hit_points: number
        target: number | null
        mutant_model: boolean
        targeted?: boolean
      } | null>
      pods: Array<{
        pos: Vec3
        ori: Orientation
        speed: number
        pitch_rate: number
        yaw_rate: number
        roll_rate: number
        display_exponent: number
        state: PodStateName
        home: Vec3
        max_turn: number
        claimed_by: number | null
      } | null>
      enemy_missiles: Array<{
        owner: MissileOwner
        state: MissileStateName
        pos: Vec3
        ori: Orientation
        speed: number
        pitch_rate: number
        yaw_rate: number
        roll_rate: number
        display_exponent: number
        max_speed: number
        accel: number
        max_turn: number
      } | null>
      player_missiles: Array<{
        owner: MissileOwner
        state: MissileStateName
        pos: Vec3
        ori: Orientation
        speed: number
        pitch_rate: number
        yaw_rate: number
        roll_rate: number
        display_exponent: number
        max_speed: number
        accel: number
        max_turn: number
        target: number | null
      } | null>
      player_shots: Array<{
        pos: Vec3
        vel: Vec3
        ori: Orientation
        life?: number
        powered?: boolean
        explosion?: number
      } | null>
      alien_shots: Array<{
        pos: Vec3
        ori: Orientation
        life: number
      } | null>
      satellite: {
        kind: number
        exploding: boolean
        pos: Vec3
        ori: Orientation
        display_exponent: number
      } | null
      frame: number
      aliens_left: number
      pods_left: number
      alien_max: number
      alien_counts: [number, number, number, number]
      pirate_max_speed: number
      spawn_dir: number
      spawn_type_rot: number
      satellite_counter: number
      have_target: boolean
      message_timer: number
      explosion_particles: number
      free_alien_ori?: (Orientation | null)[]
      free_satellite_ori?: Orientation | null
    }

    const fixture = frameStepFixture as unknown as OracleFixture<
      [RawFrameState, FrameKeyMap, number[]],
      Record<string, unknown>
    >

    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [rawSt, keys, rand] = c.args
      const input: SinglePlayerWorldState = {
        player: {
          pos: rawSt.player.pos,
          vel: rawSt.player.vel,
          ori: rawSt.player.ori,
          pitchRate: rawSt.player.pitch_rate,
          yawRate: rawSt.player.yaw_rate,
          rollRate: rawSt.player.roll_rate,
          throttle: rawSt.player.throttle,
          extraThrust: rawSt.player.extra_thrust,
          tumble: rawSt.player.tumble,
          tumbleRates: rawSt.player.tumble_rates,
          shields: rawSt.player.shields,
          missiles: rawSt.player.missiles,
          firePower: rawSt.player.fire_power,
          fireCooldown: rawSt.player.fire_cooldown,
          bumpImmunity: rawSt.player.bump_immunity,
          deathCountdown: rawSt.player.death_countdown,
          score: rawSt.player.score,
          radarZoom: rawSt.player.radar_zoom
        },
        aliens: rawSt.aliens.map((a) =>
          a
            ? {
                kind: a.kind,
                state: a.state,
                pos: a.pos,
                ori: a.ori,
                speed: a.speed,
                pitchRate: a.pitch_rate,
                yawRate: a.yaw_rate,
                rollRate: a.roll_rate,
                displayExponent: a.display_exponent,
                maxSpeed: a.max_speed,
                accel: a.accel,
                maxTurn: a.max_turn,
                hitPoints: a.hit_points,
                target: a.target,
                mutantModel: a.mutant_model,
                targeted: a.targeted ?? false
              }
            : null
        ),
        pods: rawSt.pods.map((p) =>
          p
            ? {
                pos: p.pos,
                ori: p.ori,
                speed: p.speed,
                pitchRate: p.pitch_rate,
                yawRate: p.yaw_rate,
                rollRate: p.roll_rate,
                displayExponent: p.display_exponent,
                state: p.state,
                home: p.home,
                maxTurn: p.max_turn,
                claimedBy: p.claimed_by
              }
            : null
        ),
        enemyMissiles: rawSt.enemy_missiles.map((m) =>
          m
            ? {
                owner: m.owner,
                state: m.state,
                pos: m.pos,
                ori: m.ori,
                speed: m.speed,
                pitchRate: m.pitch_rate,
                yawRate: m.yaw_rate,
                rollRate: m.roll_rate,
                displayExponent: m.display_exponent,
                maxSpeed: m.max_speed,
                accel: m.accel,
                maxTurn: m.max_turn
              }
            : null
        ),
        playerMissiles: rawSt.player_missiles.map((m) =>
          m
            ? {
                owner: m.owner,
                state: m.state,
                pos: m.pos,
                ori: m.ori,
                speed: m.speed,
                pitchRate: m.pitch_rate,
                yawRate: m.yaw_rate,
                rollRate: m.roll_rate,
                displayExponent: m.display_exponent,
                maxSpeed: m.max_speed,
                accel: m.accel,
                maxTurn: m.max_turn,
                target: m.target
              }
            : null
        ),
        playerShots: rawSt.player_shots,
        alienShots: rawSt.alien_shots,
        satellite: rawSt.satellite
          ? {
              kind: rawSt.satellite.kind,
              exploding: rawSt.satellite.exploding,
              pos: rawSt.satellite.pos,
              ori: rawSt.satellite.ori,
              displayExponent: rawSt.satellite.display_exponent
            }
          : null,
        frame: rawSt.frame,
        aliensLeft: rawSt.aliens_left,
        podsLeft: rawSt.pods_left,
        alienMax: rawSt.alien_max,
        alienCounts: rawSt.alien_counts,
        pirateMaxSpeed: rawSt.pirate_max_speed,
        spawnDir: rawSt.spawn_dir,
        spawnTypeRot: rawSt.spawn_type_rot,
        satelliteCounter: rawSt.satellite_counter,
        haveTarget: rawSt.have_target,
        messageTimer: rawSt.message_timer,
        explosionParticles: rawSt.explosion_particles,
        freeAlienOri: rawSt.free_alien_ori,
        freeSatelliteOri: rawSt.free_satellite_ori
      }

      const res = stepSinglePlayer(input, keys, new SequenceRng(rand))
      const out = res.state
      const mapped = {
        player: {
          pos: out.player.pos,
          vel: out.player.vel,
          ori: out.player.ori,
          pitch_rate: out.player.pitchRate,
          yaw_rate: out.player.yawRate,
          roll_rate: out.player.rollRate,
          throttle: out.player.throttle,
          extra_thrust: out.player.extraThrust,
          tumble: out.player.tumble,
          tumble_rates: out.player.tumbleRates,
          shields: out.player.shields,
          missiles: out.player.missiles,
          fire_power: out.player.firePower,
          fire_cooldown: out.player.fireCooldown,
          bump_immunity: out.player.bumpImmunity,
          death_countdown: out.player.deathCountdown,
          score: out.player.score,
          radar_zoom: out.player.radarZoom
        },
        aliens: out.aliens.map((a) =>
          a
            ? {
                kind: a.kind,
                state: a.state,
                pos: a.pos,
                ori: a.ori,
                speed: a.speed,
                pitch_rate: a.pitchRate,
                yaw_rate: a.yawRate,
                roll_rate: a.rollRate,
                display_exponent: a.displayExponent,
                max_speed: a.maxSpeed,
                accel: a.accel,
                max_turn: a.maxTurn,
                hit_points: a.hitPoints,
                target: a.target,
                mutant_model: a.mutantModel,
                targeted: a.targeted ?? false
              }
            : null
        ),
        pods: out.pods.map((p) =>
          p
            ? {
                pos: p.pos,
                ori: p.ori,
                speed: p.speed,
                pitch_rate: p.pitchRate,
                yaw_rate: p.yawRate,
                roll_rate: p.rollRate,
                display_exponent: p.displayExponent,
                state: p.state,
                home: p.home,
                max_turn: p.maxTurn,
                claimed_by: p.claimedBy
              }
            : null
        ),
        enemy_missiles: out.enemyMissiles.map((m) =>
          m
            ? {
                owner: m.owner,
                state: m.state,
                pos: m.pos,
                ori: m.ori,
                speed: m.speed,
                pitch_rate: m.pitchRate,
                yaw_rate: m.yawRate,
                roll_rate: m.rollRate,
                display_exponent: m.displayExponent,
                max_speed: m.maxSpeed,
                accel: m.accel,
                max_turn: m.maxTurn
              }
            : null
        ),
        player_missiles: out.playerMissiles.map((m) =>
          m
            ? {
                owner: m.owner,
                state: m.state,
                pos: m.pos,
                ori: m.ori,
                speed: m.speed,
                pitch_rate: m.pitchRate,
                yaw_rate: m.yawRate,
                roll_rate: m.rollRate,
                display_exponent: m.displayExponent,
                max_speed: m.maxSpeed,
                accel: m.accel,
                max_turn: m.maxTurn,
                target: m.target ?? null
              }
            : null
        ),
        player_shots: out.playerShots,
        alien_shots: out.alienShots,
        satellite: out.satellite
          ? {
              kind: out.satellite.kind,
              exploding: out.satellite.exploding,
              pos: out.satellite.pos,
              ori: out.satellite.ori,
              display_exponent: out.satellite.displayExponent
            }
          : null,
        frame: out.frame,
        aliens_left: out.aliensLeft,
        pods_left: out.podsLeft,
        alien_max: out.alienMax,
        alien_counts: out.alienCounts,
        pirate_max_speed: out.pirateMaxSpeed,
        spawn_dir: out.spawnDir,
        spawn_type_rot: out.spawnTypeRot,
        satellite_counter: out.satelliteCounter,
        have_target: out.haveTarget,
        message_timer: out.messageTimer,
        explosion_particles: out.explosionParticles,
        message: res.message,
        flash: res.flash,
        sounds: res.sounds,
        rand_used: res.randUsed,
        loop_exit: res.loopExit,
        dead_screen: res.deadScreen
      }

      assertWalkEqual(mapped, c.expected, `frame_step[${i}] (${c.tag})`)
    }
  })
})

describe('Oracle parity — Phase 2 audio sequencer', () => {
  it('sound_sequence matches 100% of oracle cases', () => {
    const fixture = soundSequenceFixture as unknown as OracleFixture<
      [SoundSequenceStep[]],
      (number | null)[]
    >
    for (let i = 0; i < fixture.cases.length; i++) {
      const c = fixture.cases[i]!
      const [steps] = c.args
      expect(runSoundSequence(steps), `sound_sequence[${i}]`).toEqual(c.expected)
    }
  })
})
