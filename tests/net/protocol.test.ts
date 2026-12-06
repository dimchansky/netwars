import { describe, expect, it } from 'vitest'
import {
  decodeState,
  encodeState,
  isPilotPresence,
  isPingReq,
  isPingRes,
  isWireCombatEvent,
  MSG_STATE,
  PROTO_VERSION,
  stateCodec,
  type WireStateSnapshot
} from '../../src/net/protocol'

function makeSampleState(): WireStateSnapshot {
  return {
    slot: 2,
    status: -1,
    hasSat: true,
    satExploding: false,
    lifeId: 7,
    step: 123456,
    score: 4200,
    pos: [12345.5, -67890.25, 33333.125],
    vel: [12.5, -4.25, 30.75],
    ori: {
      fwd: [0, 0, 1],
      right: [1, 0, 0],
      up: [0, 1, 0]
    },
    satKind: 2,
    satId: 9,
    satPos: [1000, 2000, -3000],
    shots: [
      {
        shotId: 42,
        powered: true,
        exploding: false,
        lifeOrAge: 28,
        pos: [500.5, -200.25, 900.75],
        vel: [100, 0, 200]
      },
      {
        shotId: 43,
        powered: false,
        exploding: true,
        lifeOrAge: 11,
        pos: [-100, 50, 10],
        vel: [0, 0, 0]
      }
    ]
  }
}

