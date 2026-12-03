/**
 * Low-level NetWars 2.06 fixed-point 3-D math (exact Q14 & 64-bit lvec3 semantics).
 * Source: src/input_math.asm, docs/how-netwars-works/ch03-world.html & ch04-motion.html.
 */

import { ANGLE_MASK, ANGLE_STEPS, LVEC_SCALE, Q14_ONE } from './constants'
import type { Orientation, Vec3 } from './types'

export type Q14Vec3 = [number, number, number]
export type LVec3 = [bigint, bigint, bigint]

// Exact 2048-entry Q14 sine and cosine tables (1.0 = 16384), truncated toward zero (src/data/costab.h).
const SIN_TABLE = new Int16Array(ANGLE_STEPS)
const COS_TABLE = new Int16Array(ANGLE_STEPS)

for (let i = 0; i < ANGLE_STEPS; i++) {
  const rad = (i * 2 * Math.PI) / ANGLE_STEPS
  SIN_TABLE[i] = Math.trunc(Math.sin(rad) * Q14_ONE)
  COS_TABLE[i] = Math.trunc(Math.cos(rad) * Q14_ONE)
}

export function sinQ14(angle: number): number {
  return SIN_TABLE[angle & ANGLE_MASK] ?? 0
}

export function cosQ14(angle: number): number {
  return COS_TABLE[angle & ANGLE_MASK] ?? Q14_ONE
}

/** Wrap a number to signed 16-bit integer (-32768..32767). */
export function toInt16(n: number): number {
  return (n << 16) >> 16
}

/** Wrap a number to signed 32-bit integer. */
export function toInt32(n: number): number {
  return n | 0
}

/** Convert world-unit float to 64-bit raw lvec3 component (1 world unit = 65536). */
export function toRaw64(x: number): bigint {
  return BigInt(Math.round(x * LVEC_SCALE))
}

/** Convert 64-bit raw lvec3 component back to world-unit float. */
export function fromRaw64(v: bigint): number {
  return Number(v) / LVEC_SCALE
}

export function vec3ToLvec3(v: Vec3): LVec3 {
  return [toRaw64(v[0]), toRaw64(v[1]), toRaw64(v[2])]
}

export function lvec3ToVec3(v: LVec3): Vec3 {
  return [fromRaw64(v[0]), fromRaw64(v[1]), fromRaw64(v[2])]
}

/** Convert unit-vector float to Q14 int16 (1.0 = 16384). */
export function toQ14(x: number): number {
  return toInt16(Math.round(x * Q14_ONE))
}

export function vec3ToQ14(v: Vec3): Q14Vec3 {
  return [toQ14(v[0]), toQ14(v[1]), toQ14(v[2])]
}

export function q14ToVec3(v: Q14Vec3): Vec3 {
  return [v[0] / Q14_ONE, v[1] / Q14_ONE, v[2] / Q14_ONE]
}

export function lvec3Sub(a: LVec3, b: LVec3): LVec3 {
  return [
    BigInt.asIntN(64, a[0] - b[0]),
    BigInt.asIntN(64, a[1] - b[1]),
    BigInt.asIntN(64, a[2] - b[2])
  ]
}

export function lvec3Add(a: LVec3, b: LVec3): LVec3 {
  return [
    BigInt.asIntN(64, a[0] + b[0]),
    BigInt.asIntN(64, a[1] + b[1]),
    BigInt.asIntN(64, a[2] + b[2])
  ]
}

/**
 * vec3_to_lvec3_shl: dst[i] = sign_extend_64(int32(src[i] << shift)).
 * Quirk (input_math.asm): shift < 0 negates src[i] and shifts left by -shift.
 */
export function vec3ToLvec3Shl(src: Q14Vec3, shift: number): LVec3 {
  const out: LVec3 = [0n, 0n, 0n]
  for (let i = 0; i < 3; i++) {
    let val = toInt16(src[i]!)
    let s = shift
    if (s < 0) {
      val = toInt16(-val)
      s = -s
    }
    const shifted32 = toInt32(val << s)
    out[i] = BigInt(shifted32)
  }
  return out
}

