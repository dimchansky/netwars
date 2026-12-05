import { describe, expect, it } from 'vitest'
import {
  decodeReliable,
  decodeUnreliable,
  encodeHit,
  encodePingPong,
  encodeSat,
  encodeState,
  isPilotPresence,
  MSG_HIT,
  MSG_PING,
  MSG_PONG,
  MSG_SAT,
  MSG_STATE,
  PROTO_VERSION
} from '../../src/net/protocol'

describe('net/protocol binary codecs', () => {
  it('round-trips MSG_STATE with 0 shots and with active shots preserving f64 coords', () => {
    const payload = {
      slot: 2,
      status: -1,
      hasSat: true,
      satExploding: false,
      lifeId: 7,
      step: 123456,
      score: 4200,
      pos: [12345.5, -67890.25, 33333.125] as [number, number, number],
      vel: [12.5, -4.25, 30.75] as [number, number, number],
      ori: {
        fwd: [0, 0, 1] as [number, number, number],
        right: [1, 0, 0] as [number, number, number],
        up: [0, 1, 0] as [number, number, number]
      },
      satKind: 2,
      satId: 9,
      satPos: [1000, 2000, -3000] as [number, number, number],
      shots: [
        {
          shotId: 42,
          powered: true,
          exploding: false,
          lifeOrAge: 28,
          pos: [500.5, -200.25, 900.75] as [number, number, number],
          vel: [100, 0, 200] as [number, number, number]
        },
        {
          shotId: 43,
          powered: false,
          exploding: true,
          lifeOrAge: 11,
          pos: [-100, 50, 10] as [number, number, number],
          vel: [0, 0, 0] as [number, number, number]
        }
      ]
    }

    const bytes = encodeState(payload)
    expect(bytes.byteLength).toBe(96 + 2 * 40)

    const decoded = decodeUnreliable(bytes)
    expect(decoded).not.toBeNull()
    expect(decoded?.type).toBe(MSG_STATE)
    if (decoded?.type === MSG_STATE) {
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
    }
  })

  it('round-trips MSG_PING and MSG_PONG', () => {
    const ping = encodePingPong(MSG_PING, 55, 987654.25)
    const dPing = decodeUnreliable(ping)
    expect(dPing).toEqual({ type: MSG_PING, seq: 55, sentMs: 987654.25 })

    const pong = encodePingPong(MSG_PONG, 55, 987654.25)
    const dPong = decodeUnreliable(pong)
    expect(dPong).toEqual({ type: MSG_PONG, seq: 55, sentMs: 987654.25 })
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

    // Reject invalid shapes & bounds
    expect(isPilotPresence(null)).toBe(false)
    expect(isPilotPresence([])).toBe(false)
    expect(
      isPilotPresence({ v: 0, hz: 18, name: 'A', role: 'lobby', slot: -1, claimSeq: 0, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 256, name: 'A', role: 'lobby', slot: -1, claimSeq: 0, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: '   ', role: 'lobby', slot: -1, claimSeq: 0, away: false })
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
    // Role/slot mismatch
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'player', slot: -1, claimSeq: 1, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'player', slot: 4, claimSeq: 1, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'lobby', slot: 0, claimSeq: 1, away: false })
    ).toBe(false)
    // claimSeq uint32 bounds & away boolean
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
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'lobby', slot: -1, claimSeq: -1, away: false })
    ).toBe(false)
    expect(
      isPilotPresence({ v: 2, hz: 18, name: 'A', role: 'lobby', slot: -1, claimSeq: 0, away: 1 })
    ).toBe(false)
  })

  it('round-trips reliable combat messages (MSG_HIT, MSG_SAT)', () => {
    const victimUuid = '550e8400-e29b-41d4-a716-446655440000'
    const ownerUuid = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'

    const hit = decodeReliable(
      encodeHit({
        eventSeq: 77,
        victimPeerId: victimUuid,
        victimSlot: 2,
        victimLifeId: 4,
        powered: true
      })
    )
    expect(hit).toEqual({
      type: MSG_HIT,
      eventSeq: 77,
      victimPeerId: victimUuid,
      victimSlot: 2,
      victimLifeId: 4,
      powered: true
    })

    const sat = decodeReliable(
      encodeSat({
        eventSeq: 88,
        ownerPeerId: ownerUuid,
        ownerSlot: 0,
        satId: 5,
        action: 'shot'
      })
    )
    expect(sat).toEqual({
      type: MSG_SAT,
      eventSeq: 88,
      ownerPeerId: ownerUuid,
      ownerSlot: 0,
      satId: 5,
      action: 'shot'
    })
  })

  it('rejects truncated or malformed buffers cleanly without throwing', () => {
    expect(decodeUnreliable(new Uint8Array(0))).toBeNull()
    expect(decodeUnreliable(new Uint8Array([MSG_STATE, 0, 0]))).toBeNull()
    expect(decodeUnreliable(new Uint8Array([MSG_PING, 1, 2]))).toBeNull()
    expect(decodeReliable(new Uint8Array(0))).toBeNull()
    expect(decodeReliable(new Uint8Array([MSG_HIT, 1, 2]))).toBeNull()
    expect(decodeReliable(new Uint8Array([0xff, 1, 2, 3]))).toBeNull()

    // Reject out-of-range slot (> 3) and NaN float in MSG_STATE
    const valid = encodeState({
      slot: 0,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      step: 1,
      score: 0,
      pos: [0, 0, 0],
      vel: [0, 0, 0],
      ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0],
      shots: []
    })
    const badSlot = new Uint8Array(valid)
    badSlot[1] = 4
    expect(decodeUnreliable(badSlot)).toBeNull()

    const badFloat = new Uint8Array(valid)
    new DataView(badFloat.buffer).setFloat64(14, Number.NaN, true)
    expect(decodeUnreliable(badFloat)).toBeNull()
  })
})
