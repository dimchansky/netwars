/**
 * Serverless P2P room adapter built on @dimchansky/meshpost (ADR-005).
 *
 * - Supports up to 32 peers (4 active players + up to 28 spectators/lobby visitors).
 * - Uses single-responsibility logical channels:
 *   `nw-presence` (reliable PeerState<PilotPresence>),
 *   `nw-state` (unreliable CodecChannel<WireStateSnapshot>),
 *   `nw-combat` (reliable CodecChannel<WireCombatEvent>), and
 *   `nw-ping` (reliable anti-spoof RpcEndpoint<PingReq, PingRes>).
 * - Lamport logical clock + lexicographical peerId tie-break via SlotRegistry.
 * - Prioritized STATE cadence + meshpost busy/onDrain + periodic getStats() adaptive throttling.
 * - Automatic PeerState hydration, 1500 ms RPC ping + clock-offset detection, 4000 ms liveness
 *   timeout, and clean Lobby return on >5s hidden-tab or bfcache reconnect.
 */

import { createCodecChannel, jsonCodec, type CodecChannel } from '@dimchansky/meshpost/channel'
import type { PeerIdentity } from '@dimchansky/meshpost/identity'
import type { PublicTransportEvent } from '@dimchansky/meshpost/public'
import {
  joinRoom,
  type PeerRoute,
  type Room,
  type RoomError,
  type RoomErrorCode,
  type RTCPeerConnectionConstructor
} from '@dimchansky/meshpost/room'
import { createRpc, type RpcEndpoint } from '@dimchansky/meshpost/rpc'
import type {
  Signaling,
  SignalingState,
  WebSocketConstructor
} from '@dimchansky/meshpost/signaling'
import {
  createPeerState,
  type PeerState,
  type PeerStateChangeReason
} from '@dimchansky/meshpost/state'
import { fetchTurnCredentials } from '@dimchansky/meshpost/turn'
import { SINGLE_PLAYER_HZ } from '../core/constants'
import {
  applyRemotePeerSnapshot,
  type IncomingHitEvent,
  type IncomingSatEvent,
  type MultiplayerWorldState,
  type OutgoingHitEvent,
  type OutgoingSatEvent
} from '../core/multiplayer'
import { PeerInterpolationManager, type SampledPeerState } from './jitter'
import { loadOrCreatePilotIdentity, pilotIdentityStore } from './identity'
import {
  canUseWebCrypto,
  type InviteParams,
  type RoomStepRateHz,
  type SignalingMode
} from './invite'
import {
  clearReloadState,
  consumeReloadState,
  saveReloadState,
  type SavedReloadState
} from './reclaim'
import { RoomVoiceController, type VoiceView } from './room-voice'
import {
  createTransportTracker,
  resolveNetWarsSignaling,
  type SignalingTransportStatus
} from './signaling'
import {
  isPilotPresence,
  isPingReq,
  isPingRes,
  isWireCombatEvent,
  PROTO_VERSION,
  stateCodec,
  type PeerRole,
  type PilotPresence,
  type PingReq,
  type PingRes,
  type WireActiveShot,
  type WireCombatEvent,
  type WireStateSnapshot
} from './protocol'
import { SlotRegistry, type SlotHolder } from './slots'

export interface PeerInfo {
  peerId: string
  userId: string | null
  name: string
  role: PeerRole
  slot: number
  lastClaimSeq: number
  away: boolean
  silent: boolean
  compatible: boolean
  incompatibleReason: string | null
  rttMs: number | null
  clockOffsetMs: number | null
  route: PeerRoute
  lastHeardMs: number
  lastStateStep: number
  lastScore: number
  sendDivider: number
}

export type { SignalingTransportStatus }

export interface RoomUiSnapshot {
  roomName: string
  selfPeerId: string
  selfUserId: string | null
  signalingMode: SignalingMode
  signalingState: SignalingState
  signalingTransports: readonly SignalingTransportStatus[]
  encrypted: boolean
  privateTopic: boolean
  turnStatus: 'off' | 'loading' | 'active' | 'fallback'
  turnMessage: string | null
  stepRateHz: RoomStepRateHz
  stepRateLocked: boolean
  discoveryReady: boolean
  selfRole: PeerRole
  selfSlot: number
  slots: (SlotHolder | null)[]
  slotScores: [number, number, number, number]
  peers: PeerInfo[]
  notice: string | null
  voice: VoiceView
}

const DISCOVERY_WINDOW_MS = 350
const DISCOVERY_MAX_WAIT_MS = 2000
const PING_INTERVAL_MS = 1500
const PING_RPC_TIMEOUT_MS = 3000
const STATS_POLL_MS = 1000
const LIVENESS_TIMEOUT_MS = 4000
const BUFFER_HIGH_BYTES = 8192
const BUFFER_LOW_BYTES = 2048
const MAX_PENDING_COMBAT_EVENTS = 64

export interface RoomRuntimeDeps {
  RTCPeerConnection?: RTCPeerConnectionConstructor
  WebSocket?: WebSocketConstructor
  signaling?: Signaling
  identity?: PeerIdentity | null
  reloadState?: SavedReloadState | null
  voicePrefsStorage?: Storage | null
}

