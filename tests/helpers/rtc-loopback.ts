/**
 * Deterministic in-memory WebRTC PeerConnection + DataChannel + Signaling loopback harness
 * for fast (<50 ms) multi-peer NetWarsRoom integration testing in Node 22+ / Vitest without
 * mutating globalThis.
 *
 * Implements the exact subset required by @dimchansky/meshpost v0.4.1:
 * - Pre-negotiated DataChannels (id 0 unreliable, id 1 reliable) with FIFO microtask framing
 * - Standalone ArrayBuffer delivery for binary frames & string delivery for control frames
 * - Unique colon-delimited SHA-256 DTLS SDP fingerprints for genuine WebCrypto ECDSA P-256 binding
 * - Media track attachment / replaceTrack / ontrack preserving stream.id
 * - Spec-shaped getStats() report (currentRoundTripTime, direct/relay candidate pairs, byte counts)
 */

import type { RTCPeerConnectionConstructor } from '@dimchansky/meshpost/room'
import type { Discovery, Signal, Signaling } from '@dimchansky/meshpost/signaling'

export interface LoopbackNetworkOptions {
  rttMs?: number
  route?: 'direct' | 'relay'
}

export interface LoopbackNetwork {
  readonly signaling: Signaling
  readonly RTCPeerConnection: RTCPeerConnectionConstructor
  setMetrics(patch: LoopbackNetworkOptions): void
  getActivePeerConnectionCount(): number
  getOfferCount(): number
  getReplaceTrackCount(): number
}

type ListenerEntry = {
  raw: EventListenerOrEventListenerObject
  fn: (ev: unknown) => void
  once: boolean
}

interface AttachedTrackEntry {
  streamId: string
  track: MediaStreamTrack | null
  sender: RTCRtpSender
}

interface SdpStreamDescriptor {
  streamId: string
  trackId: string
  kind: string
}

function makeSha256Fingerprint(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':')
}

function byteLengthOf(data: string | ArrayBuffer | ArrayBufferView): number {
  if (typeof data === 'string') return new TextEncoder().encode(data).byteLength
  if (data instanceof ArrayBuffer) return data.byteLength
  return data.byteLength
}

class LoopbackDataChannel {
  readonly id: number
  readonly label: string
  readonly ordered: boolean
  readonly protocol: string
  binaryType: BinaryType = 'arraybuffer'
  bufferedAmount = 0
  bufferedAmountLowThreshold = 0
  readyState: RTCDataChannelState = 'connecting'

  onopen: ((this: RTCDataChannel, ev: Event) => unknown) | null = null
  onmessage: ((this: RTCDataChannel, ev: MessageEvent) => unknown) | null = null
  onclose: ((this: RTCDataChannel, ev: Event) => unknown) | null = null
  onerror: ((this: RTCDataChannel, ev: Event) => unknown) | null = null
  onbufferedamountlow: ((this: RTCDataChannel, ev: Event) => unknown) | null = null

  private readonly listeners = new Map<string, Set<ListenerEntry>>()
  peerChannel: LoopbackDataChannel | null = null

  constructor(
    private readonly owner: LoopbackPeerConnectionImpl,
    label: string,
    init?: RTCDataChannelInit
  ) {
    this.label = label
    this.id = init?.id ?? 0
    this.ordered = init?.ordered ?? true
    this.protocol = init?.protocol ?? ''
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (!listener) return
    const once = typeof options === 'object' && Boolean(options?.once)
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    for (const existing of set) {
      if (existing.raw === listener) return
    }
    const fn =
      typeof listener === 'function'
        ? (ev: unknown) => listener(ev as Event)
        : (ev: unknown) => listener.handleEvent(ev as Event)
    set.add({ raw: listener, fn, once })
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null
  ): void {
    if (!listener) return
    const set = this.listeners.get(type)
    if (!set) return
    for (const entry of [...set]) {
      if (entry.raw === listener) set.delete(entry)
    }
  }

