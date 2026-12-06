/**
 * Per-room voice chat controller, authoritative speaking projection, and bounded
 * sessionStorage per-pilot voice preferences built on @dimchansky/meshpost/voice.
 *
 * - Single source of truth for mute/deafen speaking suppression (`VoiceView`).
 * - Race-safe microphone hot-swap (`switchSeq` / rollback on live switch failure) and
 *   initial `fallbackToDefaultOnNotFound` synchronization.
 * - Live mute/volume inside meshpost stays `peerId`-keyed (so two tabs sharing one `userId`
 *   remain independent) while `sessionStorage` persists preferences by verified `userId`
 *   across peer `F5` reloads.
 */

import type { Room } from '@dimchansky/meshpost/room'
import {
  createVoice,
  type MicStatus,
  type Voice,
  type VoiceSnapshot
} from '@dimchansky/meshpost/voice'

export const VOICE_PREFS_STORAGE_KEY = 'netwars.mp.voice-prefs.v1'
export const MAX_SAVED_VOICE_PREFS = 64

export interface PeerVoicePref {
  muted: boolean
  volume: number
}

export interface VoiceView extends VoiceSnapshot {
  readonly audibleSpeakingSet: ReadonlySet<string>
  readonly mutedPeerSet: ReadonlySet<string>
  readonly remotePeerSet: ReadonlySet<string>
}

export interface VoicePeerMeta {
  readonly userId: string | null
  readonly name: string
}

export interface RoomVoiceOptions {
  volume?: number
  deafened?: boolean
  deviceId?: string | null
  prefsStorage?: Storage | null
  peerLookup?: (peerId: string) => VoicePeerMeta | undefined
}

const EMPTY_SET: ReadonlySet<string> = new Set()
const EMPTY_SPEAKERS: readonly string[] = Object.freeze([])

function clampVoiceVolume(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

function resolveSessionStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    const s = globalThis.sessionStorage
    return typeof s?.getItem === 'function' ? s : null
  } catch {
    return null
  }
}

function readAllPrefs(storage: Storage | null): Map<string, PeerVoicePref> {
  const map = new Map<string, PeerVoicePref>()
  if (!storage) return map
  let raw: string | null = null
  try {
    raw = storage.getItem(VOICE_PREFS_STORAGE_KEY)
  } catch {
    return map
  }
  if (!raw) return map
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return map
    for (const [userId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!userId || typeof val !== 'object' || val === null || Array.isArray(val)) continue
      const rec = val as Record<string, unknown>
      if (typeof rec.muted !== 'boolean') continue
      if (typeof rec.volume !== 'number' || !Number.isFinite(rec.volume)) continue
      map.set(userId, { muted: rec.muted, volume: clampVoiceVolume(rec.volume) })
    }
  } catch {
    return map
  }
  return map
}

function writeAllPrefs(map: Map<string, PeerVoicePref>, storage: Storage | null): void {
  if (!storage) return
  try {
    if (map.size === 0) {
      storage.removeItem(VOICE_PREFS_STORAGE_KEY)
      return
    }
    const obj = Object.create(null) as Record<string, PeerVoicePref>
    for (const [k, v] of map) {
      obj[k] = v
    }
    storage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore storage quota or security errors.
  }
}

export function loadPeerVoicePref(userId: string, storage?: Storage | null): PeerVoicePref | null {
  if (!userId) return null
  return readAllPrefs(resolveSessionStorage(storage)).get(userId) ?? null
}