describe('net/protocol codecs and schemas', () => {
  it('round-trips stateCodec binary frames including unaligned byteOffset === 9 subarrays', () => {
    const payload = makeSampleState()
    const bytes = stateCodec.encode(payload)
    expect(bytes.byteLength).toBe(96 + 2 * 40)

    // Simulate createChannel('nw-state') header framing (1 + 8 = 9 unaligned leading bytes)
    const framed = new Uint8Array(9 + bytes.byteLength)
    framed.fill(0xaa, 0, 9)
    framed.set(bytes, 9)
    const unalignedSlice = framed.subarray(9)
    expect(unalignedSlice.byteOffset).toBe(9)

    const decoded = stateCodec.decode(unalignedSlice)
    expect(decoded.slot).toBe(2)
    expect(decoded.status).toBe(-1)
    expect(decoded.hasSat).toBe(true)
    expect(decoded.satExploding).toBe(false)
    expect(decoded.lifeId).toBe(7)
    expect(decoded.step).toBe(123456)
    expect(decoded.score).toBe(4200)
    expect(decoded.pos).toEqual(payload.pos)
    expect(decoded.vel[0]).toBeCloseTo(12.5, 4)
    expect(decoded.satKind).toBe(2)
    expect(decoded.satId).toBe(9)
    expect(decoded.satPos).toEqual(payload.satPos)
    expect(decoded.shots).toHaveLength(2)
    expect(decoded.shots[0]!.shotId).toBe(42)
    expect(decoded.shots[0]!.powered).toBe(true)
    expect(decoded.shots[0]!.exploding).toBe(false)
    expect(decoded.shots[0]!.pos).toEqual(payload.shots[0]!.pos)
    expect(decoded.shots[1]!.exploding).toBe(true)
    expect(decoded.shots[1]!.lifeOrAge).toBe(11)
  })

  it('throws from stateCodec.decode on truncated, wrong-type, out-of-range, or NaN frames', () => {
    expect(() => decodeState(new Uint8Array(0))).toThrow()
    expect(() => decodeState(new Uint8Array([MSG_STATE, 0, 0]))).toThrow()

    const valid = encodeState(makeSampleState())

    const badType = new Uint8Array(valid)
    badType[0] = 0xfe
    expect(() => decodeState(badType)).toThrow()

    const badSlot = new Uint8Array(valid)
    badSlot[1] = 4
    expect(() => decodeState(badSlot)).toThrow()

    const badFloat = new Uint8Array(valid)
    new DataView(badFloat.buffer).setFloat64(14, Number.NaN, true)
    expect(() => decodeState(badFloat)).toThrow()

    // Adversarial DoS coordinates that would overflow toRaw64() (BigInt(Infinity)) must be rejected
    const hugePos = new Uint8Array(valid)
    new DataView(hugePos.buffer).setFloat64(14, 1e305, true)
    expect(() => decodeState(hugePos)).toThrow()

    const hugeSatPos = new Uint8Array(valid)
    new DataView(hugeSatPos.buffer).setFloat64(71, 0x8000_0001, true)
    expect(() => decodeState(hugeSatPos)).toThrow()

    const hugeVel = new Uint8Array(valid)
    new DataView(hugeVel.buffer).setFloat32(38, 2_000_000, true)
    expect(() => decodeState(hugeVel)).toThrow()

    // Unvalidated status / satKind bytes that would grant invisibility must be rejected
    const badStatus = new Uint8Array(valid)
    new DataView(badStatus.buffer).setInt8(2, 3)
    expect(() => decodeState(badStatus)).toThrow()

    const badStatusNeg = new Uint8Array(valid)
    new DataView(badStatusNeg.buffer).setInt8(2, -2)
    expect(() => decodeState(badStatusNeg)).toThrow()

    const badSatKind = new Uint8Array(valid)
    new DataView(badSatKind.buffer).setInt8(68, 5)
    expect(() => decodeState(badSatKind)).toThrow()

    const badShots = new Uint8Array(valid)
    badShots[95] = 9 // > max 8 shots
    expect(() => decodeState(badShots)).toThrow()

    // Truncated shot payload (2 shots declared, only 1 shot present)
    expect(() => decodeState(valid.subarray(0, 96 + 40))).toThrow()
  })

  it('validates PilotPresence schemas strictly and rejects malformed payloads', () => {
    expect(PROTO_VERSION).toBe(2)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'Maverick',
        role: 'player',
        slot: 2,
        claimSeq: 9,
        away: false
      })
    ).toBe(true)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'Observer',
        role: 'spectator',
        slot: -1,
        claimSeq: 0,
        away: true
      })
    ).toBe(true)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'Lobbyist',
        role: 'lobby',
        slot: -1,
        claimSeq: 0xffff_ffff,
        away: false
      })
    ).toBe(true)

    expect(isPilotPresence(null)).toBe(false)
    expect(isPilotPresence([])).toBe(false)
    expect(
      isPilotPresence({
        v: 0,
        hz: 18,
        name: 'A',
        role: 'lobby',
        slot: -1,
        claimSeq: 0,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 256,
        name: 'A',
        role: 'lobby',
        slot: -1,
        claimSeq: 0,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: '   ',
        role: 'lobby',
        slot: -1,
        claimSeq: 0,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: '12345678901234567',
        role: 'lobby',
        slot: -1,
        claimSeq: 0,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'A',
        role: 'player',
        slot: -1,
        claimSeq: 1,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'A',
        role: 'player',
        slot: 4,
        claimSeq: 1,
        away: false
      })
    ).toBe(false)
    // Player role MUST have claimSeq >= 1 (0 would unconditionally evict active incumbents)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'A',
        role: 'player',
        slot: 0,
        claimSeq: 0,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'lobby', slot: 0, claimSeq: 1, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'A',
        role: 'lobby',
        slot: -1,
        claimSeq: 0x1_0000_0000,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({
        v: 2,
        hz: 18,
        name: 'A',
        role: 'lobby',
        slot: -1,
        claimSeq: -1,
        away: false
      })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'lobby', slot: -1, claimSeq: 0, away: 1 })
    ).toBe(false)
  })

  it('validates WireCombatEvent and PingReq/PingRes schemas including arbitrary peerId strings', () => {
    expect(
      isWireCombatEvent({
        kind: 'hit',
        eventSeq: 1,
        victimPeerId: 'arbitrary-non-uuid-peer-id-42',
        victimSlot: 2,
        victimLifeId: 4,
        powered: true
      })
    ).toBe(true)
    expect(
      isWireCombatEvent({
        kind: 'sat',
        eventSeq: 88,
        ownerPeerId: 'pilot-owner-01',
        ownerSlot: 0,
        satId: 5,
        action: 'shot'
      })
    ).toBe(true)

    expect(isWireCombatEvent(null)).toBe(false)
    expect(isWireCombatEvent([])).toBe(false)
    expect(
      isWireCombatEvent({
        kind: 'hit',
        eventSeq: 0,
        victimPeerId: 'p1',
        victimSlot: 0,
        victimLifeId: 1,
        powered: false
      })
    ).toBe(false)
    expect(
      isWireCombatEvent({
        kind: 'hit',
        eventSeq: 1,
        victimPeerId: '',
        victimSlot: 0,
        victimLifeId: 1,
        powered: false
      })
    ).toBe(false)
    expect(
      isWireCombatEvent({
        kind: 'hit',
        eventSeq: 1,
        victimPeerId: 'p1',
        victimSlot: 4,
        victimLifeId: 1,
        powered: false
      })
    ).toBe(false)
    expect(
      isWireCombatEvent({
        kind: 'sat',
        eventSeq: 2,
        ownerPeerId: 'p1',
        ownerSlot: 0,
        satId: 1,
        action: 'exploded'
      })
    ).toBe(false)

    expect(isPingReq({ sentAt: 1_700_000_000_000 })).toBe(true)
    expect(isPingReq({ sentAt: Number.NaN })).toBe(false)
    expect(isPingReq(null)).toBe(false)
    expect(isPingReq([])).toBe(false)

    expect(isPingRes({ serverNow: 1_700_000_000_123 })).toBe(true)
    expect(isPingRes({ serverNow: Number.POSITIVE_INFINITY })).toBe(false)
    expect(isPingRes(null)).toBe(false)
    expect(isPingRes([])).toBe(false)
  })
})
