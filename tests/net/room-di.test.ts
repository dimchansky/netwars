import { afterEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import { createMultiplayerWorld } from '../../src/core/multiplayer'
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
    const worldB = createMultiplayerWorld(roomB.selfPeerId, 1, false, 'Iceman')
    roomA.attachWorld(worldA)
    roomB.attachWorld(worldB)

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
    const meshpostChunk = chunks.find(
      (item) => item.type === 'chunk' && item.name === 'meshpost'
    )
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
