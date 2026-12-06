import { afterEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import { createCodecChannel, jsonCodec } from '@dimchansky/meshpost/channel'
import { createIdentity } from '@dimchansky/meshpost/identity'
import { joinRoom } from '@dimchansky/meshpost/room'
import { createRpc } from '@dimchansky/meshpost/rpc'
import { createPeerState } from '@dimchansky/meshpost/state'
import { createMultiplayerWorld } from '../../src/core/multiplayer'
import {
  isPilotPresence,
  isPingReq,
  isPingRes,
  isWireCombatEvent,
  PROTO_VERSION,
  type PilotPresence,
  type PingReq,
  type PingRes
} from '../../src/net/protocol'
import { RELOAD_STATE_STORAGE_KEY, saveReloadState } from '../../src/net/reclaim'
import { NetWarsRoom } from '../../src/net/room'
import { createLoopbackNetwork } from '../helpers/rtc-loopback'

const realSetTimeout = globalThis.setTimeout

async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0))
  }
}

async function waitUntil(pred: () => boolean, maxTurns = 50): Promise<void> {
  for (let i = 0; i < maxTurns; i++) {
    if (pred()) return
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0))
  }
  expect(pred()).toBe(true)
}

describe('NetWarsRoom multi-peer constructor DI & subpath tree-shaking', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('connects two NetWarsRoom instances in pure Node via DI, claims ships, syncs state/hits/stats, and cleans up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork({ rttMs: 42, route: 'direct' })

    // Confirm zero globalThis.RTCPeerConnection exists in Node
    expect(typeof globalThis.RTCPeerConnection).toBe('undefined')

    const invite = { room: 'di-arena-01', mode: 'mqtt' as const }
    const roomA = new NetWarsRoom(invite, 'Maverick', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    const roomB = new NetWarsRoom(invite, 'Iceman', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () =>
        roomA.getUiSnapshot().peers.length === 1 &&
        roomB.getUiSnapshot().peers.length === 1 &&
        roomA.getUiSnapshot().peers[0]?.name === 'Iceman' &&
        roomB.getUiSnapshot().peers[0]?.name === 'Maverick'
    )

    // Advance past DISCOVERY_WINDOW_MS (350 ms) using fake timers in <1 ms wall time
    await vi.advanceTimersByTimeAsync(360)
    expect(roomA.getUiSnapshot().discoveryReady).toBe(true)
    expect(roomB.getUiSnapshot().discoveryReady).toBe(true)

    expect(roomA.claimSlot(0)).toBe(true)
    expect(roomB.claimSlot(1)).toBe(true)
    await waitUntil(
      () =>
        roomA.getUiSnapshot().slots[1]?.name === 'Iceman' &&
        roomB.getUiSnapshot().slots[0]?.name === 'Maverick'
    )

    // Broadcast flight state & combat hit from A -> B
    const worldA = createMultiplayerWorld(roomA.selfPeerId, 0, false, 'Maverick')

    worldA.step = 5
    worldA.player.score = 250
    worldA.player.pos = [512, 64, 1024]
    roomA.broadcastState(worldA)
    roomA.sendOutgoingEvents(
      [
        {
          victimPeerId: roomB.selfPeerId,
          victimSlot: 1,
          victimLifeId: 1,
          powered: true
        }
      ],
      []
    )
    await flushAsync(16)

    expect(roomB.getUiSnapshot().slotScores[0]).toBe(250)
    const drained = roomB.drainIncomingEvents()
    expect(drained.hits).toHaveLength(1)
    expect(drained.hits[0]?.senderName).toBe('Maverick')
    expect(drained.hits[0]?.powered).toBe(true)

    // Poll WebRTC stats via injected LoopbackRtcPeerConnection
    await roomA.pollStats()
    const peerAtA = roomA.getUiSnapshot().peers[0]!
    expect(peerAtA.rttMs).toBe(42)
    expect(peerAtA.route).toBe('direct')

    // Peer B leaves -> Peer A drops Peer B immediately and releases Slot 1
    roomB.leave()
    await waitUntil(() => roomA.getUiSnapshot().peers.length === 0)
    expect(roomA.getUiSnapshot().slots[1]).toBeNull()

    roomA.leave()
    await flushAsync(8)
    expect(net.getActivePeerConnectionCount()).toBe(0)
  })

  it('converges deterministically in 1 RTT on simultaneous slot claim race and fires onSlotEvicted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-race-02', mode: 'mqtt' as const }

    const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })

    const evictedAtA: string[] = []
    const evictedAtB: string[] = []
    roomA.onSlotEvicted = (msg) => evictedAtA.push(msg)
    roomB.onSlotEvicted = (msg) => evictedAtB.push(msg)

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
    )
    await vi.advanceTimersByTimeAsync(360)

    // Both claim Slot 0 in the same synchronous turn before microtask delivery
    expect(roomA.claimSlot(0)).toBe(true)
    expect(roomB.claimSlot(0)).toBe(true)

    await flushAsync(20)

    const expectedWinner = roomA.selfPeerId < roomB.selfPeerId ? roomA.selfPeerId : roomB.selfPeerId
    expect(roomA.getUiSnapshot().slots[0]?.peerId).toBe(expectedWinner)
    expect(roomB.getUiSnapshot().slots[0]?.peerId).toBe(expectedWinner)

    if (expectedWinner === roomA.selfPeerId) {
      expect(evictedAtA).toHaveLength(0)
      expect(evictedAtB).toHaveLength(1)
      expect(roomB.role).toBe('lobby')
    } else {
      expect(evictedAtB).toHaveLength(0)
      expect(evictedAtA).toHaveLength(1)
      expect(roomA.role).toBe('lobby')
    }

    roomA.leave()
    roomB.leave()
    await flushAsync(8)
  })

  it('retains clock-skew and decrypt-failed notices across online transitions and slot claims, and distinguishes m=tab vs stealth encryption flags', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    let capturedDiscovery: Parameters<typeof net.signaling>[0] | null = null

    const roomStealth = new NetWarsRoom(
      { room: 'stealth-room', mode: 'mqtt', password: 'secret', privateTopic: true },
      'Cipher',
      undefined,
      {
        RTCPeerConnection: net.RTCPeerConnection,
        signaling: (disc) => {
          capturedDiscovery = disc
          return net.signaling(disc)
        }
      }
    )

    await roomStealth.connect()
    await flushAsync(4)
    await vi.advanceTimersByTimeAsync(360)

    expect(roomStealth.getUiSnapshot().encrypted).toBe(true)
    expect(roomStealth.getUiSnapshot().privateTopic).toBe(true)

    // 1. Transient 'signaling-error' clears when status transitions offline -> online
    capturedDiscovery!.status('offline', 'broker drop')
    capturedDiscovery!.error?.('signaling-error', 'broker drop')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/Signaling error/i)
    capturedDiscovery!.status('online')
    expect(roomStealth.getUiSnapshot().notice).toBeNull()

    // 2. 'clock-skew' persists across realistic publicSignaling flap (offline + signaling-error -> online) AND across claimSlot / startSpectating
    capturedDiscovery!.error?.('clock-skew', 'skew > 60s')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/clock is out of sync/i)
    capturedDiscovery!.status('offline', 'relay flap')
    capturedDiscovery!.error?.('signaling-error', 'Public signaling disconnected')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/clock is out of sync/i)
    capturedDiscovery!.status('online')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/clock is out of sync/i)
    expect(roomStealth.claimSlot(0)).toBe(true)
    expect(roomStealth.getUiSnapshot().notice).toMatch(/clock is out of sync/i)
    roomStealth.startSpectating()
    expect(roomStealth.getUiSnapshot().notice).toMatch(/clock is out of sync/i)

    // 3. 'decrypt-failed' likewise survives publicSignaling flap + claimSlot
    capturedDiscovery!.error?.('decrypt-failed', 'bad auth tag')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/check the room password/i)
    capturedDiscovery!.status('offline', 'relay flap 2')
    capturedDiscovery!.error?.('signaling-error', 'Public signaling disconnected')
    capturedDiscovery!.status('online')
    expect(roomStealth.getUiSnapshot().notice).toMatch(/check the room password/i)
    expect(roomStealth.claimSlot(1)).toBe(true)
    expect(roomStealth.getUiSnapshot().notice).toMatch(/check the room password/i)

    roomStealth.leave()

    // 4. Local m=tab mode never claims E2E encryption or privateTopic even when password is set
    const roomTab = new NetWarsRoom(
      { room: 'local-tab-room', mode: 'tab', password: 'secret', privateTopic: true },
      'TabPilot',
      undefined,
      { RTCPeerConnection: net.RTCPeerConnection }
    )
    await roomTab.connect()
    expect(roomTab.getUiSnapshot().encrypted).toBe(false)
    expect(roomTab.getUiSnapshot().privateTopic).toBe(false)
    roomTab.leave()
  })

  it('verifies ECDSA P-256 DTLS-bound pilot userId across peers and safely reclaims or yields on F5 reload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const [idA, idB] = await Promise.all([createIdentity(), createIdentity()])

    // Case 1: Peer A reloads into a room where Slot 0 is still free -> reclaims with clock + 16 + 1
    const invite = { room: 'di-reclaim-04', mode: 'mqtt' as const }
    const reclaimedSlots: number[] = []
    const roomAReloaded = new NetWarsRoom(invite, 'Maverick', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idA,
      reloadState: {
        room: invite.room,
        role: 'player',
        slot: 0,
        clock: 5,
        ts: Date.now()
      }
    })
    roomAReloaded.onSlotReclaimed = (slot) => reclaimedSlots.push(slot)

    await roomAReloaded.connect()
    await flushAsync(6)
    await vi.advanceTimersByTimeAsync(360)

    const snapA1 = roomAReloaded.getUiSnapshot()
    expect(snapA1.selfUserId).toBe(idA.userId)
    expect(snapA1.selfRole).toBe('player')
    expect(snapA1.selfSlot).toBe(0)
    expect(reclaimedSlots).toEqual([0])
    expect(snapA1.slots[0]?.userId).toBe(idA.userId)
    // Observe clock(5 + 16 = 21) -> claimSeq = 22
    expect(snapA1.slots[0]?.claimSeq).toBe(22)
    expect(snapA1.notice).toMatch(/Ship 1 reclaimed/i)

    // Case 2: Peer B (who claimed Slot 1 with verified identity idB) joins -> both verify DTLS P-256 userId
    const roomB = new NetWarsRoom(invite, 'Iceman', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idB
    })
    await roomB.connect()
    await waitUntil(
      () =>
        roomAReloaded.getUiSnapshot().peers.length === 1 &&
        roomB.getUiSnapshot().peers.length === 1 &&
        roomB.getUiSnapshot().slots[0]?.userId === idA.userId
    )
    expect(roomAReloaded.getUiSnapshot().peers[0]?.userId).toBe(idB.userId)
    expect(roomB.getUiSnapshot().peers[0]?.userId).toBe(idA.userId)

    // Case 3: Lamport safety — if Peer B already claimed Slot 0 at claimSeq = 6 while Peer A reloaded
    // (even if Peer A reloads on an isolated partition and reconnects AFTER claiming at seq 22!),
    // Peer B (claimSeq 6 < 22) deterministically wins and is NEVER evicted!
    roomAReloaded.leave()
    roomB.leave()
    await flushAsync(8)

    const netBFirst = createLoopbackNetwork()
    const inviteRace = { room: 'di-reclaim-race', mode: 'mqtt' as const }
    const peerBLive = new NetWarsRoom(inviteRace, 'LiveHolder', undefined, {
      RTCPeerConnection: netBFirst.RTCPeerConnection,
      signaling: netBFirst.signaling,
      identity: idB
    })
    const evictedAtB: string[] = []
    peerBLive.onSlotEvicted = (r) => evictedAtB.push(r)

    await peerBLive.connect()
    await flushAsync(4)
    await vi.advanceTimersByTimeAsync(360)
    // Simulate room clock having been at 5 when Peer A pressed F5, then Peer B claiming Slot 0 at seq 6
    expect(peerBLive.claimSlot(0)).toBe(true)

    const peerAReloading = new NetWarsRoom(inviteRace, 'Reloader', undefined, {
      RTCPeerConnection: netBFirst.RTCPeerConnection,
      signaling: netBFirst.signaling,
      identity: idA,
      reloadState: {
        room: inviteRace.room,
        role: 'player',
        slot: 0,
        clock: 5,
        ts: Date.now()
      }
    })
    const reclaimedRace: number[] = []
    peerAReloading.onSlotReclaimed = (s) => reclaimedRace.push(s)

    await peerAReloading.connect()
    await waitUntil(
      () =>
        peerAReloading.getUiSnapshot().peers.length === 1 &&
        peerAReloading.getUiSnapshot().slots[0]?.peerId === peerBLive.selfPeerId
    )
    await vi.advanceTimersByTimeAsync(360)

    expect(evictedAtB).toHaveLength(0)
    expect(reclaimedRace).toHaveLength(0)
    expect(peerBLive.role).toBe('player')
    expect(peerBLive.slot).toBe(0)
    expect(peerAReloading.role).toBe('lobby')
    expect(peerAReloading.getUiSnapshot().notice).toMatch(/claimed while reloading/i)

    peerAReloading.leave()
    peerBLive.leave()
    await flushAsync(8)
  })

  it('replicates presence via createPeerState: late hydration, coalesced same-slot re-claim reset, name/away score preservation, reload non-inflation, incompatible & clear handling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-peerstate-05', mode: 'mqtt' as const }

    const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
    )
    await vi.advanceTimersByTimeAsync(360)

    // 1. Peer A claims Slot 0 (claimSeq = 1) and streams MSG_STATE at step 1200, score 500
    expect(roomA.claimSlot(0)).toBe(true)
    const worldA = createMultiplayerWorld(roomA.selfPeerId, 0, false, 'Alpha')
    const worldB = createMultiplayerWorld(roomB.selfPeerId, -1, true, 'Bravo')
    roomB.startSpectating()
    await waitUntil(() => roomB.getUiSnapshot().slots[0]?.name === 'Alpha')

    worldA.step = 1200
    worldA.player.score = 500
    roomA.broadcastState(worldA)
    await waitUntil(() => roomB.getUiSnapshot().slotScores[0] === 500)
    roomB.advancePeerInterpolation(performance.now())
    roomB.syncWorld(worldB)
    expect(worldB.peers[0]?.peerId).toBe(roomA.selfPeerId)
    worldB.collectedPeerSats[roomA.selfPeerId] = [1]

    // 2. Live setPlayerName() and setAway() keep slot & claimSeq unchanged -> score & lastStateStep preserved!
    //    Also verify setAway(true) does NOT mutate worldA mid-frame, and syncWorld(worldA) clears
    //    worldA.satellite + reconciles worldA.away and statusOut (away=2, live=0, dead=1).
    worldA.satellite = {
      kind: 1,
      satId: 7,
      pos: [10, 20, 30],
      ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
      displayExponent: 0,
      exploding: false
    }
    roomA.setPlayerName('AlphaPrime')
    roomA.setAway(true)
    expect(worldA.satellite).not.toBeNull() // No async mid-frame mutation!
    expect(worldA.away).toBe(false)
    await waitUntil(
      () =>
        roomB.getUiSnapshot().peers[0]?.name === 'AlphaPrime' &&
        roomB.getUiSnapshot().peers[0]?.away === true
    )
    expect(roomB.getUiSnapshot().slotScores[0]).toBe(500)
    expect(roomB.getUiSnapshot().peers[0]?.lastStateStep).toBe(1200)
    // Tick while away: clears satellite, sets away=true and statusOut=2
    roomA.syncWorld(worldA)
    expect(worldA.satellite).toBeNull()
    expect(worldA.away).toBe(true)
    expect(worldA.player.statusOut).toBe(2)

    // Return from away with shields > 0: sets away=false and statusOut=0
    roomA.setAway(false)
    await waitUntil(() => roomB.getUiSnapshot().peers[0]?.away === false)
    expect(roomB.getUiSnapshot().slotScores[0]).toBe(500)
    expect(roomB.getUiSnapshot().peers[0]?.lastStateStep).toBe(1200)
    roomA.syncWorld(worldA)
    expect(worldA.away).toBe(false)
    expect(worldA.player.statusOut).toBe(0)

    // Return from away while dead (shields <= 0): reconciles statusOut=1
    const origShields = worldA.player.shields
    worldA.player.shields = 0
    roomA.setAway(true)
    roomA.syncWorld(worldA)
    expect(worldA.away).toBe(true)
    expect(worldA.player.statusOut).toBe(2)
    roomA.setAway(false)
    roomA.syncWorld(worldA)
    expect(worldA.away).toBe(false)
    expect(worldA.player.statusOut).toBe(1)
    worldA.player.shields = origShields
    worldA.player.statusOut = 0

    // 3. True coalesced same-slot re-claim (claimSlot(0) directly while holding Slot 0 -> claimSeq 1 -> 2
    //    with NO intermediate 'lobby' frame!): Peer B queues reset and applies it strictly in syncWorld!
    expect(roomA.claimSlot(0)).toBe(true)
    await waitUntil(() => roomB.getUiSnapshot().slots[0]?.claimSeq === 2)
    expect(roomB.getUiSnapshot().slotScores[0]).toBe(0)
    expect(roomB.getUiSnapshot().peers[0]?.lastStateStep).toBe(0)
    // World is untouched asynchronously until tick-boundary syncWorld() runs:
    expect(worldB.peers[0]?.peerId).toBe(roomA.selfPeerId)
    expect(worldB.collectedPeerSats[roomA.selfPeerId]).toEqual([1])
    roomB.syncWorld(worldB)
    expect(worldB.peers[0]).toBeNull()
    expect(worldB.collectedPeerSats[roomA.selfPeerId]).toBeUndefined()
    worldA.step = 1
    worldA.player.score = 100
    roomA.broadcastState(worldA)
    await waitUntil(() => roomB.getUiSnapshot().slotScores[0] === 100)

    // 4. Late-joiner Peer C joins after Peer A is already flying -> automatically hydrated via PeerState
    const roomC = new NetWarsRoom(invite, 'Charlie', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    await roomC.connect()
    await waitUntil(
      () =>
        roomC.getUiSnapshot().peers.length === 2 &&
        roomC.getUiSnapshot().slots[0]?.name === 'AlphaPrime' &&
        roomC.getUiSnapshot().peers.some((p) => p.name === 'Bravo' && p.role === 'spectator')
    )

    // 5. Raw PeerState peer: incompatible protocol version releases any previously held slot,
    //    and live presence.clear() releases slot cleanly without disconnecting peer
    const rawRoom = joinRoom(invite.room, {
      appId: 'netwars-206',
      signaling: net.signaling,
      RTCPeerConnection: net.RTCPeerConnection
    })
    const rawPresence = createPeerState<PilotPresence>(rawRoom, 'nw-presence', {
      delivery: 'reliable',
      codec: jsonCodec(isPilotPresence),
      initial: {
        v: PROTO_VERSION,
        hz: 18,
        name: 'Rogue',
        role: 'player',
        slot: 3,
        claimSeq: 5,
        away: false
      }
    })
    await waitUntil(() => roomA.getUiSnapshot().slots[3]?.name === 'Rogue')

    // Live presence.clear() -> releases Slot 3 while peer stays connected in Lobby
    rawPresence.clear()
    await waitUntil(() => roomA.getUiSnapshot().slots[3] === null)
    expect(
      roomA.getUiSnapshot().peers.some((p) => p.peerId === rawRoom.id && p.role === 'lobby')
    ).toBe(true)

    // Re-claim Slot 3 then switch to incompatible protocol v1 -> slot released & compatible === false
    rawPresence.set({
      v: PROTO_VERSION,
      hz: 18,
      name: 'Rogue',
      role: 'player',
      slot: 3,
      claimSeq: 6,
      away: false
    })
    await waitUntil(() => roomA.getUiSnapshot().slots[3]?.name === 'Rogue')
    rawPresence.set({
      v: 1,
      hz: 18,
      name: 'Rogue',
      role: 'player',
      slot: 3,
      claimSeq: 7,
      away: false
    })
    await waitUntil(
      () =>
        roomA.getUiSnapshot().slots[3] === null &&
        roomA.getUiSnapshot().peers.some((p) => p.peerId === rawRoom.id && p.compatible === false)
    )

    // 6. Departing peers leave zero zombies in peers Map
    rawPresence.close()
    rawRoom.leave()
    roomC.leave()
    roomB.leave()
    await waitUntil(() => roomA.getUiSnapshot().peers.length === 0)
    expect(roomA.getUiSnapshot().slots[3]).toBeNull()
    roomA.leave()
    await flushAsync(8)

    // 7. F5 Reload Lamport non-inflation: Peer A reloads (clock: 5) into Lobby alongside live Peer B;
    //    Peer A's initial PeerState MUST NOT inflate Peer B's clock (+16 stays deferred until auto-reclaim).
    const netReload = createLoopbackNetwork()
    const reloadInvite = { room: 'di-reload-no-inflate', mode: 'mqtt' as const }
    const liveB = new NetWarsRoom(reloadInvite, 'LiveB', undefined, {
      RTCPeerConnection: netReload.RTCPeerConnection,
      signaling: netReload.signaling
    })
    await liveB.connect()
    await flushAsync(4)
    await vi.advanceTimersByTimeAsync(360)

    const reloadA = new NetWarsRoom(reloadInvite, 'ReloadA', undefined, {
      RTCPeerConnection: netReload.RTCPeerConnection,
      signaling: netReload.signaling,
      reloadState: {
        room: reloadInvite.room,
        role: 'player',
        slot: 0,
        clock: 5,
        ts: Date.now()
      }
    })
    await reloadA.connect()
    await waitUntil(
      () =>
        liveB.getUiSnapshot().peers.length === 1 &&
        liveB.getUiSnapshot().peers[0]?.name === 'ReloadA'
    )

    // LiveB claims Slot 0 DURING ReloadA's 350 ms discovery window -> claimSeq must be <= 6 (not 22!)
    expect(liveB.claimSlot(0)).toBe(true)
    expect(liveB.getUiSnapshot().slots[0]?.claimSeq).toBeLessThanOrEqual(6)

    await vi.advanceTimersByTimeAsync(360)
    expect(liveB.role).toBe('player')
    expect(liveB.slot).toBe(0)
    expect(reloadA.role).toBe('lobby')

    reloadA.leave()
    liveB.leave()
    await flushAsync(8)
  })

  it('delivers lossless nw-combat events and runs nw-ping RPC with clock-offset detection, liveness refresh, deduplication, and clean RpcError handling', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance']
    })
    const net = createLoopbackNetwork({ rttMs: 42, route: 'direct' })
    const invite = { room: 'di-codec-rpc-06', mode: 'mqtt' as const }

    const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
    )
    await vi.advanceTimersByTimeAsync(360)

    // 1. Lossless nw-combat delivery with arbitrary non-UUID victimPeerId / ownerPeerId
    expect(roomA.claimSlot(0)).toBe(true)
    expect(roomB.claimSlot(1)).toBe(true)
    await waitUntil(
      () =>
        roomA.getUiSnapshot().slots[1]?.name === 'Bravo' &&
        roomB.getUiSnapshot().slots[0]?.name === 'Alpha'
    )
    roomA.sendOutgoingEvents(
      [
        {
          victimPeerId: 'custom-non-uuid-victim-id-99',
          victimSlot: 1,
          victimLifeId: 3,
          powered: true
        }
      ],
      [
        {
          ownerPeerId: 'custom-non-uuid-owner-id-77',
          ownerSlot: 0,
          satId: 12,
          action: 'collected'
        }
      ]
    )
    await flushAsync(12)
    const combat = roomB.drainIncomingEvents()
    expect(combat.hits).toHaveLength(1)
    expect(combat.hits[0]?.victimPeerId).toBe('custom-non-uuid-victim-id-99')
    expect(combat.sats).toHaveLength(1)
    expect(combat.sats[0]?.ownerPeerId).toBe('custom-non-uuid-owner-id-77')

    // 2. pingInFlight deduplication: concurrent calls to same peer return identical Promise
    const p1 = roomA.pingPeer(roomB.selfPeerId)
    const p2 = roomA.pingPeer(roomB.selfPeerId)
    expect(p1).toBe(p2)
    const rtt1 = await p1
    expect(rtt1).not.toBeNull()
    expect(roomA.getUiSnapshot().peers[0]?.rttMs).toBe(rtt1)

    // pollStats() does NOT overwrite fresh nw-ping RTT (42 ms from loopback vs 0 ms RPC RTT)
    await roomA.pollStats()
    expect(roomA.getUiSnapshot().peers[0]?.rttMs).toBe(rtt1)
    expect(roomA.getUiSnapshot().peers[0]?.route).toBe('direct')

    // 3. Raw skewed responder (+60s clock) -> clockOffsetMs > 45_000 detected cleanly
    const skewedRoom = joinRoom(invite.room, {
      appId: 'netwars-206',
      signaling: net.signaling,
      RTCPeerConnection: net.RTCPeerConnection
    })
    const skewedPresence = createPeerState<PilotPresence>(skewedRoom, 'nw-presence', {
      delivery: 'reliable',
      codec: jsonCodec(isPilotPresence),
      initial: {
        v: PROTO_VERSION,
        hz: 18,
        name: 'Skewed',
        role: 'lobby',
        slot: -1,
        claimSeq: 0,
        away: false
      }
    })
    const skewedRpc = createRpc<PingReq, PingRes>(skewedRoom, 'nw-ping', {
      requestCodec: jsonCodec(isPingReq),
      responseCodec: jsonCodec(isPingRes)
    })
    skewedRpc.handle(() => ({ serverNow: Date.now() + 60_000 }))
    await waitUntil(() => roomA.getUiSnapshot().peers.some((p) => p.peerId === skewedRoom.id))

    const skewedRtt = await roomA.pingPeer(skewedRoom.id)
    expect(skewedRtt).not.toBeNull()
    const skewedInfo = roomA.getUiSnapshot().peers.find((p) => p.peerId === skewedRoom.id)!
    expect(skewedInfo.clockOffsetMs).not.toBeNull()
    expect(Math.abs(skewedInfo.clockOffsetMs!)).toBeGreaterThan(45_000)

    // Non-player (Lobby) peer attempting to spoof nw-combat events must be rejected by roomA
    const skewedCombat = createCodecChannel(skewedRoom, 'nw-combat', jsonCodec(isWireCombatEvent), {
      delivery: 'reliable'
    })
    skewedCombat.send({
      kind: 'hit',
      eventSeq: 1,
      victimPeerId: roomA.selfPeerId,
      victimSlot: 0,
      victimLifeId: 1,
      powered: true
    })
    await flushAsync(8)
    expect(roomA.drainIncomingEvents()).toEqual({ hits: [], sats: [] })

    // 4. Raw hanging player peer (holds Slot 2, never replies to nw-ping):
    //    advancing > 4500 ms proves responding Bravo stays silent === false (heartbeat keeps it alive!),
    //    while hanging peer hits 3000 ms RPC timeout cleanly (resolves null) AND transitions to silent === true!
    const hangingRoom = joinRoom(invite.room, {
      appId: 'netwars-206',
      signaling: net.signaling,
      RTCPeerConnection: net.RTCPeerConnection
    })
    const hangingPresence = createPeerState<PilotPresence>(hangingRoom, 'nw-presence', {
      delivery: 'reliable',
      codec: jsonCodec(isPilotPresence),
      initial: {
        v: PROTO_VERSION,
        hz: 18,
        name: 'Hanging',
        role: 'player',
        slot: 2,
        claimSeq: 50,
        away: false
      }
    })
    const hangingRpc = createRpc<PingReq, PingRes>(hangingRoom, 'nw-ping', {
      requestCodec: jsonCodec(isPingReq),
      responseCodec: jsonCodec(isPingRes)
    })
    hangingRpc.handle(() => new Promise<PingRes>(() => {}))
    await waitUntil(() =>
      roomA
        .getUiSnapshot()
        .peers.some((p) => p.peerId === hangingRoom.id && p.role === 'player' && p.slot === 2)
    )

    const timeoutPing = roomA.pingPeer(hangingRoom.id)
    await vi.advanceTimersByTimeAsync(4600)
    await flushAsync(8)
    expect(await timeoutPing).toBeNull()

    const snapAfterSilence = roomA.getUiSnapshot()
    expect(snapAfterSilence.peers.find((p) => p.peerId === roomB.selfPeerId)?.silent).toBe(false)
    expect(snapAfterSilence.peers.find((p) => p.peerId === hangingRoom.id)?.silent).toBe(true)

    // 5. Mid-call disconnect ('disconnected') & room.leave() ('aborted'/'closed') resolve cleanly to null
    const disconnectPing = roomA.pingPeer(hangingRoom.id)
    hangingRpc.close()
    hangingPresence.close()
    hangingRoom.leave()
    await flushAsync(8)
    expect(await disconnectPing).toBeNull()

    const leavePing = roomA.pingPeer(roomB.selfPeerId)
    roomA.leave()
    expect(await leavePing).toBeNull()

    skewedRpc.close()
    skewedPresence.close()
    skewedRoom.leave()
    roomB.leave()
    await flushAsync(8)
  })

  it('queues peer departure world cleanup for syncWorld() and owns persisted reload-state clearing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-tick-seam', mode: 'mqtt' as const }

    const map = new Map<string, string>()
    const fakeSession = {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (k: string) => map.get(k) ?? null,
      key: (i: number) => [...map.keys()][i] ?? null,
      removeItem: (k: string) => map.delete(k),
      setItem: (k: string, v: string) => map.set(k, v)
    } as Storage
    const origSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: fakeSession })
    try {
      const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
        RTCPeerConnection: net.RTCPeerConnection,
        signaling: net.signaling,
        reloadState: null
      })
      const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
        RTCPeerConnection: net.RTCPeerConnection,
        signaling: net.signaling
      })

      await Promise.all([roomA.connect(), roomB.connect()])
      await waitUntil(
        () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
      )
      await vi.advanceTimersByTimeAsync(360)

      expect(roomA.claimSlot(0)).toBe(true)
      roomB.startSpectating()
      await waitUntil(() => roomB.getUiSnapshot().slots[0]?.name === 'Alpha')

      const peerAId = roomA.selfPeerId
      const worldA = createMultiplayerWorld(peerAId, 0, false, 'Alpha')
      const worldB = createMultiplayerWorld(roomB.selfPeerId, -1, true, 'Bravo')
      worldA.step = 5
      roomA.broadcastState(worldA)
      await flushAsync(8)
      roomB.advancePeerInterpolation(performance.now())
      roomB.syncWorld(worldB)
      expect(worldB.peers[0]?.peerId).toBe(peerAId)
      worldB.seenEvents[`hit:${peerAId}`] = [1]
      worldB.seenEvents[`sat:${peerAId}`] = [2]
      worldB.collectedPeerSats[peerAId] = [3]

      // Leaving roomA with injected reloadState: null leaves sessionStorage untouched
      saveReloadState({ room: invite.room, role: 'spectator', slot: -1, clock: 1 }, fakeSession)
      roomA.leave()
      expect(fakeSession.getItem(RELOAD_STATE_STORAGE_KEY)).not.toBeNull()

      await waitUntil(() => roomB.getUiSnapshot().peers.length === 0)
      // Departure does not mutate worldB before syncWorld(), then clears slot & seenEvents on tick
      expect(worldB.peers[0]?.peerId).toBe(peerAId)
      roomB.syncWorld(worldB)
      expect(worldB.peers[0]).toBeNull()
      expect(worldB.seenEvents[`hit:${peerAId}`]).toBeUndefined()
      expect(worldB.seenEvents[`sat:${peerAId}`]).toBeUndefined()
      expect(worldB.collectedPeerSats[peerAId]).toBeUndefined()

      // releaseToLobby() on roomB (non-injected reloadState) clears persisted sessionStorage entry
      roomB.releaseToLobby()
      expect(fakeSession.getItem(RELOAD_STATE_STORAGE_KEY)).toBeNull()

      // leave() also clears persisted sessionStorage entry
      saveReloadState({ room: invite.room, role: 'spectator', slot: -1, clock: 2 }, fakeSession)
      roomB.leave()
      expect(fakeSession.getItem(RELOAD_STATE_STORAGE_KEY)).toBeNull()
      await flushAsync(8)
    } finally {
      if (origSession) Object.defineProperty(globalThis, 'sessionStorage', origSession)
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage
    }
  })

  it('caps pending combat queues, ignores combat events while spectating, guards double connect(), and deduplicates concurrent pollStats()', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-combat-cap', mode: 'mqtt' as const }

    const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: null,
      reloadState: null
    })
    // Pre-connect snapshot respects injected deps.identity: null (never leaks global pilotIdentityStore)
    expect(roomA.getUiSnapshot().selfUserId).toBeNull()
    const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      reloadState: null
    })

    try {
      await Promise.all([roomA.connect(), roomB.connect()])
      // Calling connect() a second time is a safe no-op (keeps original peerId & timers)
      const originalPeerId = roomA.selfPeerId
      await roomA.connect()
      expect(roomA.selfPeerId).toBe(originalPeerId)

      await waitUntil(
        () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
      )
      await vi.advanceTimersByTimeAsync(360)

      expect(roomA.claimSlot(0)).toBe(true)
      roomB.startSpectating()
      await waitUntil(
        () =>
          roomA.getUiSnapshot().peers[0]?.role === 'spectator' &&
          roomB.getUiSnapshot().slots[0]?.name === 'Alpha'
      )

      // 1. Spectator ignores incoming combat events completely
      roomA.sendOutgoingEvents(
        [
          {
            victimPeerId: roomB.selfPeerId,
            victimSlot: 1,
            victimLifeId: 1,
            powered: false
          }
        ],
        [
          {
            ownerPeerId: roomB.selfPeerId,
            ownerSlot: 1,
            satId: 1,
            action: 'shot'
          }
        ]
      )
      await flushAsync(8)
      expect(roomB.drainIncomingEvents()).toEqual({ hits: [], sats: [] })

      // 2. Active player caps pendingHits & pendingSats at 64 each under flood
      roomB.releaseToLobby()
      expect(roomB.claimSlot(1)).toBe(true)
      await waitUntil(() => roomA.getUiSnapshot().slots[1]?.name === 'Bravo')

      const hitBatch = Array.from({ length: 80 }, () => ({
        victimPeerId: roomB.selfPeerId,
        victimSlot: 1,
        victimLifeId: 1,
        powered: false
      }))
      const satBatch = Array.from({ length: 80 }, (_, idx) => ({
        ownerPeerId: roomB.selfPeerId,
        ownerSlot: 1,
        satId: idx + 1,
        action: 'shot' as const
      }))
      roomA.sendOutgoingEvents(hitBatch, satBatch)
      await flushAsync(12)
      const drained = roomB.drainIncomingEvents()
      expect(drained.hits).toHaveLength(64)
      expect(drained.sats).toHaveLength(64)

      // 3. Concurrent pollStats() invocations are re-entrancy guarded and never throw
      await Promise.all([roomA.pollStats(), roomA.pollStats()])
      expect(roomA.getUiSnapshot().peers[0]?.route).toBe('direct')
    } finally {
      roomA.leave()
      roomB.leave()
      await flushAsync(8)
    }
  })

  it('excludes unused @dimchansky/meshpost subpaths (blob, manual) from the Rollup meshpost chunk', async () => {
    const output = await build({
      logLevel: 'silent',
      build: {
        write: false,
        minify: false,
        sourcemap: false
      }
    })
    const bundles = Array.isArray(output) ? output : [output]
    const chunks = bundles.flatMap((b) => ('output' in b ? b.output : []))
    const meshpostChunk = chunks.find((item) => item.type === 'chunk' && item.name === 'meshpost')
    expect(meshpostChunk).toBeDefined()
    if (meshpostChunk && meshpostChunk.type === 'chunk') {
      const moduleIds = Object.keys(meshpostChunk.modules).map((id) => id.replaceAll('\\', '/'))
      expect(moduleIds.some((id) => id.endsWith('/dist/room.js'))).toBe(true)
      expect(moduleIds.some((id) => id.endsWith('/dist/index.js'))).toBe(false)
      expect(moduleIds.some((id) => id.endsWith('/dist/blob.js'))).toBe(false)
      expect(moduleIds.some((id) => id.endsWith('/dist/manual.js'))).toBe(false)
    }
  })
})