/** Map a Meshpost RoomError to an actionable user-facing notice string. */
export function formatRoomError(err: RoomError): string {
  switch (err.code) {
    case 'decrypt-failed':
      return 'Unable to decrypt room messages — check the room password.'
    case 'clock-skew':
      return 'Device clock is out of sync (>60s skew) — enable automatic date & time in system settings to join encrypted rooms.'
    case 'auth-failed':
      return 'Peer failed cryptographic identity or handshake verification — connection rejected.'
    case 'room-full':
      return 'Room is full (maximum peers reached).'
    case 'ice-failed':
      return 'Direct P2P connection failed — NAT/firewall may require a TURN server.'
    case 'signaling-error':
      return err.message
        ? `Signaling error: ${err.message}`
        : 'Signaling server unavailable — retrying…'
    case 'media-error':
      return err.message ? `Media error: ${err.message}` : 'Media stream error.'
  }
}

export class NetWarsRoom {
  readonly invite: InviteParams
  readonly voice: RoomVoiceController
  private room: Room | null = null
  private stateCh: CodecChannel<WireStateSnapshot> | null = null
  private combatCh: CodecChannel<WireCombatEvent> | null = null
  private presence: PeerState<PilotPresence> | null = null
  private pingRpc: RpcEndpoint<PingReq, PingRes> | null = null
  private slots: SlotRegistry | null = null
  private readonly peers = new Map<string, PeerInfo>()
  private readonly hydratedPeers = new Set<string>()
  private readonly busyUnreliable = new Set<string>()
  private readonly pingInFlight = new Map<string, Promise<number | null>>()
  private readonly lastPingRttAt = new Map<string, number>()
  private readonly transportTracker = createTransportTracker()
  private readonly interp = new PeerInterpolationManager(1000 / SINGLE_PLAYER_HZ)
  private sessionAbort: AbortController | null = null

  private selfName: string
  private selfRole: PeerRole = 'lobby'
  private selfSlot = -1
  private selfScore = 0
  private selfAway = false
  private stepRateHz: RoomStepRateHz = 18
  private stepRateLocked = true
  private discoveryReady = false
  private minDiscoveryElapsed = false
  private pendingReload: SavedReloadState | null
  private turnStatus: RoomUiSnapshot['turnStatus'] = 'off'
  private turnMessage: string | null = null
  private encrypted = false
  private privateTopic = false
  private notice: string | null = null
  private noticeCode: RoomErrorCode | null = null

  private eventSeq = 0
  private sendTick = 0
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private statsTimer: ReturnType<typeof setInterval> | null = null
  private discoveryTimer: ReturnType<typeof setTimeout> | null = null
  private discoveryMaxTimer: ReturnType<typeof setTimeout> | null = null

  private pendingHits: IncomingHitEvent[] = []
  private pendingSats: IncomingSatEvent[] = []
  private readonly pendingSlotClears = new Map<string, Set<number>>()
  private readonly pendingDepartedPeers = new Set<string>()
  private pendingAwayClearSat = false
  private connectStarted = false
  private statsPolling = false
  private left = false

  onUpdate: (() => void) | null = null
  onSlotEvicted: ((reason: string) => void) | null = null
  onSlotReclaimed: ((slot: number) => void) | null = null

  constructor(
    invite: InviteParams,
    playerName: string,
    voiceOpts?: { volume?: number; deafened?: boolean; deviceId?: string | null },
    private readonly deps?: RoomRuntimeDeps
  ) {
    this.invite = { ...invite }
    this.selfName = playerName.trim().slice(0, 16) || 'Pilot'
    this.voice = new RoomVoiceController({
      ...voiceOpts,
      prefsStorage: this.deps?.voicePrefsStorage,
      peerLookup: (peerId) => this.peers.get(peerId)
    })
    this.pendingReload =
      this.deps && 'reloadState' in this.deps
        ? (this.deps.reloadState ?? null)
        : consumeReloadState(this.invite.room)
  }

  saveReloadStateOnPageHide(): void {
    if (this.left) return
    if (this.selfRole === 'player' && this.selfSlot >= 0 && this.selfSlot <= 3) {
      saveReloadState({
        room: this.invite.room,
        role: 'player',
        slot: this.selfSlot,
        clock: this.slots?.clock ?? 0
      })
    } else if (this.selfRole === 'spectator') {
      saveReloadState({
        room: this.invite.room,
        role: 'spectator',
        slot: -1,
        clock: this.slots?.clock ?? 0
      })
    }
  }

  get selfPeerId(): string {
    return this.room?.id ?? ''
  }

  get currentStepRateHz(): RoomStepRateHz {
    return this.stepRateHz
  }

  get role(): PeerRole {
    return this.selfRole
  }

  get slot(): number {
    return this.selfSlot
  }