  emit(type: string, ev: unknown): void {
    const handler =
      type === 'open'
        ? this.onopen
        : type === 'message'
          ? this.onmessage
          : type === 'close'
            ? this.onclose
            : type === 'error'
              ? this.onerror
              : type === 'bufferedamountlow'
                ? this.onbufferedamountlow
                : null
    if (typeof handler === 'function') {
      ;(handler as (ev: unknown) => void).call(this as unknown as RTCDataChannel, ev)
    }
    const set = this.listeners.get(type)
    if (!set) return
    for (const entry of [...set]) {
      if (!set.has(entry)) continue
      if (entry.once) set.delete(entry)
      entry.fn(ev)
    }
  }

  openNow(): void {
    if (this.readyState !== 'connecting') return
    this.readyState = 'open'
    this.emit('open', { type: 'open' })
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== 'open') {
      const err = new Error('RTCDataChannel is not open')
      err.name = 'InvalidStateError'
      throw err
    }
    const bytes = byteLengthOf(data)
    this.owner.bytesSent += bytes

    let payload: string | ArrayBuffer
    if (typeof data === 'string') {
      payload = data
    } else if (data instanceof ArrayBuffer) {
      payload = data.slice(0)
    } else {
      payload = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer
    }

    const target = this.peerChannel
    queueMicrotask(() => {
      if (!target || target.readyState !== 'open') return
      target.owner.bytesReceived += bytes
      target.emit('message', { type: 'message', data: payload })
    })
  }

  close(): void {
    if (this.readyState === 'closed' || this.readyState === 'closing') return
    this.readyState = 'closing'
    const remote = this.peerChannel
    this.peerChannel = null
    queueMicrotask(() => {
      if (this.readyState === 'closed') return
      this.readyState = 'closed'
      this.emit('close', { type: 'close' })
      if (remote && remote.readyState !== 'closed') {
        remote.peerChannel = null
        remote.readyState = 'closed'
        remote.emit('close', { type: 'close' })
      }
    })
  }

  closeImmediateFromOwner(): void {
    if (this.readyState === 'closed') return
    const remote = this.peerChannel
    this.peerChannel = null
    this.readyState = 'closed'
    queueMicrotask(() => {
      this.emit('close', { type: 'close' })
      if (remote && remote.readyState !== 'closed') {
        remote.peerChannel = null
        remote.readyState = 'closed'
        remote.emit('close', { type: 'close' })
      }
    })
  }
}

class LoopbackPeerConnectionImpl {
  readonly pcId = crypto.randomUUID()
  readonly fingerprint = makeSha256Fingerprint()
  signalingState: RTCSignalingState = 'stable'
  connectionState: RTCPeerConnectionState = 'new'
  iceGatheringState: RTCIceGatheringState = 'complete'
  localDescription: RTCSessionDescriptionInit | null = null
  currentLocalDescription: RTCSessionDescriptionInit | null = null
  remoteDescription: RTCSessionDescriptionInit | null = null
  currentRemoteDescription: RTCSessionDescriptionInit | null = null
  readonly sctp = { maxMessageSize: 16384 }

  onicecandidate: ((this: RTCPeerConnection, ev: RTCPeerConnectionIceEvent) => unknown) | null =
    null
  onicegatheringstatechange: ((this: RTCPeerConnection, ev: Event) => unknown) | null = null
  onconnectionstatechange: ((this: RTCPeerConnection, ev: Event) => unknown) | null = null
  ontrack: ((this: RTCPeerConnection, ev: RTCTrackEvent) => unknown) | null = null

  bytesSent = 0
  bytesReceived = 0
  closed = false
  remotePcId: string | null = null
  remoteStreamSpecs: SdpStreamDescriptor[] = []
  pairedPc: LoopbackPeerConnectionImpl | null = null

