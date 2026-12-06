/**
 * Per-room peer telemetry, anti-spoof RPC ping/clock-offset, liveness detection, and
 * adaptive unreliable backpressure monitor built on @dimchansky/meshpost/rpc + Room.getStats().
 */

import { jsonCodec } from '@dimchansky/meshpost/channel'
import type { PeerRoute, Room } from '@dimchansky/meshpost/room'
import { createRpc, type RpcEndpoint } from '@dimchansky/meshpost/rpc'
import { isPingReq, isPingRes, type PeerRole, type PingReq, type PingRes } from './protocol'

export const PING_INTERVAL_MS = 1500
export const PING_RPC_TIMEOUT_MS = 3000
export const STATS_POLL_MS = 1000
export const LIVENESS_TIMEOUT_MS = 4000
export const BUFFER_HIGH_BYTES = 8192
export const BUFFER_LOW_BYTES = 2048

export interface MetricsClock {
  nowPerf(): number
  nowWall(): number
}

export interface MonitoredPeer {
  readonly peerId: string
  role: PeerRole
  slot: number
  away: boolean
  silent: boolean
  rttMs: number | null
  clockOffsetMs: number | null
  route: PeerRoute
  lastHeardMs: number
  sendDivider: number
}

export interface PeerMetricsHost {
  getPeer(peerId: string): MonitoredPeer | undefined
  getPeers(): Iterable<MonitoredPeer>
  getPeerCount(): number
  isLeft(): boolean
  onUpdate(): void
}

export function defaultMetricsClock(): MetricsClock {
  return {
    nowPerf: () => performance.now(),
    nowWall: () => Date.now()
  }
}

export class PeerMetricsMonitor {
  readonly clock: MetricsClock
  private room: Room | null = null
  private pingRpc: RpcEndpoint<PingReq, PingRes> | null = null
  private readonly busyUnreliable = new Set<string>()
  private readonly pingInFlight = new Map<string, Promise<number | null>>()
  private readonly lastPingRttAt = new Map<string, number>()
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private statsTimer: ReturnType<typeof setInterval> | null = null
  private statsPolling = false

  constructor(
    private readonly host: PeerMetricsHost,
    clock?: Partial<MetricsClock>
  ) {
    this.clock = { ...defaultMetricsClock(), ...clock }
  }

  attach(room: Room, signal: AbortSignal): void {
    this.detach()
    this.room = room
    const listen = { signal }

    room.onDrain((peerId, delivery) => {
      if (delivery === 'unreliable') {
        this.busyUnreliable.delete(peerId)
      }
    }, listen)

    this.pingRpc = createRpc<PingReq, PingRes>(room, 'nw-ping', {
      timeoutMs: PING_RPC_TIMEOUT_MS,
      requestCodec: jsonCodec(isPingReq),
      responseCodec: jsonCodec(isPingRes),
      maxConcurrentPerPeer: 4
    })
    this.pingRpc.handle((from) => {
      const peer = this.host.getPeer(from)
      if (peer) {
        peer.lastHeardMs = this.clock.nowPerf()
        peer.silent = false
      }
      return { serverNow: this.clock.nowWall() }
    }, listen)

    this.pingTimer = setInterval(() => this.runPingAndLivenessTick(), PING_INTERVAL_MS)
    this.statsTimer = setInterval(() => void this.pollStats(), STATS_POLL_MS)
  }

  detach(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    this.room = null
    this.pingRpc = null
    this.pingInFlight.clear()
    this.lastPingRttAt.clear()
    this.busyUnreliable.clear()
    this.statsPolling = false
  }

  onPeerLeave(peerId: string): void {
    this.busyUnreliable.delete(peerId)
    this.pingInFlight.delete(peerId)
    this.lastPingRttAt.delete(peerId)
  }

  isUnreliableBusy(peerId: string): boolean {
    return this.busyUnreliable.has(peerId)
  }

  markUnreliableBusy(peerId: string): void {
    this.busyUnreliable.add(peerId)
  }

  /**
   * Measure reliable RPC RTT & wall-clock offset against a connected peer, deduplicating
   * concurrent calls per peer and refreshing caller liveness on success.
   */
  pingPeer(peerId: string): Promise<number | null> {
    if (this.host.isLeft() || !this.pingRpc || !this.host.getPeer(peerId)) {
      return Promise.resolve(null)
    }
    const existing = this.pingInFlight.get(peerId)
    if (existing) return existing

    const room = this.room
    const rpc = this.pingRpc
    const sentPerf = this.clock.nowPerf()
    const sentWall = this.clock.nowWall()

    const task: Promise<number | null> = rpc
      .call(peerId, { sentAt: sentWall })
      .then((res) => {
        if (this.host.isLeft() || this.room !== room) return null
        const peer = this.host.getPeer(peerId)
        if (!peer) return null
        const nowPerf = this.clock.nowPerf()
        const rtt = Math.max(0, nowPerf - sentPerf)
        const rttMs = Math.round(rtt)
        peer.lastHeardMs = nowPerf
        peer.silent = false
        peer.rttMs = rttMs
        peer.clockOffsetMs = Math.round(res.serverNow - (sentWall + rtt / 2))
        this.lastPingRttAt.set(peerId, nowPerf)
        this.host.onUpdate()
        return rttMs
      })
      .catch(() => null)

    this.pingInFlight.set(peerId, task)
    void task.finally(() => {
      if (this.pingInFlight.get(peerId) === task) {
        this.pingInFlight.delete(peerId)
      }
    })
    return task
  }

  runPingAndLivenessTick(): void {
    if (this.host.isLeft() || !this.pingRpc) return
    const now = this.clock.nowPerf()

    for (const peer of this.host.getPeers()) {
      void this.pingPeer(peer.peerId)
      if (
        peer.role === 'player' &&
        peer.slot >= 0 &&
        !peer.away &&
        now - peer.lastHeardMs > LIVENESS_TIMEOUT_MS
      ) {
        peer.silent = true
      }
    }
  }

  async pollStats(): Promise<void> {
    const room = this.room
    if (!room || this.host.isLeft() || this.statsPolling || this.host.getPeerCount() === 0) return
    this.statsPolling = true
    try {
      const snapshotPeers = Array.from(this.host.getPeers())
      await Promise.allSettled(
        snapshotPeers.map(async (peer) => {
          let stats
          try {
            stats = await room.getStats(peer.peerId)
          } catch {
            return
          }
          if (
            this.host.isLeft() ||
            this.room !== room ||
            this.host.getPeer(peer.peerId) !== peer ||
            !stats
          ) {
            return
          }
          const lastPingAt = this.lastPingRttAt.get(peer.peerId)
          if (
            stats.rttMs !== null &&
            (peer.rttMs === null ||
              lastPingAt === undefined ||
              this.clock.nowPerf() - lastPingAt > LIVENESS_TIMEOUT_MS)
          ) {
            peer.rttMs = stats.rttMs
          }
          peer.route = stats.route
          if (stats.bufferedUnreliable > BUFFER_HIGH_BYTES) {
            peer.sendDivider = Math.min(4, peer.sendDivider * 2)
          } else if (stats.bufferedUnreliable < BUFFER_LOW_BYTES && peer.sendDivider > 1) {
            peer.sendDivider = Math.max(1, Math.floor(peer.sendDivider / 2))
          }
        })
      )
      if (!this.host.isLeft() && this.room === room) {
        this.host.onUpdate()
      }
    } finally {
      this.statsPolling = false
    }
  }
}
