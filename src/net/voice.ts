/**
 * Serverless P2P voice chat controller for @dimchansky/meshpost 0.2.0.
 *
 * - Always-listen incoming audio via hidden <audio autoplay playsinline> elements.
 * - Variant 1 (instant soft mute): first toggleMic() acquires local microphone with AEC/NS/AGC
 *   and calls attachStream(stream); subsequent toggles flip track.enabled with zero renegotiation.
 * - Clean autoplay & AudioContext recovery after reload / #c=... auto-join via unlockPlayback().
 * - Speaking activity indicator via a single lazy AudioContext + AnalyserNode (never routed to
 *   audioCtx.destination, avoiding double playback).
 */

import {
  getIosAudioSessionType,
  setIosAudioSessionType,
  type IosAudioSessionType
} from '../audio/session'

export type MicStatus = 'off' | 'requesting' | 'live' | 'muted' | 'error'

export interface VoiceSnapshot {
  micStatus: MicStatus
  micError: string | null
  autoplayBlocked: boolean
  deafened: boolean
  volume: number
  remotePeerIds: string[]
  speakingPeerIds: string[]
  selfSpeaking: boolean
}

export interface VoiceAudioElementLike {
  autoplay: boolean
  playsInline?: boolean
  hidden: boolean
  volume: number
  muted: boolean
  paused: boolean
  srcObject: MediaStream | null
  play(): Promise<void> | undefined
  remove(): void
}

export interface VoiceAnalyserLike {
  fftSize: number
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void
}

export interface VoiceSourceLike {
  connect(dest: VoiceAnalyserLike): void
  disconnect(): void
}

export interface VoiceAudioContextLike {
  state: AudioContextState | 'interrupted'
  resume(): Promise<void>
  close(): Promise<void>
  createMediaStreamSource(stream: MediaStream): VoiceSourceLike
  createAnalyser(): VoiceAnalyserLike
}

function isAudioCtxResumable(ctx: VoiceAudioContextLike | null): boolean {
  return ctx !== null && ctx.state !== 'running' && ctx.state !== 'closed'
}

export interface VoiceControllerDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  createAudioElement?: () => VoiceAudioElementLike
  createAudioContext?: () => VoiceAudioContextLike
  setIntervalFn?: (fn: () => void, ms: number) => number
  clearIntervalFn?: (id: number) => void
}

export interface VoiceControllerOptions {
  volume?: number
  deafened?: boolean
  attachStream: (stream: MediaStream) => void
  detachStream: (stream: MediaStream) => void
  onChange: () => void
  deps?: VoiceControllerDeps
}

interface MeterEntry {
  source?: VoiceSourceLike
  analyser?: VoiceAnalyserLike
  data?: Uint8Array<ArrayBuffer>
}

interface RemoteStreamEntry extends MeterEntry {
  audio: VoiceAudioElementLike
}

const METER_INTERVAL_MS = 180
const SPEAK_RMS_THRESHOLD = 0.03

function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

function measureSpeaking(entry: MeterEntry): boolean {
  if (!entry.analyser || !entry.data) return false
  entry.analyser.getByteTimeDomainData(entry.data)
  let sum = 0
  for (let i = 0; i < entry.data.length; i++) {
    const d = (entry.data[i]! - 128) / 128
    sum += d * d
  }
  return Math.sqrt(sum / entry.data.length) > SPEAK_RMS_THRESHOLD
}

function formatMicError(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission denied — allow mic access in browser settings.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone device found.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is already in use by another application.'
  }
  return 'Could not access microphone (check browser permissions).'
}

export class VoiceController {
  private readonly attachStream: (stream: MediaStream) => void
  private readonly detachStream: (stream: MediaStream) => void
  private readonly onChange: () => void
  private readonly deps: VoiceControllerDeps

  private localStream: MediaStream | null = null
  private localMeter: MeterEntry | null = null
  private localTrackEndedCleanups: Array<() => void> = []
  private micStatus: MicStatus = 'off'
  private micError: string | null = null
  private selfSpeaking = false

  private volume: number
  private deafened: boolean
  private disposed = false
  private audioSessionSwitched = false
  private prevAudioSessionType: IosAudioSessionType | null = null

