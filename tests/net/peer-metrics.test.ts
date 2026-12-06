import { describe, expect, it, vi } from 'vitest'
import type { PeerStats, Room } from '@dimchansky/meshpost/room'
import {
  BUFFER_HIGH_BYTES,
  BUFFER_LOW_BYTES,
  LIVENESS_TIMEOUT_MS,
  PeerMetricsMonitor,
  type MonitoredPeer
} from '../../src/net/peer-metrics'
import { createLoopbackNetwork } from '../helpers/rtc-loopback'
import { joinRoom } from '@dimchansky/meshpost/room'

function makePeer(peerId: string, lastHeardMs = 0): MonitoredPeer {
  return {
    peerId,
    role: 'player',
    slot: 0,
    away: false,
    silent: false,
    rttMs: null,
    clockOffsetMs: null,
    route: 'unknown',
    lastHeardMs,
    sendDivider: 1
  }
}

describe('PeerMetricsMonitor deterministic telemetry, liveness & throttling', () => {
  it('measures RPC ping RTT + clock offset, deduplicates concurrent pings, and marks silent peers past LIVENESS_TIMEOUT_MS', async () => {
    const net = createLoopbackNetwork()
    let perfA = 1000
    let wallA = 50_000
    const perfB = 2000
    const wallB = 50_250 // +250 ms ahead of A

    const roomA = joinRoom('metrics-room-1', {
      signaling: net.signaling,
      RTCPeerConnection: net.RTCPeerConnection
    })
    const roomB = joinRoom('metrics-room-1', {
      signaling: net.signaling,
      RTCPeerConnection: net.RTCPeerConnection
    })

    const peersA = new Map<string, MonitoredPeer>()
    const peersB = new Map<string, MonitoredPeer>()
    const updatesA = vi.fn()

    const monA = new PeerMetricsMonitor(
      {
        getPeer: (id) => peersA.get(id),
        getPeers: () => peersA.values(),
        getPeerCount: () => peersA.size,
        isLeft: () => false,
        onUpdate: updatesA
      },
      { nowPerf: () => perfA, nowWall: () => wallA }
    )
    const monB = new PeerMetricsMonitor(
      {
        getPeer: (id) => peersB.get(id),
        getPeers: () => peersB.values(),
        getPeerCount: () => peersB.size,
        isLeft: () => false,
        onUpdate: () => {}
      },
      { nowPerf: () => perfB, nowWall: () => wallB }
    )

    const ac = new AbortController()
    try {
      monA.attach(roomA, ac.signal)
      monB.attach(roomB, ac.signal)

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('connect timeout')), 3000)
        const check = () => {
          if (roomA.peers.length === 1 && roomB.peers.length === 1) {
            clearTimeout(timer)
            resolve()
          }
        }
        roomA.onPeerJoin(check)
        roomB.onPeerJoin(check)
        check()
      })

      const peerB = makePeer(roomB.id, perfA)
      const peerA = makePeer(roomA.id, perfB)
      peersA.set(roomB.id, peerB)
      peersB.set(roomA.id, peerA)

      // Concurrent pingPeer calls share one in-flight promise
      const p1 = monA.pingPeer(roomB.id)
      const p2 = monA.pingPeer(roomB.id)
      expect(p1).toBe(p2)
      // Simulate 40 ms elapsed while RPC round-trips
      perfA += 40
      const rtt = await p1
      expect(rtt).toBe(40)
      expect(peerB.rttMs).toBe(40)
      // clockOffsetMs = round(50_250 - (50_000 + 40/2)) = 230
      expect(peerB.clockOffsetMs).toBe(230)
      expect(peerB.silent).toBe(false)
      expect(updatesA).toHaveBeenCalled()

      // Advance clock beyond LIVENESS_TIMEOUT_MS without hearing from peer -> marked silent
      perfA += LIVENESS_TIMEOUT_MS + 10
      wallA += LIVENESS_TIMEOUT_MS + 10
      monA.runPingAndLivenessTick()
      expect(peerB.silent).toBe(true)

      // Clear unreliable busy state on peer leave
      monA.markUnreliableBusy(roomB.id)
      expect(monA.isUnreliableBusy(roomB.id)).toBe(true)
      monA.onPeerLeave(roomB.id)
      expect(monA.isUnreliableBusy(roomB.id)).toBe(false)
    } finally {
      ac.abort()
      monA.detach()
      monB.detach()
      roomA.leave()
      roomB.leave()
    }
  })

  it('adaptively scales sendDivider, falls back to getStats RTT when stale, and guards concurrent pollStats()', async () => {
    let perfNow = 1000
    const peer = makePeer('p1', 1000)
    const peers = new Map<string, MonitoredPeer>([['p1', peer]])
    let resolveStats!: (s: PeerStats | null) => void
    let statsCalls = 0

    const fakeRoom = {
      id: 'self',
      peers: ['p1'],
      onDrain: vi.fn(() => () => {}),
      onPacket: vi.fn(() => () => {}),
      onPeerLeave: vi.fn(() => () => {}),
      send: vi.fn(() => new Map()),
      getStats: vi.fn(
        () =>
          new Promise<PeerStats | null>((resolve) => {
            statsCalls += 1
            resolveStats = resolve
          })
      )
    } as unknown as Room

    const updates = vi.fn()
    const mon = new PeerMetricsMonitor(
      {
        getPeer: (id) => peers.get(id),
        getPeers: () => peers.values(),
        getPeerCount: () => peers.size,
        isLeft: () => false,
        onUpdate: updates
      },
      { nowPerf: () => perfNow, nowWall: () => 0 }
    )
    const ac = new AbortController()
    mon.attach(fakeRoom, ac.signal)

    try {
      // Concurrent pollStats() while first is in-flight is ignored
      const first = mon.pollStats()
      const second = mon.pollStats()
      expect(statsCalls).toBe(1)

      resolveStats({
        rttMs: 55,
        route: 'relay',
        bytesSent: 0,
        bytesReceived: 0,
        bufferedUnreliable: BUFFER_HIGH_BYTES + 1,
        bufferedReliable: 0
      })
      await Promise.all([first, second])
      expect(peer.rttMs).toBe(55)
      expect(peer.route).toBe('relay')
      expect(peer.sendDivider).toBe(2)

      // Low buffer steps sendDivider back down to 1
      perfNow += 2000
      const third = mon.pollStats()
      resolveStats({
        rttMs: 30,
        route: 'direct',
        bytesSent: 0,
        bytesReceived: 0,
        bufferedUnreliable: BUFFER_LOW_BYTES - 1,
        bufferedReliable: 0
      })
      await third
      expect(peer.rttMs).toBe(30)
      expect(peer.route).toBe('direct')
      expect(peer.sendDivider).toBe(1)
    } finally {
      ac.abort()
      mon.detach()
    }
  })
})