  readonly channels = new Map<number, LoopbackDataChannel>()
  readonly attachedTracks: AttachedTrackEntry[] = []
  readonly deliveredRemoteStreamIds = new Set<string>()

  constructor(
    private readonly registry: Map<string, LoopbackPeerConnectionImpl>,
    private readonly getMetrics: () => Required<LoopbackNetworkOptions>,
    private readonly onOfferCreated: () => void,
    private readonly onTrackReplaced: () => void
  ) {
    this.registry.set(this.pcId, this)
  }

  createDataChannel(label: string, dataChannelDict?: RTCDataChannelInit): RTCDataChannel {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    const ch = new LoopbackDataChannel(this, label, dataChannelDict)
    this.channels.set(ch.id, ch)
    return ch as unknown as RTCDataChannel
  }

  addTrack(track: MediaStreamTrack, ...streams: MediaStream[]): RTCRtpSender {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    const streamId = streams[0]?.id ?? crypto.randomUUID()
    const entry: AttachedTrackEntry = {
      streamId,
      track,
      sender: null as unknown as RTCRtpSender
    }
    entry.sender = {
      get track() {
        return entry.track
      },
      replaceTrack: async (nextTrack: MediaStreamTrack | null): Promise<void> => {
        if (this.closed) throw new Error('RTCPeerConnection is closed')
        entry.track = nextTrack
        this.onTrackReplaced()
      }
    } as unknown as RTCRtpSender
    this.attachedTracks.push(entry)
    return entry.sender
  }

  removeTrack(sender: RTCRtpSender): void {
    const idx = this.attachedTracks.findIndex((e) => e.sender === sender)
    if (idx !== -1) this.attachedTracks.splice(idx, 1)
  }

  private buildSdp(): string {
    const specs: SdpStreamDescriptor[] = this.attachedTracks
      .filter((e): e is AttachedTrackEntry & { track: MediaStreamTrack } => e.track !== null)
      .map((e) => ({
        streamId: e.streamId,
        trackId: e.track.id || crypto.randomUUID(),
        kind: e.track.kind || 'audio'
      }))
    return [
      'v=0',
      'o=- 1 1 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      `a=fingerprint:sha-256 ${this.fingerprint}`,
      `a=x-loopback-pc:${this.pcId}`,
      `a=x-loopback-streams:${JSON.stringify(specs)}`,
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 127.0.0.1',
      'a=sctp-port:5000',
      'a=max-message-size:16384',
      ''
    ].join('\r\n')
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    this.onOfferCreated()
    return { type: 'offer', sdp: this.buildSdp() }
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    return { type: 'answer', sdp: this.buildSdp() }
  }

