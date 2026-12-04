/**
 * Serverless P2P room adapter built on @dimchansky/meshpost (ADR-005).
 *
 * - Supports up to 32 peers (4 active players + up to 28 spectators/lobby visitors).
 * - Uses two named channels: `nw-state` (unreliable) and `nw-ctrl` (reliable).
 * - Lamport logical clock + lexicographical peerId tie-break via SlotRegistry.
 * - Prioritized STATE cadence (full rate to players, 1/3 to spectators at 70 Hz, 0 to lobby)
 *   + meshpost busy/onDrain + periodic getStats() adaptive throttling.
 * - Reliable AWAY notifications, 1000 ms unreliable PING/PONG, 4000 ms liveness timeout,
 *   and clean Lobby return on >5s hidden-tab or bfcache reconnect.
 */

import {
  combineSignaling,
  createChannel,
  joinRoom,
  mqttSignaling,
  tabSignaling,
  type Channel,
  type PeerRoute,
  type Room,
  type RoomError,
  type RoomErrorCode,
  type Signaling,
  type SignalingState
} from '@dimchansky/meshpost'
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
import {
  canEncryptOverMqtt,
  type InviteParams,
  type RoomStepRateHz,
  type SignalingMode
} from './invite'
import {
  decodeReliable,
  decodeUnreliable,
  encodeAway,
  encodeHello,
  encodeHit,
  encodePingPong,
  encodeSat,
  encodeSlotClaim,
  encodeSlotRelease,
  encodeState,
  MSG_AWAY,
  MSG_HELLO,
  MSG_HIT,
  MSG_PING,
  MSG_PONG,
  MSG_SAT,
  MSG_SLOT_CLAIM,
  MSG_SLOT_RELEASE,
  MSG_STATE,
  PROTO_VERSION,
  type PeerRole,
  type WireActiveShot
} from './protocol'
import { SlotRegistry, type SlotHolder } from './slots'
import { fetchTurnConfig } from './turn'
import { VoiceController, type VoiceSnapshot } from './voice'

export interface PeerInfo {
  peerId: string
  name: string
  role: PeerRole
  slot: number
  away: boolean
  silent: boolean
  compatible: boolean
  incompatibleReason: string | null
  rttMs: number | null
  route: PeerRoute
  lastHeardMs: number
  lastStateStep: number
  lastScore: number
  sendDivider: number
}

export interface RoomUiSnapshot {
  roomName: string
  selfPeerId: string
  signalingMode: SignalingMode
  signalingState: SignalingState
  encrypted: boolean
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
  voice: VoiceSnapshot
}

const DISCOVERY_WINDOW_MS = 350
const PING_INTERVAL_MS = 1000
const STATS_POLL_MS = 1000
const LIVENESS_TIMEOUT_MS = 4000
const BUFFER_HIGH_BYTES = 8192
const BUFFER_LOW_BYTES = 2048

/** Wrap a Signaling adapter to observe its status transitions after forwarding to Meshpost. */
export function observeSignaling(
  inner: Signaling,
  onStatus: (state: SignalingState) => void
): Signaling {
  return (discovery) =>
    inner({
      ...discovery,
      status(state, reason) {
        discovery.status(state, reason)
        onStatus(state)
      }
    })
}

export interface RoomSignalingDeps {
  tab?: () => Signaling
  mqtt?: () => Signaling
}

/**
 * Build the signaling adapter for a NetWars room:
 * - `'tab'` (internal URL-only override for offline E2E/CI): `tabSignaling()` alone.
 * - `'mqtt'` (default unified mode): `combineSignaling(tabSignaling(), observedMqtt)` when
 *   `BroadcastChannel` is available, else `observedMqtt` alone.
 */
export function createRoomSignaling(
  mode: SignalingMode,
  onMqttStatus: (state: SignalingState) => void,
  hasBroadcastChannel = typeof BroadcastChannel === 'function',
  deps?: RoomSignalingDeps
): Signaling {
  const tabFactory = deps?.tab ?? tabSignaling
  if (mode === 'tab') {
    return tabFactory()
  }
  const mqttFactory = deps?.mqtt ?? mqttSignaling
  const observedMqtt = observeSignaling(mqttFactory(), onMqttStatus)
  return hasBroadcastChannel ? combineSignaling(tabFactory(), observedMqtt) : observedMqtt
}