/** vec3_to_lvec3_mul: dst[i] = sign_extend_64(int32(src[i] * k)). */
export function vec3ToLvec3Mul(src: Q14Vec3, k: number): LVec3 {
  const ki = toInt16(k)
  return [
    BigInt(Math.imul(toInt16(src[0]), ki)),
    BigInt(Math.imul(toInt16(src[1]), ki)),
    BigInt(Math.imul(toInt16(src[2]), ki))
  ]
}

/** Extract signed middle 32-bit dword (bytes 2..5) of a 64-bit lvec3 component. */
function middleDword(v: bigint): bigint {
  return BigInt.asIntN(32, v >> 16n)
}

/** Extract signed middle 16-bit word (bytes 2..3) of a 64-bit lvec3 component. */
export function lvec3MiddleWord(v: bigint): number {
  return Number(BigInt.asIntN(16, v >> 16n))
}

/**
 * Exact block normalization (lvec3_normalize_down + lvec3_normalize_up).
 * Returns { exp, dir } where dir holds the 3 middle 16-bit words.
 */
export function normalizeLvec3(
  vec: LVec3,
  startExp: number,
  limit = 8
): { exp: number; dir: Q14Vec3; raw: LVec3 } {
  const v: LVec3 = [vec[0], vec[1], vec[2]]
  let exp = toInt16(startExp)

  // Down pass: while any component's middle dword is outside [-0x4001, 0x4001)
  while (true) {
    const m0 = middleDword(v[0])
    const m1 = middleDword(v[1])
    const m2 = middleDword(v[2])
    if (
      m0 < 0x4001n &&
      m0 >= -0x4001n &&
      m1 < 0x4001n &&
      m1 >= -0x4001n &&
      m2 < 0x4001n &&
      m2 >= -0x4001n
    ) {
      break
    }
    v[0] = v[0] >> 1n
    v[1] = v[1] >> 1n
    v[2] = v[2] >> 1n
    exp = toInt16(exp - 1)
  }

  // Up pass: while all components' middle dwords lie in [-0x2000, 0x2000)
  while (true) {
    const m0 = middleDword(v[0])
    const m1 = middleDword(v[1])
    const m2 = middleDword(v[2])
    if (
      m0 < 0x2000n &&
      m0 >= -0x2000n &&
      m1 < 0x2000n &&
      m1 >= -0x2000n &&
      m2 < 0x2000n &&
      m2 >= -0x2000n
    ) {
      v[0] = BigInt.asIntN(64, v[0] << 1n)
      v[1] = BigInt.asIntN(64, v[1] << 1n)
      v[2] = BigInt.asIntN(64, v[2] << 1n)
      exp = toInt16(exp + 1)
      if (exp === limit) {
        break
      }
    } else {
      break
    }
  }

  const dir: Q14Vec3 = [lvec3MiddleWord(v[0]), lvec3MiddleWord(v[1]), lvec3MiddleWord(v[2])]
  return { exp, dir, raw: v }
}

/**
 * API #1: distance_exponent(dx, dy, dz, start) -> int.
 * Matches lvec3_normalize_down + lvec3_normalize_up(..., limit=8).
 */
export function distanceExponent(dx: number, dy: number, dz: number, start: number): number {
  const raw: LVec3 = [toRaw64(dx), toRaw64(dy), toRaw64(dz)]
  return normalizeLvec3(raw, start, 8).exp
}

/**
 * Exact Q14 dot product (vec3_dot): hi16((a0*b0 + a1*b1 + a2*b2) << 2).
 */
export function vec3DotQ14(a: Q14Vec3, b: Q14Vec3): number {
  const sum = toInt32(
    toInt32(Math.imul(toInt16(a[0]), toInt16(b[0])) + Math.imul(toInt16(a[1]), toInt16(b[1]))) +
      Math.imul(toInt16(a[2]), toInt16(b[2]))
  )
  return toInt16((sum << 2) >> 16)
}

/**
 * Exact Q14 rotation of axis `a` toward `b` by `angle` (1/2048 turns) with
 * first-order re-normalization (input_math.asm `_vec3_rotate`).
 */
