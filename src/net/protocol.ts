/**
 * Wire protocol codecs & validated schemas for NetWars over @dimchansky/meshpost.
 *
 * Channels (`PROTO_VERSION = 2`):
 * - nw-presence (reliable PeerState):      PilotPresence JSON schema
 * - nw-state    (unreliable CodecChannel): stateCodec binary DataView (96 B + 40 B * activeShotCount)
 * - nw-combat   (reliable CodecChannel):   WireCombatEvent discriminated JSON union
 * - nw-ping     (reliable RpcEndpoint):    PingReq / PingRes JSON schemas
 */

import type { Codec } from '@dimchansky/meshpost/channel'
import { orientationToQ14, q14ToOrientation } from '../core/math'
import type { Orientation, Vec3 } from '../core/types'

export const PROTO_VERSION = 2

export const MSG_STATE = 1

/** Signed 32-bit NetWars world space bound: keeps `x * LVEC_SCALE (65536)` safely below `Number.MAX_SAFE_INTEGER`. */
const MAX_WIRE_POS = 0x8000_0000
const MAX_WIRE_VEL = 1_000_000

export type PeerRole = 'lobby' | 'player' | 'spectator'

export interface PilotPresence {
  v: number
  hz: number
  name: string
  role: PeerRole
  slot: number // 0..3 iff role === 'player', else -1
  claimSeq: number
  away: boolean
}

export function isPilotPresence(value: unknown): value is PilotPresence {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  if (typeof r.v !== 'number' || !Number.isInteger(r.v) || r.v < 1 || r.v > 255) return false
  if (typeof r.hz !== 'number' || !Number.isInteger(r.hz) || r.hz < 1 || r.hz > 255) return false
  if (typeof r.name !== 'string' || r.name.length > 16 || r.name.trim().length < 1) return false
  if (r.role !== 'lobby' && r.role !== 'player' && r.role !== 'spectator') return false
  if (typeof r.slot !== 'number' || !Number.isInteger(r.slot)) return false
  if (r.role === 'player' ? r.slot < 0 || r.slot > 3 : r.slot !== -1) return false
  if (
    typeof r.claimSeq !== 'number' ||
    !Number.isInteger(r.claimSeq) ||
    (r.role === 'player' ? r.claimSeq < 1 : r.claimSeq < 0) ||
    r.claimSeq > 0xffff_ffff
  ) {
    return false
  }
  if (typeof r.away !== 'boolean') return false
  return true
}

export interface WireActiveShot {
  shotId: number
  powered: boolean
  exploding: boolean
  lifeOrAge: number
  pos: Vec3
  vel: Vec3
}

export interface WireStateSnapshot {
  slot: number
  status: number // 0 alive, -1 cloaked, 1 killed, 2 away
  hasSat: boolean
  satExploding: boolean
  lifeId: number
  step: number
  score: number
  pos: Vec3
  vel: Vec3
  ori: Orientation
  satKind: number
  satId: number
  satPos: Vec3
  shots: WireActiveShot[]
}

export type WireCombatEvent =
  | {
      kind: 'hit'
      eventSeq: number
      victimPeerId: string
      victimSlot: number
      victimLifeId: number
      powered: boolean
    }
  | {
      kind: 'sat'
      eventSeq: number
      ownerPeerId: string
      ownerSlot: number
      satId: number
      action: 'collected' | 'shot'
    }

export function isWireCombatEvent(value: unknown): value is WireCombatEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  if (
    typeof r.eventSeq !== 'number' ||
    !Number.isInteger(r.eventSeq) ||
    r.eventSeq < 1 ||
    r.eventSeq > 0xffff_ffff
  ) {
    return false
  }
  if (r.kind === 'hit') {
    return (
      typeof r.victimPeerId === 'string' &&
      r.victimPeerId.length >= 1 &&
      r.victimPeerId.length <= 128 &&
      typeof r.victimSlot === 'number' &&
      Number.isInteger(r.victimSlot) &&
      r.victimSlot >= 0 &&
      r.victimSlot <= 3 &&
      typeof r.victimLifeId === 'number' &&
      Number.isInteger(r.victimLifeId) &&
      r.victimLifeId >= 0 &&
      r.victimLifeId <= 0xffff &&
      typeof r.powered === 'boolean'
    )
  }
  if (r.kind === 'sat') {
    return (
      typeof r.ownerPeerId === 'string' &&
      r.ownerPeerId.length >= 1 &&
      r.ownerPeerId.length <= 128 &&
      typeof r.ownerSlot === 'number' &&
      Number.isInteger(r.ownerSlot) &&
      r.ownerSlot >= 0 &&
      r.ownerSlot <= 3 &&
      typeof r.satId === 'number' &&
      Number.isInteger(r.satId) &&
      r.satId >= 0 &&
      r.satId <= 0xffff &&
      (r.action === 'collected' || r.action === 'shot')
    )
  }
  return false
}

