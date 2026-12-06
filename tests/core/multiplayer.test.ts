import { describe, expect, it } from 'vitest'
import { SHIELD_MAX } from '../../src/core/constants'
import {
  applyRemotePeerSnapshot,
  clearPeerSlotInWorld,
  createMultiplayerWorld,
  MP_SPAWN_CORNERS,
  pruneStaleWorldPeers,
  removePeerFromWorld,
  respawnMultiplayerPlayer,
  setMultiplayerAway,
  stepMultiplayer
} from '../../src/core/multiplayer'
import { BorlandLcgRng } from '../../src/core/rng'

describe('core/multiplayer pure simulation', () => {
  it('spawns each of the 4 slots at its distinct NetWars corner', () => {
    for (let slot = 0; slot < 4; slot++) {
      const w = createMultiplayerWorld(`peer-${slot}`, slot, false, `P${slot + 1}`)
      expect(w.mySlot).toBe(slot)
      expect(w.player.pos).toEqual(MP_SPAWN_CORNERS[slot]!.pos)
      expect(w.player.shields).toBe(SHIELD_MAX)
    }
  })

  it('toggles cloak on missile key when charged, drains cloakTime, and sets statusOut = -1', () => {
    const rng = new BorlandLcgRng(1)
    const w = createMultiplayerWorld('peer-0', 0, false, 'Ace')
    w.player.cloakTime = 10

    // Activate cloak
    stepMultiplayer(w, { missile: 'tapped' }, rng, [], [])
    expect(w.player.cloakOn).toBe(true)
    expect(w.player.cloakTime).toBe(9)
    expect(w.player.statusOut).toBe(-1)

    // Deactivate cloak
    stepMultiplayer(w, { missile: 'tapped' }, rng, [], [])
    expect(w.player.cloakOn).toBe(false)
    expect(w.player.statusOut).toBe(0)
  })

  it('applies incoming HIT with dedup, victimPeerId & lifeId guard, and sets killerName on fatal hit', () => {
    const rng = new BorlandLcgRng(2)
    const w = createMultiplayerWorld('victim-peer', 1, false, 'Victim')
    w.player.shields = 3

    // Wrong victimPeerId -> ignored
    stepMultiplayer(
      w,
      {},
      rng,
      [
        {
          senderPeerId: 'shooter-1',
          senderName: 'Ace',
          eventSeq: 1,
          victimPeerId: 'someone-else',
          victimSlot: 1,
          victimLifeId: 1,
          powered: true
        }
      ],
      []
    )
    expect(w.player.shields).toBe(3)

    // Stale lifeId -> ignored
    stepMultiplayer(
      w,
      {},
      rng,
      [
        {
          senderPeerId: 'shooter-1',
          senderName: 'Ace',
          eventSeq: 2,
          victimPeerId: 'victim-peer',
          victimSlot: 1,
          victimLifeId: 99,
          powered: true
        }
      ],
      []
    )
    expect(w.player.shields).toBe(3)

    // Valid unpowered hit (-1 shield) + duplicate eventSeq in same step -> only -1 once!
    const out1 = stepMultiplayer(
      w,
      {},
      rng,
      [
        {
          senderPeerId: 'shooter-1',
          senderName: 'Ace',
          eventSeq: 3,
          victimPeerId: 'victim-peer',
          victimSlot: 1,
          victimLifeId: 1,
          powered: false
        },
        {
          senderPeerId: 'shooter-1',
          senderName: 'Ace',
          eventSeq: 3,
          victimPeerId: 'victim-peer',
          victimSlot: 1,
          victimLifeId: 1,
          powered: false
        }
      ],
      []
    )
    expect(w.player.shields).toBe(2)
    expect(out1.sounds).toContain(1)

    // Fatal powered hit (-2 -> 0 shields)
    const out2 = stepMultiplayer(
      w,
      {},
      rng,
      [
        {
          senderPeerId: 'shooter-1',
          senderName: 'Ace',
          eventSeq: 4,
          victimPeerId: 'victim-peer',
          victimSlot: 1,
          victimLifeId: 1,
          powered: true
        }
      ],
      []
    )
    expect(w.player.shields).toBe(0)
    expect(w.killerName).toBe('Ace')
    expect(w.player.statusOut).toBe(1)
    expect(out2.preStepShields).toBe(2)
    expect(out2.sounds).toContain(1)

    // Respawn increments lifeId and restores shields
    respawnMultiplayerPlayer(w)
    expect(w.lifeId).toBe(2)
    expect(w.player.shields).toBe(SHIELD_MAX)
    expect(w.killerName).toBeNull()
  })

  it('triggers peer-killed explosion exactly once per (peerId, lifeId)', () => {
    const w = createMultiplayerWorld('peer-0', 0, false, 'Observer')
    const baseSnap = {
      slot: 1,
      status: 1,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 100,
      pos: [500, 0, 0] as [number, number, number],
      vel: [0, 0, 0] as [number, number, number],
      ori: MP_SPAWN_CORNERS[1]!.ori,
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0] as [number, number, number],
      shots: []
    }

    // First snapshot already dead -> should NOT falsely explode on join (hasSeenState was false)
    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', baseSnap)
    expect(w.peers[1]?.exploding).toBe(false)

    // Alive snapshot on lifeId 2, then killed snapshot on lifeId 2 -> explodes ONCE
    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', { ...baseSnap, status: 0, lifeId: 2 })
    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', { ...baseSnap, status: 1, lifeId: 2 })
    expect(w.peers[1]?.exploding).toBe(true)
    expect(w.peers[1]?.explosionAge).toBe(3)

    // Advance explosion past end, then receive another killed snapshot with same lifeId 2 -> no second explosion
    w.peers[1]!.exploding = false
    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', { ...baseSnap, status: 1, lifeId: 2 })
    expect(w.peers[1]?.exploding).toBe(false)
  })

  it('prevents dead players from collecting satellites and ignores SAT on already-exploding satellites', () => {
    const rng = new BorlandLcgRng(3)
    const w = createMultiplayerWorld('peer-0', 0, false, 'Ghost')
    w.player.shields = 0
    w.player.deathCountdown = 20
    w.satellite = {
      kind: 2,
      satId: 1,
      pos: [...w.player.pos] as [number, number, number],
      ori: MP_SPAWN_CORNERS[0]!.ori,
      exploding: false,
      displayExponent: 0
    }

    // Dead player touching own satellite must NOT resurrect
    stepMultiplayer(w, {}, rng, [], [])
    expect(w.player.shields).toBe(0)
    expect(w.satellite).not.toBeNull()

    // Already-exploding own satellite must ignore incoming SAT 'collected'
    w.satellite!.exploding = true
    w.satellite!.displayExponent = 5
    stepMultiplayer(
      w,
      {},
      rng,
      [],
      [
        {
          senderPeerId: 'peer-1',
          eventSeq: 1,
          ownerPeerId: 'peer-0',
          ownerSlot: 0,
          satId: 1,
          action: 'collected'
        }
      ]
    )
    expect(w.satellite).not.toBeNull()
    expect(w.satellite?.exploding).toBe(true)
    expect(w.satellite?.displayExponent).toBe(6)
  })

  it('seals peer departure, slot reset, away state, and stale pruning inside core/multiplayer helpers', () => {
    const w = createMultiplayerWorld('self-p', 0, false, 'Ace')
    const snap = {
      slot: 1,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 10,
      pos: [100, 0, 0] as [number, number, number],
      vel: [0, 0, 0] as [number, number, number],
      ori: MP_SPAWN_CORNERS[1]!.ori,
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0] as [number, number, number],
      shots: []
    }
    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', snap)
    w.seenEvents['hit:peer-1'] = [1, 2]
    w.seenEvents['sat:peer-1'] = [3]
    w.collectedPeerSats['peer-1'] = [4]

    clearPeerSlotInWorld(w, 'peer-1', 1)
    expect(w.peers[1]).toBeNull()
    expect(w.collectedPeerSats['peer-1']).toBeUndefined()
    expect(w.seenEvents['hit:peer-1']).toEqual([1, 2])

    applyRemotePeerSnapshot(w, 'peer-1', 'Bob', snap)
    w.collectedPeerSats['peer-1'] = [5]
    removePeerFromWorld(w, 'peer-1')
    expect(w.peers[1]).toBeNull()
    expect(w.seenEvents['hit:peer-1']).toBeUndefined()
    expect(w.seenEvents['sat:peer-1']).toBeUndefined()
    expect(w.collectedPeerSats['peer-1']).toBeUndefined()

    applyRemotePeerSnapshot(w, 'peer-2', 'Cara', { ...snap, slot: 2 })
    pruneStaleWorldPeers(w, () => false)
    expect(w.peers[2]).toBeNull()

    w.satellite = {
      kind: 1,
      satId: 7,
      pos: [0, 0, 0],
      ori: MP_SPAWN_CORNERS[0]!.ori,
      exploding: false,
      displayExponent: 0
    }
    setMultiplayerAway(w, true, true)
    expect(w.away).toBe(true)
    expect(w.satellite).toBeNull()
    expect(w.player.statusOut).toBe(2)

    setMultiplayerAway(w, false)
    expect(w.away).toBe(false)
    expect(w.player.statusOut).toBe(0)
  })
})