  async connect(
    turnBrokerUrl?: string,
    turnAccessKey?: string,
    customWsRelayUrl?: string
  ): Promise<void> {
    if (this.left || this.connectStarted) return
    this.connectStarted = true
    const rawPassword = this.invite.password?.trim() || undefined
    if (this.invite.mode !== 'tab' && rawPassword && !canUseWebCrypto()) {
      throw new Error(
        'Encrypted invite links require HTTPS (or http://localhost). Open this page over HTTPS or leave the password blank.'
      )
    }

    const sessionAbort = new AbortController()
    this.sessionAbort = sessionAbort

    let turnConfig: RTCIceServer[] | undefined
    if (turnBrokerUrl && turnBrokerUrl.trim().length > 0 && this.invite.mode === 'mqtt') {
      this.turnStatus = 'loading'
      this.turnMessage = 'Fetching TURN credentials...'
      this.onUpdate?.()
      try {
        turnConfig = await fetchTurnCredentials(turnBrokerUrl, {
          accessKey: turnAccessKey,
          signal: sessionAbort.signal,
          timeoutMs: 5000
        })
        this.turnStatus = 'active'
        this.turnMessage = `TURN ready (${turnConfig.length} server${turnConfig.length === 1 ? '' : 's'})`
      } catch (err) {
        if (this.left || sessionAbort.signal.aborted) return
        this.turnStatus = 'fallback'
        this.turnMessage = `STUN only (${err instanceof Error ? err.message : 'TURN unavailable'})`
      }
      if (this.left || sessionAbort.signal.aborted) return
    } else {
      this.turnStatus = 'off'
      this.turnMessage = null
    }

    const identity =
      this.deps && 'identity' in this.deps
        ? (this.deps.identity ?? null)
        : await loadOrCreatePilotIdentity()
    if (this.left || sessionAbort.signal.aborted) return

    const isTabMode = this.invite.mode === 'tab'
    const usePassword = isTabMode ? rawPassword : canUseWebCrypto() ? rawPassword : undefined
    this.encrypted = !isTabMode && Boolean(usePassword)
    this.privateTopic = !isTabMode && Boolean(this.invite.privateTopic && usePassword)

    const { signaling, warning } = resolveNetWarsSignaling({
      mode: this.invite.mode,
      customWsUrl: customWsRelayUrl ?? this.invite.wsUrl,
      privateTopic: this.privateTopic,
      WebSocket: this.deps?.WebSocket,
      injectedSignaling: this.deps?.signaling,
      onTransportChange: (ev) => this.handleTransportChange(ev)
    })
    if (warning && !this.notice) {
      this.notice = warning
      this.noticeCode = null
    }

    const room = joinRoom(this.invite.room, {
      appId: 'netwars-206',
      password: usePassword,
      signaling,
      maxPeers: 32,
      ...(identity ? { identity } : {}),
      ...(turnConfig ? { turnConfig } : {}),
      ...(this.deps?.RTCPeerConnection ? { RTCPeerConnection: this.deps.RTCPeerConnection } : {})
    })

    this.room = room
    this.slots = new SlotRegistry(room.id)
    if (this.pendingReload) {
      this.slots.observeClock(this.pendingReload.clock)
    }
    this.voice.attach(room, sessionAbort.signal)

    const listen = { signal: sessionAbort.signal }
    room.onSignalingChange((state) => {
      if (state === 'online' && this.noticeCode === 'signaling-error') {
        this.notice = null
        this.noticeCode = null
      }
      this.tryResolveDiscoveryReady(false)
      this.onUpdate?.()
    }, listen)
    room.onPeerJoin((peerId) => this.handlePeerJoin(peerId), listen)
    room.onPeerLeave((peerId) => this.handlePeerLeave(peerId), listen)
    room.onDrain((peerId, delivery) => {
      if (delivery === 'unreliable') {
        this.busyUnreliable.delete(peerId)
      }
    }, listen)
    room.onError((err) => this.handleRoomError(err), listen)

    // Instantiate PeerState, CodecChannels, and RPC strictly after room.onPeerJoin / onPeerLeave
    // so peer bookkeeping runs before hydration/RPC handlers and teardown runs first.
    this.presence = createPeerState<PilotPresence>(room, 'nw-presence', {
      delivery: 'reliable',
      codec: jsonCodec(isPilotPresence),
      coalesce: true,
      initial: this.buildSelfPresence()
    })
    this.presence.onChange(
      (peerId, next, _prev, reason) => this.handlePresenceChange(peerId, next, reason),
      listen
    )

    this.stateCh = createCodecChannel(room, 'nw-state', stateCodec, { delivery: 'unreliable' })
    this.stateCh.onMessage((from, msg) => this.handleStateMessage(from, msg), listen)

    this.combatCh = createCodecChannel(room, 'nw-combat', jsonCodec(isWireCombatEvent), {
      delivery: 'reliable'
    })
    this.combatCh.onMessage((from, ev) => this.handleCombatEvent(from, ev), listen)

    this.pingRpc = createRpc<PingReq, PingRes>(room, 'nw-ping', {
      timeoutMs: PING_RPC_TIMEOUT_MS,
      requestCodec: jsonCodec(isPingReq),
      responseCodec: jsonCodec(isPingRes),
      maxConcurrentPerPeer: 4
    })
    this.pingRpc.handle((from) => {
      const peer = this.peers.get(from)
      if (peer) {
        peer.lastHeardMs = performance.now()
        peer.silent = false
      }
      return { serverNow: Date.now() }
    }, listen)

    this.discoveryReady = false
    this.minDiscoveryElapsed = false
    this.discoveryTimer = setTimeout(() => {
      this.discoveryTimer = null
      this.minDiscoveryElapsed = true
      this.tryResolveDiscoveryReady(false)
    }, DISCOVERY_WINDOW_MS)
    this.discoveryMaxTimer = setTimeout(() => {
      this.discoveryMaxTimer = null
      this.tryResolveDiscoveryReady(true)
    }, DISCOVERY_MAX_WAIT_MS)

    this.pingTimer = setInterval(() => this.sendPingsAndCheckLiveness(), PING_INTERVAL_MS)
    this.statsTimer = setInterval(() => void this.pollStats(), STATS_POLL_MS)
    this.onUpdate?.()
  }