export interface PingReq {
  sentAt: number
}

export interface PingRes {
  serverNow: number
}

export function isPingReq(value: unknown): value is PingReq {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return typeof r.sentAt === 'number' && Number.isFinite(r.sentAt)
}

export function isPingRes(value: unknown): value is PingRes {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  return typeof r.serverNow === 'number' && Number.isFinite(r.serverNow)
}

export function encodeState(msg: WireStateSnapshot): Uint8Array {
  const shotCount = Math.min(8, msg.shots.length)
  const buf = new ArrayBuffer(96 + shotCount * 40)
  const dv = new DataView(buf)
  let o = 0

  // Header (14 B)
  dv.setUint8(o++, MSG_STATE)
  dv.setUint8(o++, msg.slot & 3)
  dv.setInt8(o++, msg.status)
  dv.setUint8(o++, (msg.hasSat ? 1 : 0) | (msg.satExploding ? 2 : 0))
  dv.setUint16(o, msg.lifeId & 0xffff, true)
  o += 2
  dv.setUint32(o, msg.step >>> 0, true)
  o += 4
  dv.setUint32(o, msg.score >>> 0, true)
  o += 4

  // Ship (54 B): pos (3*f64=24), vel (3*f32=12), ori Q14 (9*i16=18)
  dv.setFloat64(o, msg.pos[0], true)
  dv.setFloat64(o + 8, msg.pos[1], true)
  dv.setFloat64(o + 16, msg.pos[2], true)
  o += 24
  dv.setFloat32(o, msg.vel[0], true)
  dv.setFloat32(o + 4, msg.vel[1], true)
  dv.setFloat32(o + 8, msg.vel[2], true)
  o += 12

  const q = orientationToQ14(msg.ori)
  const axes = [...q.fwd, ...q.right, ...q.up]
  for (let i = 0; i < 9; i++) {
    dv.setInt16(o, axes[i]!, true)
    o += 2
  }

  // Satellite (27 B): satKind (i8), satId (u16), satPos (3*f64=24)
  dv.setInt8(o++, msg.satKind)
  dv.setUint16(o, msg.satId & 0xffff, true)
  o += 2
  dv.setFloat64(o, msg.satPos[0], true)
  dv.setFloat64(o + 8, msg.satPos[1], true)
  dv.setFloat64(o + 16, msg.satPos[2], true)
  o += 24

  // Active shots (1 B + shotCount * 40 B)
  dv.setUint8(o++, shotCount)
  for (let i = 0; i < shotCount; i++) {
    const s = msg.shots[i]!
    dv.setUint16(o, s.shotId & 0xffff, true)
    o += 2
    dv.setUint8(o++, (s.powered ? 1 : 0) | (s.exploding ? 2 : 0))
    dv.setUint8(o++, s.lifeOrAge & 0xff)
    dv.setFloat64(o, s.pos[0], true)
    dv.setFloat64(o + 8, s.pos[1], true)
    dv.setFloat64(o + 16, s.pos[2], true)
    o += 24
    dv.setFloat32(o, s.vel[0], true)
    dv.setFloat32(o + 4, s.vel[1], true)
    dv.setFloat32(o + 8, s.vel[2], true)
    o += 12
  }

  return new Uint8Array(buf)
}