  private audioCtx: VoiceAudioContextLike | null = null
  private meterTimer: number | null = null
  private readonly remotePeers = new Map<string, Map<string, RemoteStreamEntry>>()
  private readonly blockedAudios = new Set<VoiceAudioElementLike>()
  private readonly speakingPeers = new Set<string>()

  constructor(opts: VoiceControllerOptions) {
    this.attachStream = opts.attachStream
    this.detachStream = opts.detachStream
    this.onChange = opts.onChange
    this.deps = opts.deps ?? {}
    this.volume = clampVolume(opts.volume ?? 1)
    this.deafened = Boolean(opts.deafened)
  }

  getSnapshot(): VoiceSnapshot {
    return {
      micStatus: this.micStatus,
      micError: this.micError,
      autoplayBlocked: this.blockedAudios.size > 0,
      deafened: this.deafened,
      volume: this.volume,
      remotePeerIds: Array.from(this.remotePeers.keys()),
      speakingPeerIds: Array.from(this.speakingPeers),
      selfSpeaking: this.selfSpeaking
    }
  }

  needsPlaybackUnlock(): boolean {
    if (this.disposed) return false
    return this.blockedAudios.size > 0 || isAudioCtxResumable(this.audioCtx)
  }

  setVolume(volume: number): void {
    const next = clampVolume(volume)
    if (next === this.volume) return
    this.volume = next
    for (const byPeer of this.remotePeers.values()) {
      for (const entry of byPeer.values()) {
        entry.audio.volume = next
      }
    }
    this.onChange()
  }

  setDeafened(deafened: boolean): void {
    const next = Boolean(deafened)
    if (next === this.deafened) return
    this.deafened = next
    for (const byPeer of this.remotePeers.values()) {
      for (const entry of byPeer.values()) {
        entry.audio.muted = next
      }
    }
    if (!next) {
      void this.unlockPlayback()
    }
    this.onChange()
  }

  async toggleMic(): Promise<void> {
    if (this.disposed || this.micStatus === 'requesting') return

    // Variant 1 (instant soft mute): flip track.enabled with zero renegotiation
    if (this.localStream) {
      const nextMuted = this.micStatus === 'live'
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !nextMuted
      }
      this.micStatus = nextMuted ? 'muted' : 'live'
      this.micError = null
      if (nextMuted) {
        this.selfSpeaking = false
      }
      this.onChange()
      return
    }

    const getUserMedia =
      this.deps.getUserMedia ??
      (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
        ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
        : undefined)

    if (!getUserMedia) {
      this.micStatus = 'error'
      this.micError = 'Microphone requires HTTPS or localhost.'
      this.onChange()
      return
    }

    this.micStatus = 'requesting'
    this.micError = null
    this.onChange()

    const prevSession = getIosAudioSessionType()
    if (prevSession !== 'play-and-record' && setIosAudioSessionType('play-and-record')) {
      this.audioSessionSwitched = true
      this.prevAudioSessionType = prevSession
    }

    let stream: MediaStream
    try {
      stream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch (err) {
      this.restoreAudioSession()
      if (this.disposed) return
      this.micStatus = 'error'
      this.micError = formatMicError(err)
      this.onChange()
      return
    }

    if (this.disposed) {
      this.restoreAudioSession()
      for (const track of stream.getTracks()) track.stop()
      return
    }

    try {
      this.attachStream(stream)
    } catch {
      this.restoreAudioSession()
      for (const track of stream.getTracks()) track.stop()
      this.micStatus = 'error'
      this.micError = 'Room is no longer active.'
      this.onChange()
      return
    }

    this.localStream = stream
    this.micStatus = 'live'
    this.micError = null

    const onEnded = (): void => this.handleLocalTrackEnded(stream)
    this.localTrackEndedCleanups = []
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', onEnded, { once: true })
      this.localTrackEndedCleanups.push(() => track.removeEventListener('ended', onEnded))
    }