export function savePeerVoicePref(
  userId: string,
  pref: PeerVoicePref,
  storage?: Storage | null
): void {
  if (!userId) return
  const s = resolveSessionStorage(storage)
  if (!s) return
  const map = readAllPrefs(s)
  const normalized: PeerVoicePref = {
    muted: Boolean(pref.muted),
    volume: clampVoiceVolume(pref.volume)
  }

  map.delete(userId)
  if (normalized.muted || normalized.volume !== 1) {
    map.set(userId, normalized)
    while (map.size > MAX_SAVED_VOICE_PREFS) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  writeAllPrefs(map, s)
}

export function clearPeerVoicePrefs(storage?: Storage | null): void {
  const s = resolveSessionStorage(storage)
  if (!s) return
  try {
    s.removeItem(VOICE_PREFS_STORAGE_KEY)
  } catch {
    // Ignore storage security errors.
  }
}

/** Project a raw Meshpost VoiceSnapshot into a VoiceView with authoritative mute/deafen suppression. */
export function projectVoiceView(snapshot: VoiceSnapshot): VoiceView {
  const mutedPeerSet: ReadonlySet<string> =
    snapshot.mutedPeers.length > 0 ? new Set(snapshot.mutedPeers) : EMPTY_SET
  const remotePeerSet: ReadonlySet<string> =
    snapshot.remotePeers.length > 0 ? new Set(snapshot.remotePeers) : EMPTY_SET
  let audibleSpeakingSet: ReadonlySet<string> = EMPTY_SET
  if (!snapshot.deafened && snapshot.speakingPeers.length > 0) {
    const audible = new Set<string>()
    for (const peerId of snapshot.speakingPeers) {
      if (!mutedPeerSet.has(peerId)) audible.add(peerId)
    }
    if (audible.size > 0) audibleSpeakingSet = audible
  }
  return {
    ...snapshot,
    audibleSpeakingSet,
    mutedPeerSet,
    remotePeerSet
  }
}

/** Select non-slot audible speaking pilot names without allocating when none match. */
export function selectExtraSpeakers(
  view: VoiceView,
  slotPeerIds: ReadonlySet<string>,
  getPeerName: (peerId: string) => string | undefined
): readonly string[] {
  if (view.audibleSpeakingSet.size === 0) return EMPTY_SPEAKERS
  let out: string[] | null = null
  for (const peerId of view.audibleSpeakingSet) {
    if (slotPeerIds.has(peerId)) continue
    if (!out) out = []
    out.push(getPeerName(peerId) || peerId.slice(0, 6))
  }
  return out ?? EMPTY_SPEAKERS
}

export class RoomVoiceController {
  private voice: Voice | null = null
  private volume: number
  private deafened: boolean
  private deviceId: string | null
  private switchSeq = 0
  private switchInFlight = false
  private closed = false
  private cachedView: VoiceView | null = null
  private readonly prefsStorage: Storage | null | undefined
  private readonly peerLookup: ((peerId: string) => VoicePeerMeta | undefined) | undefined

  onUpdate: (() => void) | null = null
  onDeviceSync: ((deviceId: string | null) => void) | null = null

  constructor(opts?: RoomVoiceOptions) {
    this.volume = clampVoiceVolume(opts?.volume)
    this.deafened = Boolean(opts?.deafened)
    this.deviceId = opts?.deviceId?.trim() || null
    this.prefsStorage = opts?.prefsStorage
    this.peerLookup = opts?.peerLookup
  }

  /** @internal */
  attach(room: Room, signal: AbortSignal): void {
    this.cachedView = null
    this.voice = createVoice(room, {
      volume: this.volume,
      deafened: this.deafened,
      deviceId: this.deviceId,
      fallbackToDefaultOnNotFound: true,
      streamTag: 'voice',
      strictStreamTag: true
    })
    this.voice.onChange(
      (snapshot) => {
        if (this.closed) return
        this.cachedView = projectVoiceView(snapshot)
        this.onUpdate?.()
      },
      { signal }
    )
  }

  /** @internal */
  detach(): void {
    this.closed = true
    this.switchSeq += 1
    this.switchInFlight = false
    this.voice = null
    this.cachedView = null
  }

  /** @internal */
  hydratePeer(peerId: string, userId: string | null): void {
    if (!userId || !this.voice) return
    const savedPref = loadPeerVoicePref(userId, this.prefsStorage)
    if (!savedPref) return
    if (savedPref.muted) this.voice.setPeerMuted(peerId, true)
    if (savedPref.volume !== 1) this.voice.setPeerVolume(peerId, savedPref.volume)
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
      this.cachedView = null
      return 'off'
    }
    if (
      !this.switchInFlight &&
      normalized === this.deviceId &&
      this.voice.micStatus !== 'error' &&
      this.voice.micError === null &&
      this.voice.micStopReason === null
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
        status === 'off' &&
        this.voice.micError === null &&
        (prevStatus === 'live' || prevStatus === 'muted') &&
        this.voice.deviceId !== normalized
      ) {
        // Active track ended mid-swap (hardware disconnect) so switchDevice returned early;
        // re-sync the library's target device while off so the next toggleMic uses `normalized`.
        const settled = await this.voice.switchDevice(normalized)
        if (this.closed || !this.voice || seq !== this.switchSeq) {
          return settled
        }
        this.deviceId = normalized
        return settled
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

  setPeerMuted(peerId: string, muted: boolean): void {
    if (!this.voice || !peerId) return
    this.voice.setPeerMuted(peerId, muted)
    this.persistPeerPref(peerId)
  }

  isPeerMuted(peerId: string): boolean {
    return this.voice?.isPeerMuted(peerId) ?? false
  }

  setPeerVolume(peerId: string, volume: number): void {
    if (!this.voice || !peerId) return
    this.voice.setPeerVolume(peerId, clampVoiceVolume(volume))
    this.persistPeerPref(peerId)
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
    if (this.voice) {
      this.voice.setVolume(this.volume)
      this.voice.setDeafened(this.deafened)
    } else {
      this.cachedView = null
    }
  }

  getView(): VoiceView {
    if (!this.cachedView) {
      this.cachedView = projectVoiceView(this.buildRawSnapshot())
    }
    return this.cachedView
  }

  getExtraSpeakers(slotPeerIds: ReadonlySet<string>): readonly string[] {
    return selectExtraSpeakers(
      this.getView(),
      slotPeerIds,
      (peerId) => this.peerLookup?.(peerId)?.name
    )
  }

  private buildRawSnapshot(): VoiceSnapshot {
    if (this.voice) return this.voice.getSnapshot()
    return {
      micStatus: 'off',
      micError: null,
      micStopReason: null,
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

  private persistPeerPref(peerId: string): void {
    const userId = this.peerLookup?.(peerId)?.userId ?? null
    if (!userId) return
    savePeerVoicePref(
      userId,
      { muted: this.isPeerMuted(peerId), volume: this.getPeerVolume(peerId) },
      this.prefsStorage
    )
  }
}
