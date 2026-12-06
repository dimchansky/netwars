/**
 * Per-room voice chat controller wrapping @dimchansky/meshpost/voice.
 *
 * Manages local microphone device switching (`switchSeq` / rollback on live switch failure),
 * initial `fallbackToDefaultOnNotFound` synchronization, and per-pilot `sessionStorage` voice
 * preference persistence keyed by verified `userId`.
 */

import type { Room } from '@dimchansky/meshpost/room'
import {
  createVoice,
  type MicStatus,
  type Voice,
  type VoiceSnapshot
} from '@dimchansky/meshpost/voice'
import { loadPeerVoicePref, savePeerVoicePref } from './voice-prefs'

export interface RoomVoiceOptions {
  volume?: number
  deafened?: boolean
  deviceId?: string | null
  prefsStorage?: Storage | null
}

function clampVoiceVolume(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

export class RoomVoiceController {
  private voice: Voice | null = null
  private volume: number
  private deafened: boolean
  private deviceId: string | null
  private switchSeq = 0
  private switchInFlight = false
  private closed = false
  private readonly prefsStorage: Storage | null | undefined

  onUpdate: (() => void) | null = null
  onDeviceSync: ((deviceId: string | null) => void) | null = null

  constructor(opts?: RoomVoiceOptions) {
    this.volume = clampVoiceVolume(opts?.volume)
    this.deafened = Boolean(opts?.deafened)
    this.deviceId = opts?.deviceId?.trim() || null
    this.prefsStorage = opts?.prefsStorage
  }

  attach(room: Room, signal: AbortSignal): void {
    this.voice = createVoice(room, {
      volume: this.volume,
      deafened: this.deafened,
      deviceId: this.deviceId,
      fallbackToDefaultOnNotFound: true,
      streamTag: 'voice',
      strictStreamTag: true
    })
    this.voice.onChange(() => {
      if (!this.closed) this.onUpdate?.()
    }, { signal })
  }

  detach(): void {
    this.closed = true
    this.switchSeq += 1
    this.switchInFlight = false
    this.voice = null
  }

  async toggleMic(): Promise<MicStatus> {
    if (!this.voice) return 'off'
    const wasInactive = this.voice.micStatus === 'off' || this.voice.micStatus === 'error'
    const prevDevice = this.deviceId
    const seq = this.switchSeq
    const status = await this.voice.toggleMic()
    if (
      !this.closed &&
      this.voice &&
      seq === this.switchSeq &&
      wasInactive &&
      status === 'live' &&
      prevDevice !== null &&
      this.voice.deviceId !== prevDevice
    ) {
      this.deviceId = null
      this.onDeviceSync?.(null)
    }
    return status
  }

  async switchMicDevice(deviceId: string | null): Promise<MicStatus> {
    const normalized = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : null
    if (!this.voice) {
      this.deviceId = normalized
      return 'off'
    }
    if (
      !this.switchInFlight &&
      normalized === this.deviceId &&
      this.voice.micStatus !== 'error' &&
      this.voice.micError === null
    ) {
      return this.voice.micStatus
    }
    const prevDevice = this.deviceId
    const prevStatus = this.voice.micStatus
    const seq = ++this.switchSeq
    this.switchInFlight = true
    try {
      const status = await this.voice.switchDevice(normalized)
      if (this.closed || !this.voice || seq !== this.switchSeq) {
        return status
      }
      if (this.voice.micError !== null && (prevStatus === 'live' || prevStatus === 'muted')) {
        this.deviceId = prevDevice
        this.onDeviceSync?.(prevDevice)
      } else if (
        prevStatus === 'requesting' &&
        status === 'live' &&
        normalized !== null &&
        this.voice.deviceId !== normalized
      ) {
        this.deviceId = null
        this.onDeviceSync?.(null)
      } else {
        this.deviceId = normalized
      }
      return status
    } finally {
      if (seq === this.switchSeq) {
        this.switchInFlight = false
      }
    }
  }

  stopMic(): void {
    this.switchSeq += 1
    this.switchInFlight = false
    this.voice?.stopMic()
  }

  hydratePeer(peerId: string, userId: string | null): void {
    if (!userId || !this.voice) return
    const savedPref = loadPeerVoicePref(userId, this.prefsStorage)
    if (!savedPref) return
    if (savedPref.muted) this.voice.setPeerMuted(peerId, true)
    if (savedPref.volume !== 1) this.voice.setPeerVolume(peerId, savedPref.volume)
  }

  setPeerMuted(peerId: string, userId: string | null, muted: boolean): void {
    if (!this.voice || !peerId) return
    this.voice.setPeerMuted(peerId, muted)
    this.persistPeerPref(peerId, userId)
  }

  isPeerMuted(peerId: string): boolean {
    return this.voice?.isPeerMuted(peerId) ?? false
  }

  setPeerVolume(peerId: string, userId: string | null, volume: number): void {
    if (!this.voice || !peerId) return
    this.voice.setPeerVolume(peerId, clampVoiceVolume(volume))
    this.persistPeerPref(peerId, userId)
  }

  getPeerVolume(peerId: string): number {
    return this.voice?.getPeerVolume(peerId) ?? 1
  }

  unlockPlayback(): void {
    this.voice?.unlockAudio()
  }

  setConfig(volume: number, deafened: boolean): void {
    this.volume = clampVoiceVolume(volume)
    this.deafened = Boolean(deafened)
    this.voice?.setVolume(this.volume)
    this.voice?.setDeafened(this.deafened)
  }

  getSnapshot(): VoiceSnapshot {
    if (this.voice) return this.voice.getSnapshot()
    return {
      micStatus: 'off',
      micError: null,
      deviceId: this.deviceId,
      autoplayBlocked: false,
      deafened: this.deafened,
      volume: this.volume,
      selfSpeaking: false,
      remotePeers: [],
      speakingPeers: [],
      mutedPeers: [],
      peerVolumes: {}
    }
  }

  private persistPeerPref(peerId: string, userId: string | null): void {
    if (!userId) return
    savePeerVoicePref(
      userId,
      { muted: this.isPeerMuted(peerId), volume: this.getPeerVolume(peerId) },
      this.prefsStorage
    )
  }
}