export function vec3RotateQ14(a: Q14Vec3, b: Q14Vec3, angle: number): Q14Vec3 {
  const s = sinQ14(angle)
  const c = cosQ14(angle)
  const out: Q14Vec3 = [0, 0, 0]

  for (let i = 0; i < 3; i++) {
    const prod = toInt32(Math.imul(toInt16(b[i]!), s) + Math.imul(toInt16(a[i]!), c))
    out[i] = toInt16((prod << 2) >> 16)
  }

  // First-order re-normalization: e = hi16(2 * |a|^2) - 0x2000
  const normSq = toInt32(
    toInt32(Math.imul(out[0], out[0]) + Math.imul(out[1], out[1])) + Math.imul(out[2], out[2])
  )
  const dx = toInt16((normSq << 1) >> 16)
  const e = toInt16(dx - 0x2000)

  for (let i = 0; i < 3; i++) {
    const v = out[i]!
    if (v > 0) {
      out[i] = toInt16(v - e)
    } else if (v < 0) {
      out[i] = toInt16(v + e)
    }
  }
  return out
}

/**
 * Exact Q14 cross product (vec3_cross, including the SUB-without-SBB quirk).
 */
export function vec3CrossQ14(a: Q14Vec3, b: Q14Vec3): Q14Vec3 {
  const subNoBorrow = (p1: number, p2: number): number => {
    const lo1 = p1 & 0xffff
    const hi1 = (p1 >>> 16) & 0xffff
    const lo2 = p2 & 0xffff
    const hi2 = (p2 >>> 16) & 0xffff
    const lo = (lo1 - lo2) & 0xffff
    const hi = (hi1 - hi2) & 0xffff // sic: SUB, not SBB
    const combined = (hi << 16) | lo
    return toInt16((combined << 2) >> 16)
  }

  const x = subNoBorrow(
    Math.imul(toInt16(a[1]), toInt16(b[2])),
    Math.imul(toInt16(b[1]), toInt16(a[2]))
  )
  const y = subNoBorrow(
    Math.imul(toInt16(a[2]), toInt16(b[0])),
    Math.imul(toInt16(b[2]), toInt16(a[0]))
  )
  const z = subNoBorrow(
    Math.imul(toInt16(a[0]), toInt16(b[1])),
    Math.imul(toInt16(b[0]), toInt16(a[1]))
  )
  return [x, y, z]
}

export interface Q14Orientation {
  fwd: Q14Vec3
  right: Q14Vec3
  up: Q14Vec3
}

export function orientationToQ14(ori: Orientation): Q14Orientation {
  return {
    fwd: vec3ToQ14(ori.fwd),
    right: vec3ToQ14(ori.right),
    up: vec3ToQ14(ori.up)
  }
}

export function q14ToOrientation(ori: Q14Orientation): Orientation {
  return {
    fwd: q14ToVec3(ori.fwd),
    right: q14ToVec3(ori.right),
    up: q14ToVec3(ori.up)
  }
}

/**
 * Rotate a body orientation by (pitch, roll, yaw) in exact NetWars order
 * (src/control.c lines 194-208, src/render.c lines 361-375):
 * - pitch: fwd toward up, then up = fwd × right
 * - roll: right toward up, then up = fwd × right
 * - yaw: fwd toward right, then right = up × fwd
 */
export function rotateFramePitchRollYaw(
  ori: Q14Orientation,
  pitch: number,
  roll: number,
  yaw: number
): Q14Orientation {
  let fwd = ori.fwd
  let right = ori.right
  let up = ori.up

  if (pitch !== 0) {
    fwd = vec3RotateQ14(fwd, up, pitch)
    up = vec3CrossQ14(fwd, right)
  }
  if (roll !== 0) {
    right = vec3RotateQ14(right, up, roll)
    up = vec3CrossQ14(fwd, right)
  }
  if (yaw !== 0) {
    fwd = vec3RotateQ14(fwd, right, yaw)
    right = vec3CrossQ14(up, fwd)
  }
  return { fwd, right, up }
}
