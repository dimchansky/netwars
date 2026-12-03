/**
 * Original NetWars 2.06 simulation constants (in original units).
 * Sources: docs/how-netwars-works (ch03-ch09, ch14-ch17, appendix) and src/*.c.
 */

import type { Orientation, Vec3 } from './types'

export const SINGLE_PLAYER_HZ = 1_193_182 / 65_536 // 18.206507... Hz
export const MULTIPLAYER_DEFAULT_HZ = 70
export const MAX_CATCHUP_STEPS = 5

// Fixed-point & screen geometry constants
export const Q14_ONE = 16384
export const LVEC_SCALE = 65536
export const ANGLE_STEPS = 2048
export const ANGLE_MASK = 2047

export const SCREEN_ORIGIN_X = 320
export const SCREEN_ORIGIN_Y = 175

// Radar center relative to screen center (g_radar_cx = 232, g_radar_cy = 110 -> screen (552, 285))
export const RADAR_CX_REL = 232
export const RADAR_CY_REL = 110
export const RADAR_ZOOM_MIN = -6
export const RADAR_ZOOM_MAX = 2
export const RADAR_ZOOM_DEFAULT = -1

// Radar blip palette indices (normal color mode, g_colors)
export const COL_ALIEN = 10
export const COL_ENEMY_MISSILE = 14
export const COL_SATELLITE = 15
export const COL_POD = 13

// Player flight constants
export const THROTTLE_STEP = 8
export const THROTTLE_MIN = -112
export const THROTTLE_MAX = 144
export const THROTTLE_EXTRA_MAX = 288

export const KEY_TURN_STEP = 2
export const KEY_TURN_MAX = 24

export const VEL_CORR_NORMAL = 8
export const VEL_CORR_EXTRA = 16

export const SHIELD_MAX = 32
export const SHIELD_DEFAULT_SP = 32

// Shots & missiles
export const PLAYER_SHOT_SPEED = 1024
export const PLAYER_SHOT_LIFE = 24
export const PLAYER_SHOT_COOLDOWN = 2 // 2 cooldown frames between shots -> fires every 3rd frame while held
export const ALIEN_SHOT_SPEED = 1024
export const ALIEN_SHOT_LIFE = 24

export const MAX_ALIENS = 8
export const MAX_PODS = 6
export const MAX_PLAYER_SHOTS = 8
export const MAX_ALIEN_SHOTS = 8
export const MAX_PLAYER_MISSILES = 4
export const MAX_ENEMY_MISSILES = 4

export const POD_MAX_TURN = 128

// Messages (exact strings from src/msgtable.asm)
export const MSG_COLLISION = 'COLLISION'
export const MSG_MISSILE_LAUNCHED = 'Missile Launched'
export const MSG_MISSILE_DETECTED = 'WARNING: MISSILE LAUNCH DETECTED'
export const MSG_NO_TARGET = 'No Target'
export const MSG_POD_IN_DANGER = 'WARNING: POD IN DANGER'
export const MSG_POD_DESTROYED = 'POD DESTROYED'
export const MSG_CLOAK_DESTROYED = 'Cloak Destroyed!'
export const MSG_SHIELDS_RESTORED = 'SHIELDS RESTORED'
export const MSG_EXTRA_SHIELDS = 'EXTRA SHIELDS'
export const MSG_MISSILES = 'MISSILES'
export const MSG_EXTRA_THRUST = 'EXTRA THRUST'
export const MSG_EXTRA_FIREPOWER = 'EXTRA FIRE POWER'
export const MSG_CLOAK_READY = 'CLOAK READY'

export const ALIEN_SCORES: Record<'pirate' | 'fighter' | 'guardian' | 'commander', number> = {
  pirate: 100,
  fighter: 150,
  guardian: 200,
  commander: 400
}

export function addScore(current: number, points: number): number {
  let next = current + points
  if (next > 1_000_000) {
    next -= 1_000_000
  }
  return next
}

// Per-slot bump velocity presets (0x40 = 64 world units/frame along +z, -z, +y, -y)
export const VEL_PRESETS: readonly Vec3[] = [
  [0, 0, 64],
  [0, 0, -64],
  [0, 64, 0],
  [0, -64, 0]
]

export function identityOrientation(): Orientation {
  return {
    fwd: [0, 0, 1],
    right: [1, 0, 0],
    up: [0, 1, 0]
  }
}

export function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]]
}

export function cloneOrientation(o: Orientation): Orientation {
  return {
    fwd: [o.fwd[0], o.fwd[1], o.fwd[2]],
    right: [o.right[0], o.right[1], o.right[2]],
    up: [o.up[0], o.up[1], o.up[2]]
  }
}