  setPlayerName(name: string): void {
    this.selfName = name.trim().slice(0, 16) || 'Pilot'
    this.slots?.updateHolderName(this.selfPeerId, this.selfName)
    this.syncSelfPresence()
    this.onUpdate?.()
  }

  private isPersistentNotice(): boolean {
    return (
      this.noticeCode === 'clock-skew' ||
      this.noticeCode === 'decrypt-failed' ||
      this.noticeCode === 'auth-failed'
    )
  }

  private clearTransientNotice(): void {
    if (this.isPersistentNotice()) return
    this.notice = null
    this.noticeCode = null
  }

  private clearDiscoveryTimers(): void {
    if (this.discoveryTimer !== null) {
      clearTimeout(this.discoveryTimer)
      this.discoveryTimer = null
    }
    if (this.discoveryMaxTimer !== null) {
      clearTimeout(this.discoveryMaxTimer)
      this.discoveryMaxTimer = null
    }
  }

  private tryResolveDiscoveryReady(force: boolean): void {
    if (this.discoveryReady || this.left) return
    if (!force) {
      if (!this.minDiscoveryElapsed) return
      for (const peerId of this.peers.keys()) {
        if (!this.hydratedPeers.has(peerId)) return
      }
      if (this.pendingReload !== null) {
        const sigState = this.room?.signalingState
        const signalingSettled =
          this.peers.size > 0 ||
          this.invite.mode === 'tab' ||
          this.deps?.signaling !== undefined ||
          sigState === 'online' ||
          sigState === 'offline'
        if (!signalingSettled) return
      }
    }

    this.clearDiscoveryTimers()
    this.discoveryReady = true

    const reload = this.pendingReload
    this.pendingReload = null
    if (reload?.role === 'player') {
      // Advance local Lamport clock by +16 strictly at auto-reclaim time so initial
      // Lobby hydration never inflates live peers' clocks while they claim during discovery.
      this.slots?.observeClock(Math.min(0xffff_fffe, reload.clock + 16))
      if (this.slots?.getSlot(reload.slot) === null && this.claimSlot(reload.slot)) {
        if (!this.isPersistentNotice()) {
          this.noticeCode = null
          this.notice = `Ship ${reload.slot + 1} reclaimed — press ENTER to launch.`
        }
        this.onSlotReclaimed?.(reload.slot)
      } else if (!this.isPersistentNotice()) {
        this.noticeCode = null
        this.notice = `Ship ${reload.slot + 1} was claimed while reloading — select an available ship.`
      }
    } else if (reload?.role === 'spectator') {
      this.startSpectating()
      if (!this.isPersistentNotice()) {
        this.noticeCode = null
        this.notice = 'Spectator mode restored — press ENTER to enter arena.'
      }
    }

    this.onUpdate?.()
  }

  claimSlot(slot: number): boolean {
    if (!this.slots || !this.discoveryReady) return false
    const seq = this.slots.claimLocal(slot, this.selfName, this.room?.userId ?? null)
    if (seq === null) return false
    this.selfRole = 'player'
    this.selfSlot = slot
    this.selfScore = 0
    this.clearTransientNotice()
    this.syncSelfPresence()
    this.onUpdate?.()
    return true
  }

  startSpectating(): void {
    if (this.selfSlot >= 0 && this.slots) {
      this.slots.releaseSlot(this.selfPeerId, this.selfSlot)
    }
    this.selfSlot = -1
    this.selfRole = 'spectator'
    this.selfScore = 0
    this.clearTransientNotice()
    this.syncSelfPresence()
    this.onUpdate?.()
  }

  releaseToLobby(): void {
    if (this.selfSlot >= 0 && this.slots) {
      this.slots.releaseSlot(this.selfPeerId, this.selfSlot)
    }
    this.clearPersistedReloadState()
    this.selfSlot = -1
    this.selfRole = 'lobby'
    this.selfScore = 0
    this.selfAway = false
    this.resetWorldSyncQueues()
    this.interp.clear()
    this.syncSelfPresence()
    this.onUpdate?.()
  }

  setAway(away: boolean): void {
    if (this.selfAway === away) return
    this.selfAway = away
    if (away && this.selfRole !== 'lobby') {
      this.pendingAwayClearSat = true
    }
    this.syncSelfPresence()
  }

  drainIncomingEvents(): { hits: IncomingHitEvent[]; sats: IncomingSatEvent[] } {
    const hits = this.pendingHits
    const sats = this.pendingSats
    this.pendingHits = []
    this.pendingSats = []
    return { hits, sats }
  }