    this.localMeter = this.createAnalyser(stream)
    this.ensureMeter()
    void this.unlockPlayback()
    this.onChange()
  }

  addRemoteStream(peerId: string, stream: MediaStream): void {
    if (this.disposed) return
    if (stream.getAudioTracks().length === 0) return

    let byPeer = this.remotePeers.get(peerId)
    if (!byPeer) {
      byPeer = new Map()
      this.remotePeers.set(peerId, byPeer)
    }
    if (byPeer.has(stream.id)) return

    const audio = this.createAudioElement()
    audio.autoplay = true
    audio.playsInline = true
    audio.hidden = true
    audio.volume = this.volume
    audio.muted = this.deafened
    audio.srcObject = stream

    const meter = this.createAnalyser(stream)
    byPeer.set(stream.id, { audio, ...meter })
    this.ensureMeter()

    const playPromise = audio.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => {
        if (this.disposed || !this.isTrackedAudio(audio)) return
        const prevBlocked = this.blockedAudios.size > 0
        this.blockedAudios.add(audio)
        if (!prevBlocked) {
          this.onChange()
        }
      })
    }

    this.onChange()
  }

  removeRemoteStream(peerId: string, stream: MediaStream): void {
    const byPeer = this.remotePeers.get(peerId)
    const entry = byPeer?.get(stream.id)
    if (!entry) return

    this.teardownRemoteEntry(entry)
    byPeer!.delete(stream.id)
    if (byPeer!.size === 0) {
      this.remotePeers.delete(peerId)
      this.speakingPeers.delete(peerId)
    }
    this.stopMeterIfEmpty()
    this.onChange()
  }

  removePeer(peerId: string): void {
    const byPeer = this.remotePeers.get(peerId)
    if (!byPeer) return
    for (const entry of byPeer.values()) {
      this.teardownRemoteEntry(entry)
    }
    this.remotePeers.delete(peerId)
    this.speakingPeers.delete(peerId)
    this.stopMeterIfEmpty()
    this.onChange()
  }

  async unlockPlayback(): Promise<void> {
    if (this.disposed) return
    // Fire resume() synchronously without awaiting first so audio.play() stays inside
    // the iOS Safari user-gesture call stack even if an earlier pointerdown resume() hung.
    const resumePromise = isAudioCtxResumable(this.audioCtx)
      ? this.audioCtx!.resume().catch(() => {})
      : undefined

    const candidates = new Set<VoiceAudioElementLike>(this.blockedAudios)
    for (const byPeer of this.remotePeers.values()) {
      for (const entry of byPeer.values()) {
        if (entry.audio.paused) {
          candidates.add(entry.audio)
        }
      }
    }
    if (candidates.size === 0) {
      if (resumePromise) await resumePromise
      return
    }

    const wasBlocked = this.blockedAudios.size > 0
    await Promise.all(
      Array.from(candidates).map(async (audio) => {
        if (this.disposed || !this.isTrackedAudio(audio)) {
          this.blockedAudios.delete(audio)
          return
        }
        try {
          const p = audio.play()
          if (p && typeof p.then === 'function') {
            await p
          }
          this.blockedAudios.delete(audio)
        } catch {
          if (!this.disposed && this.isTrackedAudio(audio)) {
            this.blockedAudios.add(audio)
          }
        }
      })
    )

    if (!this.disposed && wasBlocked !== (this.blockedAudios.size > 0)) {
      this.onChange()
    }
    if (resumePromise) {
      await resumePromise
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    for (const cleanup of this.localTrackEndedCleanups) cleanup()
    this.localTrackEndedCleanups = []

    this.localMeter?.source?.disconnect()
    this.localMeter = null
    this.selfSpeaking = false

    if (this.localStream) {
      const stream = this.localStream
      this.localStream = null
      for (const track of stream.getTracks()) track.stop()
    }
    this.micStatus = 'off'
    this.micError = null
    this.restoreAudioSession()

    for (const byPeer of this.remotePeers.values()) {
      for (const entry of byPeer.values()) {
        this.teardownRemoteEntry(entry)
      }
    }
    this.remotePeers.clear()
    this.blockedAudios.clear()
    this.speakingPeers.clear()
    this.stopMeterIfEmpty()
  }

  private handleLocalTrackEnded(stream: MediaStream): void {
    if (this.disposed || this.localStream !== stream) return
    for (const cleanup of this.localTrackEndedCleanups) cleanup()
    this.localTrackEndedCleanups = []

    this.localMeter?.source?.disconnect()
    this.localMeter = null
    this.localStream = null
    this.selfSpeaking = false
    this.micStatus = 'off'

    try {
      this.detachStream(stream)
    } catch {
      // Ignore if room is already closing
    }
    for (const track of stream.getTracks()) track.stop()

    this.stopMeterIfEmpty()
    this.restoreAudioSession()
    this.onChange()
  }

  private restoreAudioSession(): void {
    if (!this.audioSessionSwitched) return
    this.audioSessionSwitched = false
    const target = this.prevAudioSessionType ?? 'playback'
    this.prevAudioSessionType = null
    setIosAudioSessionType(target)
  }

  private createAudioElement(): VoiceAudioElementLike {
    if (this.deps.createAudioElement) {
      return this.deps.createAudioElement()
    }
    const audio = document.createElement('audio')
    audio.setAttribute('playsinline', '')
    document.body.append(audio)
    return audio as unknown as VoiceAudioElementLike
  }

  private isTrackedAudio(audio: VoiceAudioElementLike): boolean {
    for (const byPeer of this.remotePeers.values()) {
      for (const entry of byPeer.values()) {
        if (entry.audio === audio) return true
      }
    }
    return false
  }

  private teardownRemoteEntry(entry: RemoteStreamEntry): void {
    this.blockedAudios.delete(entry.audio)
    entry.source?.disconnect()
    entry.audio.srcObject = null
    entry.audio.remove()
  }

  private createAnalyser(stream: MediaStream): MeterEntry {
    try {
      let ctx = this.audioCtx
      if (!ctx) {
        if (this.deps.createAudioContext) {
          ctx = this.deps.createAudioContext()
        } else if (typeof AudioContext === 'function') {
          ctx = new AudioContext() as unknown as VoiceAudioContextLike
        } else {
          return {}
        }
        this.audioCtx = ctx
      }
      if (isAudioCtxResumable(ctx)) {
        void ctx.resume().catch(() => {})
      }
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      source.connect(analyser)
      return { source, analyser, data: new Uint8Array(analyser.fftSize) }
    } catch {
      return {}
    }
  }

  private ensureMeter(): void {
    if (this.meterTimer !== null) return
    if (this.remotePeers.size === 0 && !this.localMeter) return

    const setIntervalFn =
      this.deps.setIntervalFn ??
      ((fn: () => void, ms: number) => window.setInterval(fn, ms))

    this.meterTimer = setIntervalFn(() => {
      if (this.disposed) return
      let changed = false

      const nextSelfSpeaking =
        this.micStatus === 'live' && this.localMeter !== null
          ? measureSpeaking(this.localMeter)
          : false
      if (nextSelfSpeaking !== this.selfSpeaking) {
        this.selfSpeaking = nextSelfSpeaking
        changed = true
      }

      for (const [peerId, streams] of this.remotePeers) {
        let active = false
        for (const entry of streams.values()) {
          if (measureSpeaking(entry)) {
            active = true
            break
          }
        }
        const was = this.speakingPeers.has(peerId)
        if (active && !was) {
          this.speakingPeers.add(peerId)
          changed = true
        } else if (!active && was) {
          this.speakingPeers.delete(peerId)
          changed = true
        }
      }

      if (changed) {
        this.onChange()
      }
    }, METER_INTERVAL_MS)
  }

  private stopMeterIfEmpty(): void {
    if (this.remotePeers.size > 0 || this.localMeter) return
    if (this.meterTimer !== null) {
      const clearIntervalFn =
        this.deps.clearIntervalFn ?? ((id: number) => window.clearInterval(id))
      clearIntervalFn(this.meterTimer)
      this.meterTimer = null
    }
    this.speakingPeers.clear()
    this.selfSpeaking = false
    if (this.audioCtx) {
      const ctx = this.audioCtx
      this.audioCtx = null
      void ctx.close().catch(() => {})
    }
  }
}