  async setLocalDescription(description?: RTCLocalSessionDescriptionInit): Promise<void> {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    if (description?.type === 'rollback') {
      this.signalingState = 'stable'
      this.localDescription = this.currentLocalDescription
      return
    }
    const desc: RTCSessionDescriptionInit = {
      type: (description?.type ?? 'offer') as RTCSdpType,
      sdp: description?.sdp ?? this.buildSdp()
    }
    this.localDescription = desc
    if (desc.type === 'offer') {
      this.signalingState = 'have-local-offer'
      queueMicrotask(() => {
        if (!this.closed) {
          this.onicecandidate?.call(
            this as unknown as RTCPeerConnection,
            { candidate: null } as unknown as RTCPeerConnectionIceEvent
          )
        }
      })
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable'
      this.currentLocalDescription = desc
      this.currentRemoteDescription = this.remoteDescription
      queueMicrotask(() => {
        if (!this.closed) {
          this.onicecandidate?.call(
            this as unknown as RTCPeerConnection,
            { candidate: null } as unknown as RTCPeerConnectionIceEvent
          )
        }
      })
      this.tryCompleteHandshake()
    }
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) throw new Error('RTCPeerConnection is closed')
    const sdp = description.sdp ?? ''
    const pcMatch = /^a=x-loopback-pc:([^\r\n]+)$/m.exec(sdp)
    if (pcMatch?.[1]) {
      this.remotePcId = pcMatch[1].trim()
    }
    const streamMatch = /^a=x-loopback-streams:([^\r\n]+)$/m.exec(sdp)
    if (streamMatch?.[1]) {
      try {
        const parsed = JSON.parse(streamMatch[1]) as SdpStreamDescriptor[]
        if (Array.isArray(parsed)) this.remoteStreamSpecs = parsed
      } catch {
        this.remoteStreamSpecs = []
      }
    }
    this.remoteDescription = description
    if (description.type === 'offer') {
      this.signalingState = 'have-remote-offer'
    } else if (description.type === 'answer') {
      this.signalingState = 'stable'
      this.currentLocalDescription = this.localDescription
      this.currentRemoteDescription = description
      this.tryCompleteHandshake()
    }
  }

  async addIceCandidate(): Promise<void> {
    // Loopback transport connects in-memory without network candidates.
  }

  private tryCompleteHandshake(): void {
    if (this.closed || this.signalingState !== 'stable' || !this.remotePcId) return
    const other = this.registry.get(this.remotePcId)
    if (!other || other.closed || other.signalingState !== 'stable') return
    if (other.remotePcId !== this.pcId) return

    const firstLink = this.pairedPc !== other
    this.pairedPc = other
    other.pairedPc = this

    if (firstLink) {
      for (const [id, ch] of this.channels) {
        const otherCh = other.channels.get(id)
        if (otherCh) {
          ch.peerChannel = otherCh
          otherCh.peerChannel = ch
        }
      }
    }

    this.deliverRemoteTracks()
    other.deliverRemoteTracks()

    if (firstLink) {
      queueMicrotask(() => {
        if (this.closed || other.closed) return
        this.connectionState = 'connected'
        other.connectionState = 'connected'
        this.onconnectionstatechange?.call(
          this as unknown as RTCPeerConnection,
          { type: 'connectionstatechange' } as Event
        )
        other.onconnectionstatechange?.call(
          other as unknown as RTCPeerConnection,
          { type: 'connectionstatechange' } as Event
        )
        for (const ch of this.channels.values()) ch.openNow()
        for (const ch of other.channels.values()) ch.openNow()
      })
    }
  }

  private deliverRemoteTracks(): void {
    const activeIds = new Set(this.remoteStreamSpecs.map((s) => s.streamId))
    for (const oldId of [...this.deliveredRemoteStreamIds]) {
      if (!activeIds.has(oldId)) this.deliveredRemoteStreamIds.delete(oldId)
    }
    for (const spec of this.remoteStreamSpecs) {
      if (this.deliveredRemoteStreamIds.has(spec.streamId)) continue
      this.deliveredRemoteStreamIds.add(spec.streamId)
      const remoteTrack = {
        id: spec.trackId,
        kind: spec.kind,
        enabled: true,
        readyState: 'live',
        stop() {},
        addEventListener() {},
        removeEventListener() {}
      } as unknown as MediaStreamTrack
      const remoteStream = {
        id: spec.streamId,
        getTracks: () => [remoteTrack],
        getAudioTracks: () => (spec.kind === 'audio' ? [remoteTrack] : []),
        getVideoTracks: () => (spec.kind === 'video' ? [remoteTrack] : [])
      } as unknown as MediaStream
      queueMicrotask(() => {
        if (this.closed) return
        this.ontrack?.call(
          this as unknown as RTCPeerConnection,
          { track: remoteTrack, streams: [remoteStream] } as unknown as RTCTrackEvent
        )
      })
    }
  }

  async getStats(): Promise<RTCStatsReport> {
    const metrics = this.getMetrics()
    const candType = metrics.route === 'relay' ? 'relay' : 'host'
    const entries = new Map<string, unknown>([
      ['transport-1', { type: 'transport', selectedCandidatePairId: 'pair-1' }],
      [
        'pair-1',
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          selected: true,
          currentRoundTripTime: metrics.rttMs / 1000,
          localCandidateId: 'loc-1',
          remoteCandidateId: 'rem-1'
        }
      ],
      ['loc-1', { type: 'local-candidate', candidateType: candType }],
      ['rem-1', { type: 'remote-candidate', candidateType: 'host' }],
      [
        'dc-0',
        {
          type: 'data-channel',
          bytesSent: this.bytesSent,
          bytesReceived: this.bytesReceived
        }
      ]
    ])
    return entries as unknown as RTCStatsReport
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.registry.delete(this.pcId)
    this.signalingState = 'closed'
    this.connectionState = 'closed'
    const other = this.pairedPc
    this.pairedPc = null

    for (const ch of this.channels.values()) {
      ch.closeImmediateFromOwner()
    }

    if (other && !other.closed && other.pairedPc === this) {
      other.pairedPc = null
      queueMicrotask(() => {
        if (other.closed) return
        other.connectionState = 'closed'
        other.onconnectionstatechange?.call(
          other as unknown as RTCPeerConnection,
          { type: 'connectionstatechange' } as Event
        )
      })
    }
  }
}