export function decodeState(bytes: Uint8Array): WireStateSnapshot {
  if (bytes.byteLength < 96) {
    throw new Error('Truncated MSG_STATE frame')
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let o = 0
  const type = dv.getUint8(o++)
  if (type !== MSG_STATE) {
    throw new Error(`Unexpected state frame type: ${type}`)
  }
  const slot = dv.getUint8(o++)
  if (slot > 3) {
    throw new Error(`Invalid slot: ${slot}`)
  }
  const status = dv.getInt8(o++)
  if (status !== -1 && status !== 0 && status !== 1 && status !== 2) {
    throw new Error(`Invalid ship status: ${status}`)
  }
  const flags = dv.getUint8(o++)
  const lifeId = dv.getUint16(o, true)
  o += 2
  const step = dv.getUint32(o, true)
  o += 4
  const score = dv.getUint32(o, true)
  o += 4

  const pos: Vec3 = [
    dv.getFloat64(o, true),
    dv.getFloat64(o + 8, true),
    dv.getFloat64(o + 16, true)
  ]
  o += 24
  const vel: Vec3 = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]
  o += 12
  if (!isValidWirePos(pos) || !isValidWireVel(vel)) {
    throw new Error('Out-of-bounds ship kinematics')
  }

  const fwd: [number, number, number] = [
    dv.getInt16(o, true),
    dv.getInt16(o + 2, true),
    dv.getInt16(o + 4, true)
  ]
  const right: [number, number, number] = [
    dv.getInt16(o + 6, true),
    dv.getInt16(o + 8, true),
    dv.getInt16(o + 10, true)
  ]
  const up: [number, number, number] = [
    dv.getInt16(o + 12, true),
    dv.getInt16(o + 14, true),
    dv.getInt16(o + 16, true)
  ]
  o += 18

  const satKind = dv.getInt8(o++)
  if (satKind < 0 || satKind > 4) {
    throw new Error(`Invalid satellite kind: ${satKind}`)
  }
  const satId = dv.getUint16(o, true)
  o += 2
  const satPos: Vec3 = [
    dv.getFloat64(o, true),
    dv.getFloat64(o + 8, true),
    dv.getFloat64(o + 16, true)
  ]
  o += 24
  if (!isValidWirePos(satPos)) {
    throw new Error('Out-of-bounds satellite coordinates')
  }

  const shotCount = dv.getUint8(o++)
  if (shotCount > 8 || bytes.byteLength < 96 + shotCount * 40) {
    throw new Error('Invalid or truncated shot payload')
  }
  const shots: WireActiveShot[] = []
  for (let i = 0; i < shotCount; i++) {
    const shotId = dv.getUint16(o, true)
    o += 2
    const sf = dv.getUint8(o++)
    const lifeOrAge = dv.getUint8(o++)
    const sPos: Vec3 = [
      dv.getFloat64(o, true),
      dv.getFloat64(o + 8, true),
      dv.getFloat64(o + 16, true)
    ]
    o += 24
    const sVel: Vec3 = [
      dv.getFloat32(o, true),
      dv.getFloat32(o + 4, true),
      dv.getFloat32(o + 8, true)
    ]
    o += 12
    if (!isValidWirePos(sPos) || !isValidWireVel(sVel)) {
      throw new Error('Out-of-bounds shot kinematics')
    }
    shots.push({
      shotId,
      powered: (sf & 1) !== 0,
      exploding: (sf & 2) !== 0,
      lifeOrAge,
      pos: sPos,
      vel: sVel
    })
  }

  return {
    slot,
    status,
    hasSat: (flags & 1) !== 0,
    satExploding: (flags & 2) !== 0,
    lifeId,
    step,
    score,
    pos,
    vel,
    ori: q14ToOrientation({ fwd, right, up }),
    satKind,
    satId,
    satPos,
    shots
  }
}

/** Validated binary codec for `nw-state` (safe on arbitrary unaligned DataView byteOffsets). */
export const stateCodec: Codec<WireStateSnapshot> = {
  encode: encodeState,
  decode: decodeState
}

function isValidWirePos(v: Vec3): boolean {
  return (
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2]) &&
    Math.abs(v[0]) <= MAX_WIRE_POS &&
    Math.abs(v[1]) <= MAX_WIRE_POS &&
    Math.abs(v[2]) <= MAX_WIRE_POS
  )
}

function isValidWireVel(v: Vec3): boolean {
  return (
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2]) &&
    Math.abs(v[0]) <= MAX_WIRE_VEL &&
    Math.abs(v[1]) <= MAX_WIRE_VEL &&
    Math.abs(v[2]) <= MAX_WIRE_VEL
  )
}