/** Map a Meshpost 0.2.0 RoomError to an actionable user-facing notice string. */
export function formatRoomError(err: RoomError): string {
  switch (err.code) {
    case 'decrypt-failed':
      return 'Unable to decrypt room messages — check the room password.'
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
  private room: Room | null = null
  private stateCh: Channel | null = null
  private ctrlCh: Channel | null = null
  private slots: SlotRegistry | null = null
  private readonly peers = new Map<string, PeerInfo>()
  private readonly busyUnreliable = new Set<string>()
  private readonly interp = new PeerInterpolationManager(1000 / SINGLE_PLAYER_HZ)
  private sessionAbort: AbortController | null = null
  private readonly voice: VoiceController

  private selfName: string
  private selfRole: PeerRole = 'lobby'
  private selfSlot = -1
  private selfScore = 0
  private selfAway = false
  private stepRateHz: RoomStepRateHz = 18
  private stepRateLocked = true
  private discoveryReady = false
  private turnStatus: RoomUiSnapshot['turnStatus'] = 'off'
  private turnMessage: string | null = null
  private encrypted = false
  private notice: string | null = null
  private noticeCode: RoomErrorCode | null = null
  private mqttSignalingState: SignalingState = 'connecting'

  private eventSeq = 0
  private pingSeq = 0
  private sendTick = 0
  private pingTimer: number | null = null
  private statsTimer: number | null = null
  private discoveryTimer: number | null = null

  private pendingHits: IncomingHitEvent[] = []
  private pendingSats: IncomingSatEvent[] = []
  private activeWorld: MultiplayerWorldState | null = null
  private left = false

  onUpdate: (() => void) | null = null
  onVoiceUpdate: (() => void) | null = null
  onSlotEvicted: ((reason: string) => void) | null = null

  constructor(
    invite: InviteParams,
    playerName: string,
    voiceOpts?: { volume?: number; deafened?: boolean }
  ) {
    this.invite = { ...invite }
    this.selfName = playerName.trim().slice(0, 16) || 'Pilot'
    this.voice = new VoiceController({
      volume: voiceOpts?.volume,
      deafened: voiceOpts?.deafened,
      attachStream: (stream) => {
        if (!this.room || this.left) throw new Error('Room not connected')
        this.room.addStream(stream)
      },
      detachStream: (stream) => {
        if (!this.room || this.left) return
        this.room.removeStream(stream)
      },
      onChange: () => {
        if (!this.left) this.onVoiceUpdate?.()
      }
    })
  }

  toggleMic(): Promise<void> {
    return this.voice.toggleMic()
  }

  needsVoiceUnlock(): boolean {
    return this.voice.needsPlaybackUnlock()
  }

  unlockVoicePlayback(): Promise<void> {
    return this.voice.unlockPlayback()
  }

  setVoiceConfig(volume: number, deafened: boolean): void {
    this.voice.setVolume(volume)
    this.voice.setDeafened(deafened)
  }

  getVoiceSnapshot(): VoiceSnapshot {
    return this.voice.getSnapshot()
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

  async connect(turnBrokerUrl?: string, turnAccessKey?: string): Promise<void> {
    if (this.left) return
    if (this.invite.mode === 'mqtt' && this.invite.password && !canEncryptOverMqtt()) {
      throw new Error(
        'Encrypted invite links require HTTPS (or http://localhost). Open this page over HTTPS or leave the password blank.'
      )
    }

    const sessionAbort = new AbortController()
    this.sessionAbort = sessionAbort
    this.mqttSignalingState = 'connecting'

    let turnConfig: RTCIceServer[] | undefined
    if (turnBrokerUrl && turnBrokerUrl.trim().length > 0 && this.invite.mode === 'mqtt') {
      this.turnStatus = 'loading'
      this.turnMessage = 'Fetching TURN credentials...'
      this.onUpdate?.()
      const controller = new AbortController()
      const onSessionAbort = (): void => controller.abort()
      if (sessionAbort.signal.aborted) {
        controller.abort()
      } else {
        sessionAbort.signal.addEventListener('abort', onSessionAbort, { once: true })
      }
      const timeout = window.setTimeout(() => controller.abort(), 5000)
      try {
        turnConfig = await fetchTurnConfig(turnBrokerUrl, turnAccessKey, controller.signal)
        this.turnStatus = 'active'
        this.turnMessage = `TURN ready (${turnConfig.length} server${turnConfig.length === 1 ? '' : 's'})`
      } catch (err) {
        this.turnStatus = 'fallback'
        this.turnMessage = `STUN only (${err instanceof Error ? err.message : 'TURN unavailable'})`
      } finally {
        window.clearTimeout(timeout)
        sessionAbort.signal.removeEventListener('abort', onSessionAbort)
      }
      if (this.left || sessionAbort.signal.aborted) return
    } else {
      this.turnStatus = 'off'
      this.turnMessage = null
    }

    const usePassword =
      this.invite.mode === 'tab'
        ? this.invite.password
        : canEncryptOverMqtt()
          ? this.invite.password
          : undefined
    this.encrypted = Boolean(usePassword)

    const onMqttStatus = (state: SignalingState): void => {
      if (this.left || sessionAbort.signal.aborted) return
      this.mqttSignalingState = state
      if (state === 'online' && this.noticeCode === 'signaling-error') {
        this.notice = null
        this.noticeCode = null
      }
      if (this.room) {
        this.onUpdate?.()
      }
    }

    const room = joinRoom(this.invite.room, {
      appId: 'netwars-206',
      password: usePassword,
      signaling: createRoomSignaling(this.invite.mode, onMqttStatus),
      maxPeers: 32,
      ...(turnConfig ? { turnConfig } : {})
    })

    this.room = room
    this.slots = new SlotRegistry(room.id)
    this.stateCh = createChannel(room, 'nw-state', { delivery: 'unreliable' })
    this.ctrlCh = createChannel(room, 'nw-ctrl', { delivery: 'reliable' })

    const listen = { signal: sessionAbort.signal }
    room.onSignalingChange((state) => {
      if (this.invite.mode === 'tab' && state === 'online' && this.noticeCode === 'signaling-error') {
        this.notice = null
        this.noticeCode = null
      }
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
    room.onPeerStream((peerId, stream) => this.voice.addRemoteStream(peerId, stream), listen)
    room.onPeerStreamEnd((peerId, stream) => this.voice.removeRemoteStream(peerId, stream), listen)
    this.stateCh.onPacket((from, bytes) => this.handleUnreliable(from, bytes), listen)
    this.ctrlCh.onPacket((from, bytes) => this.handleReliable(from, bytes), listen)

    this.discoveryReady = false
    this.discoveryTimer = window.setTimeout(() => {
      this.discoveryReady = true
      this.onUpdate?.()
    }, DISCOVERY_WINDOW_MS)

    this.pingTimer = window.setInterval(() => this.sendPingsAndCheckLiveness(), PING_INTERVAL_MS)
    this.statsTimer = window.setInterval(() => void this.pollStats(), STATS_POLL_MS)
    this.onUpdate?.()
  }

  attachWorld(world: MultiplayerWorldState | null): void {
    this.activeWorld = world
  }

  setPlayerName(name: string): void {
    this.selfName = name.trim().slice(0, 16) || 'Pilot'
    this.slots?.updateHolderName(this.selfPeerId, this.selfName)
    this.broadcastHello()
    this.onUpdate?.()
  }

  claimSlot(slot: number): boolean {
    if (!this.slots || !this.discoveryReady) return false
    const seq = this.slots.claimLocal(slot, this.selfName)
    if (seq === null) return false
    this.selfRole = 'player'
    this.selfSlot = slot
    this.selfScore = 0
    this.notice = null
    this.noticeCode = null
    this.ctrlCh?.send(encodeSlotClaim({ slot, claimSeq: seq, name: this.selfName }))
    this.broadcastHello()
    this.onUpdate?.()
    return true
  }

  startSpectating(): void {
    if (this.selfSlot >= 0 && this.slots) {
      this.ctrlCh?.send(encodeSlotRelease(this.selfSlot))
      this.slots.releaseSlot(this.selfPeerId, this.selfSlot)
    }
    this.selfSlot = -1
    this.selfRole = 'spectator'
    this.selfScore = 0
    this.notice = null
    this.noticeCode = null
    this.broadcastHello()
    this.onUpdate?.()
  }

  releaseToLobby(): void {
    if (this.selfSlot >= 0 && this.slots) {
      this.ctrlCh?.send(encodeSlotRelease(this.selfSlot))
      this.slots.releaseSlot(this.selfPeerId, this.selfSlot)
    }
    this.selfSlot = -1
    this.selfRole = 'lobby'
    this.selfScore = 0
    this.selfAway = false
    this.activeWorld = null
    this.interp.clear()
    this.broadcastHello()
    this.onUpdate?.()
  }

  setAway(away: boolean): void {
    if (this.selfAway === away) return
    this.selfAway = away
    if (this.activeWorld) {
      this.activeWorld.away = away
      if (away) {
        this.activeWorld.satellite = null
        this.activeWorld.player.statusOut = 2
      } else if (this.activeWorld.player.shields > 0) {
        this.activeWorld.player.statusOut = 0
      }
    }
    this.ctrlCh?.send(encodeAway(away))
    this.broadcastHello()
  }

  drainIncomingEvents(): { hits: IncomingHitEvent[]; sats: IncomingSatEvent[] } {
    const hits = this.pendingHits
    const sats = this.pendingSats
    this.pendingHits = []
    this.pendingSats = []
    return { hits, sats }
  }

  sendOutgoingEvents(hits: readonly OutgoingHitEvent[], sats: readonly OutgoingSatEvent[]): void {
    if (!this.ctrlCh || this.selfRole !== 'player') return
    for (const h of hits) {
      this.eventSeq += 1
      this.ctrlCh.send(
        encodeHit({
          eventSeq: this.eventSeq,
          victimPeerId: h.victimPeerId,
          victimSlot: h.victimSlot,
          victimLifeId: h.victimLifeId,
          powered: h.powered
        })
      )
    }
    for (const s of sats) {
      this.eventSeq += 1
      this.ctrlCh.send(
        encodeSat({
          eventSeq: this.eventSeq,
          ownerPeerId: s.ownerPeerId,
          ownerSlot: s.ownerSlot,
          satId: s.satId,
          action: s.action
        })
      )
    }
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

    const bytes = encodeState({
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
    })

    const spectatorBaseDiv = 1

    for (const peer of this.peers.values()) {
      if (!peer.compatible || peer.role === 'lobby') continue
      if (this.busyUnreliable.has(peer.peerId)) continue

      const baseDiv = peer.role === 'spectator' ? spectatorBaseDiv : 1
      const totalDiv = baseDiv * peer.sendDivider
      if (this.sendTick % totalDiv !== 0) continue

      const res = this.stateCh.send(bytes, { to: peer.peerId }).get(peer.peerId)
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
      signalingMode: this.invite.mode,
      signalingState:
        this.invite.mode === 'tab'
          ? (this.room?.signalingState ?? 'connecting')
          : this.mqttSignalingState,
      encrypted: this.encrypted,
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
      voice: this.voice.getSnapshot()
    }
  }

  leave(): void {
    this.left = true
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    if (this.discoveryTimer !== null) {
      window.clearTimeout(this.discoveryTimer)
      this.discoveryTimer = null
    }
    this.voice.dispose()
    this.sessionAbort?.abort()
    this.sessionAbort = null
    this.room?.leave()
    this.room = null
    this.stateCh = null
    this.ctrlCh = null
    this.peers.clear()
    this.busyUnreliable.clear()
    this.interp.clear()
    this.selfScore = 0
    this.notice = null
    this.noticeCode = null
    this.mqttSignalingState = 'connecting'
    this.activeWorld = null
  }

  /** Advance the per-peer interpolation clocks once per rAF frame (using performance.now()). */
  advancePeerInterpolation(nowMs: number): void {
    this.interp.advance(nowMs)
  }

  /**
   * Sync buffered/interpolated peer states into `world.peers` once per local simulation tick
   * so hitboxes match the rendered ships and no mid-frame mutations occur.
   */
  syncInterpolatedPeersToWorld(world: MultiplayerWorldState): void {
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

  private broadcastHello(toPeerId?: string): void {
    if (!this.ctrlCh || !this.slots) return
    const holder = this.selfSlot >= 0 ? this.slots.getSlot(this.selfSlot) : null
    const bytes = encodeHello({
      protoVersion: PROTO_VERSION,
      stepRateHz: this.stepRateHz,
      role: this.selfRole,
      slot: this.selfSlot,
      claimSeq: holder?.claimSeq ?? this.slots.clock,
      away: this.selfAway,
      name: this.selfName
    })
    this.ctrlCh.send(bytes, toPeerId ? { to: toPeerId } : undefined)
  }

  private handlePeerJoin(peerId: string): void {
    const now = performance.now()
    this.peers.set(peerId, {
      peerId,
      name: peerId.slice(0, 6),
      role: 'lobby',
      slot: -1,
      away: false,
      silent: false,
      compatible: true,
      incompatibleReason: null,
      rttMs: null,
      route: 'unknown',
      lastHeardMs: now,
      lastStateStep: 0,
      lastScore: 0,
      sendDivider: 1
    })
    this.broadcastHello(peerId)
    this.onUpdate?.()
  }

  private handlePeerLeave(peerId: string): void {
    const peer = this.peers.get(peerId)
    this.peers.delete(peerId)
    this.busyUnreliable.delete(peerId)
    this.slots?.releasePeer(peerId)
    this.voice.removePeer(peerId)
    this.interp.removePeer(peerId)

    if (this.activeWorld) {
      if (peer && peer.slot >= 0 && peer.slot <= 3 && this.activeWorld.peers[peer.slot]?.peerId === peerId) {
        this.activeWorld.peers[peer.slot] = null
      }
      delete this.activeWorld.seenEvents[`hit:${peerId}`]
      delete this.activeWorld.seenEvents[`sat:${peerId}`]
      delete this.activeWorld.collectedPeerSats[peerId]
    }
    if (this.peers.size === 0 && this.selfRole === 'lobby') {
      this.stepRateLocked = false
    }
    this.onUpdate?.()
  }

  private handleReliable(from: string, bytes: Uint8Array): void {
    const msg = decodeReliable(bytes)
    if (!msg) return
    const peer = this.peers.get(from)
    if (!peer) return
    peer.lastHeardMs = performance.now()
    peer.silent = false

    switch (msg.type) {
      case MSG_HELLO: {
        peer.name = msg.name || peer.name
        peer.away = msg.away

        if (msg.protoVersion !== PROTO_VERSION) {
          peer.compatible = false
          peer.incompatibleReason = `Protocol v${msg.protoVersion} mismatch`
          this.onUpdate?.()
          return
        }

        if (msg.stepRateHz !== this.stepRateHz) {
          peer.compatible = false
          peer.incompatibleReason = `Step rate ${msg.stepRateHz}Hz ≠ ${this.stepRateHz}Hz`
          this.onUpdate?.()
          return
        }

        peer.compatible = true
        peer.incompatibleReason = null

        // Never grant player role/slot unless Lamport slot arbitration agrees
        if (msg.role === 'player' && msg.slot >= 0 && msg.slot <= 3 && this.slots) {
          const res = this.slots.applyRemoteClaim(from, msg.slot, msg.claimSeq, peer.name)
          if (res.winnerPeerId === from) {
            if (peer.slot !== msg.slot) {
              peer.lastScore = 0
              peer.lastStateStep = 0
              this.interp.removePeer(from)
            }
            peer.role = 'player'
            peer.slot = msg.slot
            this.slots.updateHolderName(from, peer.name)
          } else {
            peer.role = 'lobby'
            peer.slot = -1
            peer.lastScore = 0
            peer.lastStateStep = 0
            this.interp.removePeer(from)
          }
          if (res.selfEvicted) {
            this.handleSelfEvicted(msg.slot, peer.name)
          }
        } else {
          peer.role = msg.role === 'spectator' ? 'spectator' : 'lobby'
          peer.slot = -1
          peer.lastScore = 0
          peer.lastStateStep = 0
          this.interp.removePeer(from)
          this.slots?.observeClock(msg.claimSeq)
          this.slots?.releasePeer(from)
        }
        this.onUpdate?.()
        break
      }

      case MSG_SLOT_CLAIM: {
        if (!peer.compatible || !this.slots) return
        peer.name = msg.name || peer.name
        const res = this.slots.applyRemoteClaim(from, msg.slot, msg.claimSeq, peer.name)
        if (res.winnerPeerId === from) {
          peer.role = 'player'
          peer.slot = msg.slot
          peer.lastStateStep = 0
          peer.lastScore = 0
          this.interp.removePeer(from)
        }
        if (res.selfEvicted) {
          this.handleSelfEvicted(msg.slot, peer.name)
        }
        this.onUpdate?.()
        break
      }

      case MSG_SLOT_RELEASE: {
        this.slots?.releaseSlot(from, msg.slot)
        if (peer.slot === msg.slot) {
          peer.slot = -1
          peer.role = 'lobby'
          peer.lastStateStep = 0
          peer.lastScore = 0
        }
        this.interp.removePeer(from)
        if (this.activeWorld && this.activeWorld.peers[msg.slot]?.peerId === from) {
          this.activeWorld.peers[msg.slot] = null
        }
        this.onUpdate?.()
        break
      }

      case MSG_AWAY: {
        peer.away = msg.away
        this.onUpdate?.()
        break
      }

      case MSG_HIT: {
        // Ignore HIT from non-slot-holders (ch18-protocol.html L560-562)
        if (!peer.compatible || peer.role !== 'player' || peer.slot < 0) return
        this.pendingHits.push({
          senderPeerId: from,
          senderName: peer.name,
          eventSeq: msg.eventSeq,
          victimPeerId: msg.victimPeerId,
          victimSlot: msg.victimSlot,
          victimLifeId: msg.victimLifeId,
          powered: msg.powered
        })
        break
      }

      case MSG_SAT: {
        if (!peer.compatible || peer.role !== 'player' || peer.slot < 0) return
        this.pendingSats.push({
          senderPeerId: from,
          eventSeq: msg.eventSeq,
          ownerPeerId: msg.ownerPeerId,
          ownerSlot: msg.ownerSlot,
          satId: msg.satId,
          action: msg.action
        })
        break
      }
    }
  }

  private handleUnreliable(from: string, bytes: Uint8Array): void {
    const msg = decodeUnreliable(bytes)
    if (!msg) return
    const peer = this.peers.get(from)
    if (!peer) return
    peer.lastHeardMs = performance.now()
    peer.silent = false

    if (msg.type === MSG_PING) {
      this.stateCh?.send(encodePingPong(MSG_PONG, msg.seq, msg.sentMs), { to: from })
      return
    }
    if (msg.type === MSG_PONG) {
      const rtt = Math.max(0, Math.round(performance.now() - msg.sentMs))
      peer.rttMs = rtt
      return
    }

    if (msg.type === MSG_STATE) {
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
  }

  private handleRoomError(err: RoomError): void {
    this.noticeCode = err.code
    this.notice = formatRoomError(err)
    this.onUpdate?.()
  }

  private handleSelfEvicted(slot: number, winnerName: string): void {
    this.selfRole = 'lobby'
    this.selfSlot = -1
    this.selfScore = 0
    this.activeWorld = null
    this.interp.clear()
    this.ctrlCh?.send(encodeSlotRelease(slot))
    this.noticeCode = null
    this.notice = `Slot ${slot + 1} was claimed first by ${winnerName}. Returned to lobby.`
    this.broadcastHello()
    this.onSlotEvicted?.(this.notice)
  }

  private sendPingsAndCheckLiveness(): void {
    if (!this.stateCh) return
    const now = performance.now()
    this.pingSeq += 1
    const pingBytes = encodePingPong(MSG_PING, this.pingSeq, now)

    for (const peer of this.peers.values()) {
      this.stateCh.send(pingBytes, { to: peer.peerId })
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

  private async pollStats(): Promise<void> {
    const room = this.room
    if (!room || this.left || this.peers.size === 0) return
    for (const peer of this.peers.values()) {
      const stats = await room.getStats(peer.peerId)
      if (this.left || this.room !== room) return
      if (!stats) continue
      if (stats.rttMs !== null) peer.rttMs = stats.rttMs
      peer.route = stats.route
      if (stats.bufferedUnreliable > BUFFER_HIGH_BYTES) {
        peer.sendDivider = Math.min(4, peer.sendDivider * 2)
      } else if (stats.bufferedUnreliable < BUFFER_LOW_BYTES && peer.sendDivider > 1) {
        peer.sendDivider = Math.max(1, Math.floor(peer.sendDivider / 2))
      }
    }
    if (!this.left && this.room === room) {
      this.onUpdate?.()
    }
  }
}