export function createLoopbackNetwork(initial?: LoopbackNetworkOptions): LoopbackNetwork {
  let rttMs = initial?.rttMs ?? 24
  let route: 'direct' | 'relay' = initial?.route ?? 'direct'

  const registry = new Map<string, LoopbackPeerConnectionImpl>()
  const rooms = new Map<string, Map<string, Discovery>>()
  let offerCount = 0
  let replaceTrackCount = 0

  const getMetrics = () => ({ rttMs, route })

  const RTCPeerConnection = class extends LoopbackPeerConnectionImpl {
    constructor() {
      super(
        registry,
        getMetrics,
        () => {
          offerCount += 1
        },
        () => {
          replaceTrackCount += 1
        }
      )
    }
  } as unknown as RTCPeerConnectionConstructor

  const broadcastRosters = (bucket: Map<string, Discovery>) => {
    const allIds = [...bucket.keys()]
    for (const [selfId, disc] of bucket) {
      disc.roster(allIds.filter((id) => id !== selfId))
    }
  }

  const signaling: Signaling = (discovery: Discovery) => {
    const key = `${discovery.appId}:${discovery.room}:${discovery.password ?? ''}`
    let bucket = rooms.get(key)
    if (!bucket) {
      bucket = new Map()
      rooms.set(key, bucket)
    }
    const roomBucket = bucket
    let closed = false
    roomBucket.set(discovery.self, discovery)

    queueMicrotask(() => {
      if (closed) return
      discovery.status('online')
      broadcastRosters(roomBucket)
    })

    return {
      trickle: true,
      send(to: string, signal: Signal): boolean {
        if (closed || !roomBucket.has(discovery.self)) return false
        const target = roomBucket.get(to)
        if (!target) return false
        queueMicrotask(() => {
          if (closed || !roomBucket.has(to)) return
          target.receive(discovery.self, signal)
        })
        return true
      },
      close(): void {
        if (closed) return
        closed = true
        roomBucket.delete(discovery.self)
        if (roomBucket.size === 0) {
          rooms.delete(key)
        } else {
          queueMicrotask(() => broadcastRosters(roomBucket))
        }
      }
    }
  }

  return {
    signaling,
    RTCPeerConnection,
    setMetrics(patch: LoopbackNetworkOptions) {
      if (patch.rttMs !== undefined) rttMs = patch.rttMs
      if (patch.route !== undefined) route = patch.route
    },
    getActivePeerConnectionCount() {
      return registry.size
    },
    getOfferCount() {
      return offerCount
    },
    getReplaceTrackCount() {
      return replaceTrackCount
    }
  }
}
