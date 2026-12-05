/**
 * Wire protocol codecs & schemas for NetWars over @dimchansky/meshpost.
 *
 * Channels:
 * - nw-presence (reliable PeerState): PilotPresence JSON schema (`PROTO_VERSION = 2`)
 * - nw-state    (unreliable):         MSG_STATE (96 B + 40 B * activeShotCount), MSG_PING (13 B), MSG_PONG (13 B)
 * - nw-ctrl     (reliable):           MSG_HIT, MSG_SAT
 */

import { orientationToQ14, q14ToOrientation } from '../core/math'
import type { Orientation, Vec3 } from '../core/types'

export const PROTO_VERSION = 2

export const MSG_STATE = 1
export const MSG_HIT = 5
export const MSG_SAT = 6
export const MSG_PING = 7
export const MSG_PONG = 8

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
    r.claimSeq < 0 ||
    r.claimSeq > 0xffff_ffff
  ) {
    return false
  }
  if (typeof r.away !== 'boolean') return false
  return true
}

const textEncoder = new TextEncoder()

export interface WireActiveShot {
  shotId: number
  powered: boolean
  exploding: boolean
  lifeOrAge: number
  pos: Vec3
  vel: Vec3
}

export interface WireStateMessage {
  type: typeof MSG_STATE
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

export interface WireHitMessage {
  type: typeof MSG_HIT
  eventSeq: number
  victimPeerId: string
  victimSlot: number
  victimLifeId: number
  powered: boolean
}

export interface WireSatMessage {
  type: typeof MSG_SAT
  eventSeq: number
  ownerPeerId: string
  ownerSlot: number
  satId: number
  action: 'collected' | 'shot'
}

export interface WirePingPongMessage {
  type: typeof MSG_PING | typeof MSG_PONG
  seq: number
  sentMs: number
}

export type UnreliableMessage = WireStateMessage | WirePingPongMessage
export type ReliableMessage = WireHitMessage | WireSatMessage

export function encodeUuid16(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '')
  const out = new Uint8Array(16)
  if (hex.length !== 32) {
    // Fallback: hash/pad non-UUID strings deterministically into 16 bytes for tests
    const raw = textEncoder.encode(uuid)
    for (let i = 0; i < Math.min(16, raw.length); i++) {
      out[i] = raw[i]!
    }
    return out
  }
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function decodeUuid16(bytes: Uint8Array, offset: number): string {
  const hex: string[] = []
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[offset + i]!.toString(16).padStart(2, '0'))
  }
  const s = hex.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`
}

export function encodeState(msg: Omit<WireStateMessage, 'type'>): Uint8Array {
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

export function encodePingPong(type: typeof MSG_PING | typeof MSG_PONG, seq: number, sentMs: number): Uint8Array {
  const buf = new ArrayBuffer(13)
  const dv = new DataView(buf)
  dv.setUint8(0, type)
  dv.setUint32(1, seq >>> 0, true)
  dv.setFloat64(5, sentMs, true)
  return new Uint8Array(buf)
}

export function decodeUnreliable(bytes: Uint8Array): UnreliableMessage | null {
  if (bytes.byteLength < 1) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const type = dv.getUint8(0)

  if (type === MSG_PING || type === MSG_PONG) {
    if (bytes.byteLength < 13) return null
    return {
      type,
      seq: dv.getUint32(1, true),
      sentMs: dv.getFloat64(5, true)
    }
  }

  if (type === MSG_STATE) {
    if (bytes.byteLength < 96) return null
    let o = 1
    const slot = dv.getUint8(o++)
    if (slot > 3) return null
    const status = dv.getInt8(o++)
    const flags = dv.getUint8(o++)
    const lifeId = dv.getUint16(o, true)
    o += 2
    const step = dv.getUint32(o, true)
    o += 4
    const score = dv.getUint32(o, true)
    o += 4

    const pos: Vec3 = [dv.getFloat64(o, true), dv.getFloat64(o + 8, true), dv.getFloat64(o + 16, true)]
    o += 24
    const vel: Vec3 = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]
    o += 12
    if (!isFiniteVec3(pos) || !isFiniteVec3(vel)) return null

    const fwd: [number, number, number] = [dv.getInt16(o, true), dv.getInt16(o + 2, true), dv.getInt16(o + 4, true)]
    const right: [number, number, number] = [dv.getInt16(o + 6, true), dv.getInt16(o + 8, true), dv.getInt16(o + 10, true)]
    const up: [number, number, number] = [dv.getInt16(o + 12, true), dv.getInt16(o + 14, true), dv.getInt16(o + 16, true)]
    o += 18

    const satKind = dv.getInt8(o++)
    const satId = dv.getUint16(o, true)
    o += 2
    const satPos: Vec3 = [dv.getFloat64(o, true), dv.getFloat64(o + 8, true), dv.getFloat64(o + 16, true)]
    o += 24
    if (!isFiniteVec3(satPos)) return null

    const shotCount = dv.getUint8(o++)
    if (shotCount > 8 || bytes.byteLength < 96 + shotCount * 40) return null
    const shots: WireActiveShot[] = []
    for (let i = 0; i < shotCount; i++) {
      const shotId = dv.getUint16(o, true)
      o += 2
      const sf = dv.getUint8(o++)
      const lifeOrAge = dv.getUint8(o++)
      const sPos: Vec3 = [dv.getFloat64(o, true), dv.getFloat64(o + 8, true), dv.getFloat64(o + 16, true)]
      o += 24
      const sVel: Vec3 = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]
      o += 12
      if (!isFiniteVec3(sPos) || !isFiniteVec3(sVel)) return null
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
      type: MSG_STATE,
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

  return null
}

export function encodeHit(msg: Omit<WireHitMessage, 'type'>): Uint8Array {
  const buf = new ArrayBuffer(25)
  const out = new Uint8Array(buf)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_HIT)
  dv.setUint32(1, msg.eventSeq >>> 0, true)
  out.set(encodeUuid16(msg.victimPeerId), 5)
  dv.setUint8(21, msg.victimSlot & 3)
  dv.setUint16(22, msg.victimLifeId & 0xffff, true)
  dv.setUint8(24, msg.powered ? 1 : 0)
  return out
}

export function encodeSat(msg: Omit<WireSatMessage, 'type'>): Uint8Array {
  const buf = new ArrayBuffer(25)
  const out = new Uint8Array(buf)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_SAT)
  dv.setUint32(1, msg.eventSeq >>> 0, true)
  out.set(encodeUuid16(msg.ownerPeerId), 5)
  dv.setUint8(21, msg.ownerSlot & 3)
  dv.setUint16(22, msg.satId & 0xffff, true)
  dv.setUint8(24, msg.action === 'shot' ? 1 : 0)
  return out
}

export function decodeReliable(bytes: Uint8Array): ReliableMessage | null {
  if (bytes.byteLength < 2) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const type = dv.getUint8(0)

  switch (type) {
    case MSG_HIT:
      if (bytes.byteLength < 25) return null
      return {
        type: MSG_HIT,
        eventSeq: dv.getUint32(1, true),
        victimPeerId: decodeUuid16(bytes, 5),
        victimSlot: dv.getUint8(21),
        victimLifeId: dv.getUint16(22, true),
        powered: dv.getUint8(24) !== 0
      }
    case MSG_SAT:
      if (bytes.byteLength < 25) return null
      return {
        type: MSG_SAT,
        eventSeq: dv.getUint32(1, true),
        ownerPeerId: decodeUuid16(bytes, 5),
        ownerSlot: dv.getUint8(21),
        satId: dv.getUint16(22, true),
        action: dv.getUint8(24) === 1 ? 'shot' : 'collected'
      }
    default:
      return null
  }
}

function isFiniteVec3(v: Vec3): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])
}