  sendOutgoingEvents(hits: readonly OutgoingHitEvent[], sats: readonly OutgoingSatEvent[]): void {
    if (!this.combatCh || this.selfRole !== 'player') return
    for (const h of hits) {
      this.eventSeq = (this.eventSeq + 1) >>> 0 || 1
      this.combatCh.send({
        kind: 'hit',
        eventSeq: this.eventSeq,
        victimPeerId: h.victimPeerId,
        victimSlot: h.victimSlot,
        victimLifeId: h.victimLifeId,
        powered: h.powered
      })
    }
    for (const s of sats) {
      this.eventSeq = (this.eventSeq + 1) >>> 0 || 1
      this.combatCh.send({
        kind: 'sat',
        eventSeq: this.eventSeq,
        ownerPeerId: s.ownerPeerId,
        ownerSlot: s.ownerSlot,
        satId: s.satId,
        action: s.action
      })
    }
  }

  /**
   * Measure reliable RPC RTT & wall-clock offset against a connected peer, deduplicating
   * concurrent calls per peer and refreshing caller liveness on success.
   */
  pingPeer(peerId: string): Promise<number | null> {
    if (this.left || !this.pingRpc || !this.peers.has(peerId)) {
      return Promise.resolve(null)
    }
    const existing = this.pingInFlight.get(peerId)
    if (existing) return existing

    const room = this.room
    const rpc = this.pingRpc
    const sentPerf = performance.now()
    const sentWall = Date.now()

    const task: Promise<number | null> = rpc
      .call(peerId, { sentAt: sentWall })
      .then((res) => {
        if (this.left || this.room !== room) return null
        const peer = this.peers.get(peerId)
        if (!peer) return null
        const nowPerf = performance.now()
        const rtt = Math.max(0, nowPerf - sentPerf)
        const rttMs = Math.round(rtt)
        peer.lastHeardMs = nowPerf
        peer.silent = false
        peer.rttMs = rttMs
        peer.clockOffsetMs = Math.round(res.serverNow - (sentWall + rtt / 2))
        this.lastPingRttAt.set(peerId, nowPerf)
        this.onUpdate?.()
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

  /**
   * Broadcast local player STATE snapshot with role-prioritized cadence & meshpost backpressure.
   * Spectators & lobby visitors send ZERO STATE.
   */
  broadcastState(world: MultiplayerWorldState): void {
    if (!this.stateCh || this.selfRole !== 'player' || this.selfSlot < 0) return
    this.selfScore = world.player.score
    this.sendTick += 1

    const shots: WireActiveShot[] = []
    for (const s of world.playerShots) {
      if (!s) continue
      shots.push({
        shotId: s.shotId,
        powered: Boolean(s.powered),
        exploding: s.explosion !== undefined,
        lifeOrAge: s.explosion !== undefined ? (s.explosion + 8) & 0xff : (s.life ?? 0) & 0xff,
        pos: s.pos,
        vel: s.vel
      })
    }

    const snapshot: WireStateSnapshot = {
      slot: this.selfSlot,
      status: world.player.statusOut ?? 0,
      hasSat: world.satellite !== null,
      satExploding: Boolean(world.satellite?.exploding),
      lifeId: world.lifeId,
      step: world.step,
      score: world.player.score,
      pos: world.player.pos,
      vel: world.player.vel,
      ori: world.player.ori,
      satKind: world.satellite?.kind ?? 0,
      satId: world.satellite?.satId ?? 0,
      satPos: world.satellite?.pos ?? [0, 0, 0],
      shots
    }

    const spectatorBaseDiv = 1

    for (const peer of this.peers.values()) {
      if (!peer.compatible || peer.role === 'lobby') continue
      if (this.busyUnreliable.has(peer.peerId)) continue

      const baseDiv = peer.role === 'spectator' ? spectatorBaseDiv : 1
      const totalDiv = baseDiv * peer.sendDivider
      if (this.sendTick % totalDiv !== 0) continue

      const res = this.stateCh.send(snapshot, { to: peer.peerId }).get(peer.peerId)
      if (res === 'busy') {
        this.busyUnreliable.add(peer.peerId)
      }
    }
  }

  getUiSnapshot(): RoomUiSnapshot {
    const slots = this.slots ? this.slots.getAllSlots() : [null, null, null, null]
    const slotScores: [number, number, number, number] = [0, 0, 0, 0]
    for (let i = 0; i < 4; i++) {
      const holder = slots[i]
      if (!holder) continue
      if (holder.peerId === this.selfPeerId && this.selfRole === 'player' && this.selfSlot === i) {
        slotScores[i] = this.selfScore
      } else {
        const peer = this.peers.get(holder.peerId)
        if (peer && peer.role === 'player' && peer.slot === i) {
          slotScores[i] = peer.lastScore
        }
      }
    }
    return {
      roomName: this.invite.room,
      selfPeerId: this.selfPeerId,
      selfUserId: this.room ? this.room.userId : (pilotIdentityStore.current?.userId ?? null),
      signalingMode: this.invite.mode,
      signalingState: this.room?.signalingState ?? 'connecting',
      signalingTransports: this.transportTracker.list(),
      encrypted: this.encrypted,
      privateTopic: this.privateTopic,
      turnStatus: this.turnStatus,
      turnMessage: this.turnMessage,
      stepRateHz: this.stepRateHz,
      stepRateLocked: this.stepRateLocked,
      discoveryReady: this.discoveryReady,
      selfRole: this.selfRole,
      selfSlot: this.selfSlot,
      slots,
      slotScores,
      peers: Array.from(this.peers.values()),
      notice: this.notice,
      voice: this.voice.getView()
    }
  }

  leave(): void {
    this.left = true
    this.voice.detach()
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    this.clearDiscoveryTimers()
    this.clearPersistedReloadState()
    this.sessionAbort?.abort()
    this.sessionAbort = null
    this.room?.leave()
    this.room = null
    this.pingRpc = null
    this.pingInFlight.clear()
    this.lastPingRttAt.clear()
    this.transportTracker.clear()
    this.presence = null
    this.stateCh = null
    this.combatCh = null
    this.peers.clear()
    this.hydratedPeers.clear()
    this.busyUnreliable.clear()
    this.resetWorldSyncQueues()
    this.interp.clear()
    this.selfScore = 0
    this.notice = null
    this.noticeCode = null
  }

  /** Advance the per-peer interpolation clocks once per rAF frame (using performance.now()). */
  advancePeerInterpolation(nowMs: number): void {
    this.interp.advance(nowMs)
  }

  /**
   * Apply queued peer departures, slot-tenure resets, away toggles, and buffered/interpolated
   * peer snapshots strictly on the 18.2 Hz simulation tick seam (zero async mid-frame mutations).
   */
  syncWorld(world: MultiplayerWorldState): void {
    if (this.pendingDepartedPeers.size > 0) {
      for (const peerId of this.pendingDepartedPeers) {
        for (let slot = 0; slot < 4; slot++) {
          if (world.peers[slot]?.peerId === peerId) {
            world.peers[slot] = null
          }
        }
        delete world.seenEvents[`hit:${peerId}`]
        delete world.seenEvents[`sat:${peerId}`]
        delete world.collectedPeerSats[peerId]
      }
      this.pendingDepartedPeers.clear()
    }

    if (this.pendingSlotClears.size > 0) {
      for (const [peerId, slots] of this.pendingSlotClears) {
        for (const slot of slots) {
          if (world.peers[slot]?.peerId === peerId) {
            world.peers[slot] = null
          }
        }
        delete world.collectedPeerSats[peerId]
      }
      this.pendingSlotClears.clear()
    }

    if (this.pendingAwayClearSat) {
      world.satellite = null
      this.pendingAwayClearSat = false
    }
    if (world.away !== this.selfAway) {
      world.away = this.selfAway
      if (this.selfAway) {
        world.satellite = null
        world.player.statusOut = 2
      } else {
        world.player.statusOut = world.player.shields > 0 ? 0 : 1
      }
    }

    for (let slot = 0; slot < 4; slot++) {
      const existing = world.peers[slot]
      if (!existing) continue
      const peer = this.peers.get(existing.peerId)
      if (!peer || !peer.compatible || peer.role !== 'player' || peer.slot !== slot) {
        world.peers[slot] = null
      }
    }

    for (const peer of this.peers.values()) {
      if (!peer.compatible || peer.role !== 'player' || peer.slot < 0 || peer.slot > 3) continue
      const sampled = this.interp.samplePeer(peer.peerId)
      if (!sampled) continue
      const hidden = peer.away || peer.silent
      applyRemotePeerSnapshot(world, peer.peerId, peer.name, {
        slot: peer.slot,
        status: hidden ? 2 : sampled.status,
        hasSat: hidden ? false : sampled.hasSat,
        satExploding: hidden ? false : sampled.satExploding,
        lifeId: sampled.lifeId,
        score: sampled.score,
        pos: sampled.pos,
        vel: sampled.vel,
        ori: sampled.oriT >= 0.5 ? sampled.oriB : sampled.oriA,
        satKind: sampled.satKind,
        satId: sampled.satId,
        satPos: sampled.satPos,
        shots: hidden ? [] : sampled.shots
      })
    }
  }

  /** Pure read-only 4-slot render poses sampled at the current frame's `renderStep`. */
  samplePeerRenderStates(): (SampledPeerState | null)[] {
    const out: (SampledPeerState | null)[] = [null, null, null, null]
    for (const peer of this.peers.values()) {
      if (!peer.compatible || peer.role !== 'player' || peer.slot < 0 || peer.slot > 3) continue
      const sampled = this.interp.samplePeer(peer.peerId)
      if (!sampled) continue
      if (peer.away || peer.silent) {
        out[peer.slot] = { ...sampled, status: 2, hasSat: false, satExploding: false, shots: [] }
      } else {
        out[peer.slot] = sampled
      }
    }
    return out
  }

  /** Return current per-slot RTT (ms) for active remote players (null if unknown or self). */
  getSlotRttMs(): (number | null)[] {
    const out: (number | null)[] = [null, null, null, null]
    for (const peer of this.peers.values()) {
      if (peer.role === 'player' && peer.slot >= 0 && peer.slot <= 3) {
        out[peer.slot] = peer.rttMs
      }
    }
    return out
  }

  private buildSelfPresence(): PilotPresence {
    const isPlayer = this.selfRole === 'player' && this.selfSlot >= 0 && this.selfSlot <= 3
    const holder = isPlayer ? this.slots?.getSlot(this.selfSlot) : null
    return {
      v: PROTO_VERSION,
      hz: this.stepRateHz,
      name: this.selfName,
      role: isPlayer ? 'player' : this.selfRole === 'spectator' ? 'spectator' : 'lobby',
      slot: isPlayer ? this.selfSlot : -1,
      claimSeq: holder?.claimSeq ?? this.slots?.clock ?? 0,
      away: this.selfAway
    }
  }

  private syncSelfPresence(): void {
    if (this.left || !this.presence || !this.slots) return
    this.presence.set(this.buildSelfPresence())
  }

  private clearPersistedReloadState(): void {
    this.pendingReload = null
    if (!(this.deps && 'reloadState' in this.deps)) {
      clearReloadState()
    }
  }

  private resetWorldSyncQueues(): void {
    this.pendingHits = []
    this.pendingSats = []
    this.pendingSlotClears.clear()
    this.pendingDepartedPeers.clear()
    this.pendingAwayClearSat = false
  }

  private queuePeerSlotClear(peerId: string, slot: number): void {
    if (this.selfRole === 'lobby' || slot < 0 || slot > 3) return
    let slots = this.pendingSlotClears.get(peerId)
    if (!slots) {
      slots = new Set<number>()
      this.pendingSlotClears.set(peerId, slots)
    }
    slots.add(slot)
  }

  private handlePeerJoin(peerId: string): void {
    const now = performance.now()
    const userId = this.room?.peerUserId(peerId) ?? null
    this.peers.set(peerId, {
      peerId,
      userId,
      name: peerId.slice(0, 6),
      role: 'lobby',
      slot: -1,
      lastClaimSeq: 0,
      away: false,
      silent: false,
      compatible: true,
      incompatibleReason: null,
      rttMs: null,
      clockOffsetMs: null,
      route: 'unknown',
      lastHeardMs: now,
      lastStateStep: 0,
      lastScore: 0,
      sendDivider: 1
    })
    this.voice.hydratePeer(peerId, userId)
    this.onUpdate?.()
  }

  private handlePeerLeave(peerId: string): void {
    this.peers.delete(peerId)
    this.hydratedPeers.delete(peerId)
    this.busyUnreliable.delete(peerId)
    this.pingInFlight.delete(peerId)
    this.lastPingRttAt.delete(peerId)
    this.slots?.releasePeer(peerId)
    this.interp.removePeer(peerId)
    this.pendingSlotClears.delete(peerId)
    if (this.selfRole !== 'lobby') {
      this.pendingDepartedPeers.add(peerId)
    }
    if (this.peers.size === 0 && this.selfRole === 'lobby') {
      this.stepRateLocked = false
    }
    this.tryResolveDiscoveryReady(false)
    this.onUpdate?.()
  }

  private handleTransportChange(ev: PublicTransportEvent): void {
    if (this.left) return
    this.transportTracker.record(ev)
    if (this.room !== null) {
      this.onUpdate?.()
    }
  }

  private clearPeerSlotState(peer: PeerInfo, role: PeerRole = 'lobby', clearAway = false): void {
    peer.role = role
    peer.slot = -1
    if (clearAway) peer.away = false
    peer.lastClaimSeq = 0
    peer.lastScore = 0
    peer.lastStateStep = 0
  }

  private handlePresenceChange(
    peerId: string,
    next: PilotPresence | undefined,
    reason: PeerStateChangeReason
  ): void {
    if (this.left || reason === 'leave') return
    const peer = this.peers.get(peerId)
    if (!peer) return

    peer.lastHeardMs = performance.now()
    peer.silent = false
    const prevSlot = peer.slot

    if (!next) {
      this.slots?.releasePeer(peerId)
      this.interp.removePeer(peerId)
      this.queuePeerSlotClear(peerId, prevSlot)
      this.clearPeerSlotState(peer, 'lobby', true)
      this.onUpdate?.()
      return
    }

    this.hydratedPeers.add(peerId)
    peer.name = next.name.trim().slice(0, 16) || peer.name
    peer.away = next.away

    if (next.v !== PROTO_VERSION || next.hz !== this.stepRateHz) {
      peer.compatible = false
      peer.incompatibleReason =
        next.v !== PROTO_VERSION
          ? `Protocol v${next.v} mismatch`
          : `Step rate ${next.hz}Hz ≠ ${this.stepRateHz}Hz`
      this.clearPeerSlotState(peer, 'lobby', false)
      this.slots?.releasePeer(peerId)
      this.interp.removePeer(peerId)
      this.queuePeerSlotClear(peerId, prevSlot)
      this.tryResolveDiscoveryReady(false)
      this.onUpdate?.()
      return
    }

    peer.compatible = true
    peer.incompatibleReason = null

    if (next.role === 'player' && next.slot >= 0 && next.slot <= 3 && this.slots) {
      const prevHolder = this.slots.getSlot(next.slot)
      const res = this.slots.applyRemoteClaim(
        peerId,
        next.slot,
        next.claimSeq,
        peer.name,
        peer.userId
      )
      if (res.winnerPeerId === peerId) {
        if (prevHolder && prevHolder.peerId !== peerId && prevHolder.peerId !== this.selfPeerId) {
          const evictedPeer = this.peers.get(prevHolder.peerId)
          if (evictedPeer) {
            this.clearPeerSlotState(evictedPeer, 'lobby', true)
          }
          this.interp.removePeer(prevHolder.peerId)
          this.queuePeerSlotClear(prevHolder.peerId, next.slot)
        }

        const tenureChanged = peer.slot !== next.slot || peer.lastClaimSeq !== next.claimSeq
        if (tenureChanged) {
          this.queuePeerSlotClear(peerId, prevSlot)
          peer.lastScore = 0
          peer.lastStateStep = 0
          this.interp.removePeer(peerId)
        }
        peer.role = 'player'
        peer.slot = next.slot
        peer.lastClaimSeq = next.claimSeq
        this.slots.updateHolderName(peerId, peer.name)
      } else {
        this.queuePeerSlotClear(peerId, prevSlot)
        this.clearPeerSlotState(peer, 'lobby', false)
        this.interp.removePeer(peerId)
      }
      if (res.selfEvicted) {
        this.handleSelfEvicted(next.slot, peer.name)
      }
    } else {
      this.queuePeerSlotClear(peerId, prevSlot)
      this.clearPeerSlotState(peer, next.role === 'spectator' ? 'spectator' : 'lobby', false)
      this.interp.removePeer(peerId)
      this.slots?.observeClock(next.claimSeq)
      this.slots?.releasePeer(peerId)
    }

    this.tryResolveDiscoveryReady(false)
    this.onUpdate?.()
  }

  private handleCombatEvent(from: string, ev: WireCombatEvent): void {
    if (this.left) return
    const peer = this.peers.get(from)
    if (!peer) return
    peer.lastHeardMs = performance.now()
    peer.silent = false

    // Ignore combat events from non-slot-holders or while not an active player (lobby/spectator)
    if (!peer.compatible || peer.role !== 'player' || peer.slot < 0 || this.selfRole !== 'player') {
      return
    }

    if (ev.kind === 'hit') {
      if (this.pendingHits.length >= MAX_PENDING_COMBAT_EVENTS) return
      this.pendingHits.push({
        senderPeerId: from,
        senderName: peer.name,
        eventSeq: ev.eventSeq,
        victimPeerId: ev.victimPeerId,
        victimSlot: ev.victimSlot,
        victimLifeId: ev.victimLifeId,
        powered: ev.powered
      })
      return
    }

    if (this.pendingSats.length >= MAX_PENDING_COMBAT_EVENTS) return
    this.pendingSats.push({
      senderPeerId: from,
      eventSeq: ev.eventSeq,
      ownerPeerId: ev.ownerPeerId,
      ownerSlot: ev.ownerSlot,
      satId: ev.satId,
      action: ev.action
    })
  }

  private handleStateMessage(from: string, msg: WireStateSnapshot): void {
    if (this.left) return
    const peer = this.peers.get(from)
    if (!peer) return
    peer.lastHeardMs = performance.now()
    peer.silent = false

    if (!peer.compatible || peer.role !== 'player' || peer.slot !== msg.slot) return
    if (msg.step <= peer.lastStateStep) return
    peer.lastStateStep = msg.step
    const prevScore = peer.lastScore
    peer.lastScore = msg.score
    if (msg.score !== prevScore) {
      this.onUpdate?.()
    }

    this.interp.pushSnapshot(from, peer.name, msg, peer.lastHeardMs)
  }

  private handleRoomError(err: RoomError): void {
    if (err.code === 'signaling-error' && this.isPersistentNotice()) {
      return
    }
    this.noticeCode = err.code
    this.notice = formatRoomError(err)
    this.onUpdate?.()
  }

  private handleSelfEvicted(slot: number, winnerName: string): void {
    this.clearPersistedReloadState()
    this.selfRole = 'lobby'
    this.selfSlot = -1
    this.selfScore = 0
    this.selfAway = false
    this.resetWorldSyncQueues()
    this.interp.clear()
    this.noticeCode = null
    this.notice = `Slot ${slot + 1} was claimed first by ${winnerName}. Returned to lobby.`
    this.syncSelfPresence()
    this.onSlotEvicted?.(this.notice)
  }

  private sendPingsAndCheckLiveness(): void {
    if (this.left || !this.pingRpc) return
    const now = performance.now()

    for (const peer of this.peers.values()) {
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
    if (!room || this.left || this.statsPolling || this.peers.size === 0) return
    this.statsPolling = true
    try {
      const snapshotPeers = Array.from(this.peers.values())
      await Promise.allSettled(
        snapshotPeers.map(async (peer) => {
          let stats
          try {
            stats = await room.getStats(peer.peerId)
          } catch {
            return
          }
          if (this.left || this.room !== room || this.peers.get(peer.peerId) !== peer || !stats) {
            return
          }
          const lastPingAt = this.lastPingRttAt.get(peer.peerId)
          if (
            stats.rttMs !== null &&
            (peer.rttMs === null ||
              lastPingAt === undefined ||
              performance.now() - lastPingAt > LIVENESS_TIMEOUT_MS)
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
      if (!this.left && this.room === room) {
        this.onUpdate?.()
      }
    } finally {
      this.statsPolling = false
    }
  }
}
