import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdentity } from '@dimchansky/meshpost/identity'
import type { VoiceSnapshot } from '@dimchansky/meshpost/voice'
import { applyRemotePeerSnapshot, createMultiplayerWorld } from '../../src/core/multiplayer'
import { CockpitHud } from '../../src/hud/hud'
import { NetWarsRoom } from '../../src/net/room'
import {
  clearPeerVoicePrefs,
  loadPeerVoicePref,
  MAX_SAVED_VOICE_PREFS,
  projectVoiceView,
  savePeerVoicePref,
  selectExtraSpeakers,
  VOICE_PREFS_STORAGE_KEY
} from '../../src/net/room-voice'
import { filterAudioInputDevices, formatPeerVoiceBadge } from '../../src/ui/screens'
import { createLoopbackNetwork } from '../helpers/rtc-loopback'

const realSetTimeout = globalThis.setTimeout

async function flushAsync(turns = 8): Promise<void> {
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

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    }
  }
}

function makeFakeStream(deviceId: string): MediaStream & { triggerEnded(): void } {
  const endedListeners = new Set<() => void>()
  const track = {
    id: `track-${deviceId}-${crypto.randomUUID().slice(0, 8)}`,
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    stop() {
      this.readyState = 'ended'
    },
    getSettings() {
      return { deviceId }
    },
    addEventListener(type: string, fn: () => void) {
      if (type === 'ended') endedListeners.add(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      if (type === 'ended') endedListeners.delete(fn)
    }
  }
  const tracks: MediaStreamTrack[] = [track as unknown as MediaStreamTrack]
  return {
    id: `stream-${crypto.randomUUID().slice(0, 8)}`,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => [],
    addTrack(t: MediaStreamTrack) {
      tracks.push(t)
    },
    removeTrack(t: MediaStreamTrack) {
      const idx = tracks.indexOf(t)
      if (idx !== -1) tracks.splice(idx, 1)
    },
    triggerEnded() {
      track.readyState = 'ended'
      for (const fn of [...endedListeners]) fn()
    }
  } as unknown as MediaStream & { triggerEnded(): void }
}

describe('Voice v2: voice-prefs, zero-renegotiation hot-swap, unplugged recovery, userId hydration, & 3-surface mute suppression', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  afterEach(() => {
    vi.useRealTimers()
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator)
    }
  })

  it('persists bounded LRU peer voice preferences safely and cleans up default values', () => {
    const store = makeMemoryStorage()

    expect(loadPeerVoicePref('user-a', null)).toBeNull()
    savePeerVoicePref('user-a', { muted: true, volume: 0.45 }, store)
    expect(loadPeerVoicePref('user-a', store)).toEqual({ muted: true, volume: 0.45 })

    // Saving default { muted: false, volume: 1 } removes entry cleanly
    savePeerVoicePref('user-a', { muted: false, volume: 1 }, store)
    expect(loadPeerVoicePref('user-a', store)).toBeNull()
    expect(store.getItem(VOICE_PREFS_STORAGE_KEY)).toBeNull()

    // Bounded to MAX_SAVED_VOICE_PREFS (64) with LRU eviction
    for (let i = 0; i < MAX_SAVED_VOICE_PREFS + 5; i++) {
      savePeerVoicePref(`user-${i}`, { muted: true, volume: 0.5 }, store)
    }
    expect(loadPeerVoicePref('user-0', store)).toBeNull()
    expect(loadPeerVoicePref('user-4', store)).toBeNull()
    expect(loadPeerVoicePref('user-5', store)).toEqual({ muted: true, volume: 0.5 })
    expect(loadPeerVoicePref(`user-${MAX_SAVED_VOICE_PREFS + 4}`, store)).toEqual({
      muted: true,
      volume: 0.5
    })

    clearPeerVoicePrefs(store)
    expect(store.getItem(VOICE_PREFS_STORAGE_KEY)).toBeNull()
  })

  it('hot-swaps microphone via replaceTrack with zero SDP renegotiation, uses 0.6.0 fallbackToDefaultOnNotFound, rolls back broken live switches, and clears micError in error state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-voice-v2-swap', mode: 'mqtt' as const }

    const requestedDevices: (string | undefined)[] = []
    let failDevices = new Set<string>(['unplugged-mic'])
    let denyDevices = new Set<string>()
    let failDefault = false
    let pendingGate: { resolve: () => void } | null = null

    let lastStream: (MediaStream & { triggerEnded(): void }) | null = null
    const mockGetUserMedia = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
      const audio = constraints?.audio
      let exactId: string | undefined
      if (typeof audio === 'object' && audio !== null && 'deviceId' in audio) {
        const d = (audio as MediaTrackConstraints).deviceId
        if (typeof d === 'object' && d !== null && 'exact' in d) {
          exactId = String((d as ConstrainDOMStringParameters).exact)
        } else if (typeof d === 'string') {
          exactId = d
        }
      }
      requestedDevices.push(exactId)
      if (pendingGate && exactId === 'slow-mic') {
        await new Promise<void>((resolve) => {
          pendingGate!.resolve = resolve
        })
      }
      if (exactId && denyDevices.has(exactId)) {
        const err = new Error('Permission denied')
        err.name = 'NotAllowedError'
        throw err
      }
      if (
        (exactId && failDevices.has(exactId)) ||
        (failDefault && (!exactId || exactId === 'system-default'))
      ) {
        const err = new Error('Requested device not found')
        err.name = 'OverconstrainedError'
        throw err
      }
      lastStream = makeFakeStream(exactId ?? 'system-default')
      return lastStream
    }

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: mockGetUserMedia } }
    })

    const roomA = new NetWarsRoom(
      invite,
      'Alpha',
      { volume: 1, deafened: false, deviceId: 'unplugged-mic' },
      { RTCPeerConnection: net.RTCPeerConnection, signaling: net.signaling }
    )
    const roomB = new NetWarsRoom(invite, 'Bravo', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling
    })
    const syncedDevices: (string | null)[] = []
    roomA.voice.onDeviceSync = (deviceId) => {
      syncedDevices.push(deviceId)
    }

    // Pre-attach getView() caches cleanly and invalidates on setConfig/switchMicDevice
    const preView1 = roomA.voice.getView()
    expect(roomA.voice.getView()).toBe(preView1)
    roomA.voice.setConfig(0.8, true)
    const preView2 = roomA.voice.getView()
    expect(preView2).not.toBe(preView1)
    expect(preView2.volume).toBeCloseTo(0.8, 5)
    expect(preView2.deafened).toBe(true)
    roomA.voice.setConfig(1, false)

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
    )

    // 1. Initial toggleMic() with saved unplugged device uses Meshpost 0.6.0 fallbackToDefaultOnNotFound
    //    within the same epoch (zero 'error' flash) and syncs saved device back to null.
    const status1 = await roomA.voice.toggleMic()
    expect(status1).toBe('live')
    const liveView = roomA.voice.getView()
    expect(roomA.voice.getView()).toBe(liveView)
    expect(liveView.micError).toBeNull()
    expect(syncedDevices).toEqual([null])
    expect(requestedDevices).toEqual(['unplugged-mic', undefined])

    // Wait for initial addStream renegotiation to settle, then snapshot offerCount
    await flushAsync(10)
    const offersBeforeSwap = net.getOfferCount()
    const replacesBeforeSwap = net.getReplaceTrackCount()

    // 2. Live switchMicDevice('usb-mic-2') uses replaceTrack with ZERO new SDP offers!
    const status2 = await roomA.voice.switchMicDevice('usb-mic-2')
    expect(status2).toBe('live')
    await flushAsync(8)
    expect(net.getOfferCount()).toBe(offersBeforeSwap)
    expect(net.getReplaceTrackCount()).toBeGreaterThan(replacesBeforeSwap)

    // 3. Explicit live switchMicDevice('unplugged-mic') keeps 'usb-mic-2' live (zero renegotiation),
    //    surfaces micError 'not-found', and rolls back selection via onDeviceSync('usb-mic-2').
    const status3 = await roomA.voice.switchMicDevice('unplugged-mic')
    expect(status3).toBe('live')
    expect(roomA.voice.getView().micError?.code).toBe('not-found')
    expect(roomA.voice.getView().deviceId).toBe('usb-mic-2')
    expect(syncedDevices).toEqual([null, 'usb-mic-2'])
    expect(net.getOfferCount()).toBe(offersBeforeSwap)

    // 4. In-flight switch cancellation: switch to slow-mic then quickly back to usb-mic-2 must NOT early-return!
    pendingGate = { resolve: () => {} }
    const slowSwitch = roomA.voice.switchMicDevice('slow-mic')
    const cancelBack = roomA.voice.switchMicDevice('usb-mic-2')
    pendingGate.resolve()
    await Promise.all([slowSwitch, cancelBack])
    expect(roomA.voice.getView().deviceId).toBe('usb-mic-2')
    pendingGate = null

    // 5. Meshpost 0.6.0 switchDevice() in 'error' state clears micError and transitions to 'off'
    //    without calling getUserMedia or firing onDeviceSync.
    roomA.voice.stopMic()
    await roomA.voice.switchMicDevice(null)
    failDefault = true
    const errStatus = await roomA.voice.toggleMic()
    expect(errStatus).toBe('error')
    expect(roomA.voice.getView().micError?.code).toBe('not-found')
    failDefault = false

    const reqsBefore = requestedDevices.length
    const syncsBefore = syncedDevices.length
    const afterSelect = await roomA.voice.switchMicDevice('valid-mic-3')
    expect(afterSelect).toBe('off')
    expect(roomA.voice.getView().micError).toBeNull()
    expect(roomA.voice.getView().deviceId).toBe('valid-mic-3')
    expect(syncedDevices.length).toBe(syncsBefore)
    expect(requestedDevices.length).toBe(reqsBefore)

    // Subsequent toggleMic() acquires the newly selected valid device cleanly
    expect(await roomA.voice.toggleMic()).toBe('live')
    expect(requestedDevices[requestedDevices.length - 1]).toBe('valid-mic-3')

    // 6. 'requesting'-state switchMicDevice('dead-b') triggers acquireMic() with fallbackToDefaultOnNotFound
    roomA.voice.stopMic()
    failDevices = new Set(['dead-b'])
    pendingGate = { resolve: () => {} }
    await roomA.voice.switchMicDevice('slow-mic')
    const inflightToggle = roomA.voice.toggleMic()
    expect(roomA.voice.getView().micStatus).toBe('requesting')
    const recoveredFromRequesting = await roomA.voice.switchMicDevice('dead-b')
    pendingGate.resolve()
    await inflightToggle
    expect(recoveredFromRequesting).toBe('live')
    expect(syncedDevices[syncedDevices.length - 1]).toBeNull()

    // 7. 'requesting'-state switchMicDevice('denied-mic') failing with NotAllowedError keeps
    //    voice.deviceId === 'denied-mic' and does NOT roll back to 'slow-mic' via onDeviceSync.
    roomA.voice.stopMic()
    denyDevices = new Set(['denied-mic'])
    pendingGate = { resolve: () => {} }
    await roomA.voice.switchMicDevice('slow-mic')
    const syncsBeforeDeny = syncedDevices.length
    const inflightBeforeDeny = roomA.voice.toggleMic()
    expect(roomA.voice.getView().micStatus).toBe('requesting')
    const deniedStatus = await roomA.voice.switchMicDevice('denied-mic')
    pendingGate.resolve()
    await inflightBeforeDeny
    expect(deniedStatus).toBe('error')
    expect(roomA.voice.getView().micError?.code).toBe('permission-denied')
    expect(roomA.voice.getView().deviceId).toBe('denied-mic')
    expect(syncedDevices.length).toBe(syncsBeforeDeny)

    // Subsequent toggleMic() after permission is granted requests the synchronized 'denied-mic'
    denyDevices.clear()
    expect(await roomA.voice.toggleMic()).toBe('live')
    expect(requestedDevices[requestedDevices.length - 1]).toBe('denied-mic')
    expect(roomA.voice.getView().micStopReason).toBeNull()

    // 8. Meshpost 0.7.0 MicStopReason: unexpected hardware track 'ended' sets 'ended',
    //    re-selecting the same device clears micStopReason (no stale early return),
    //    and mid-swap track 'ended' re-syncs voice.deviceId to the requested target device.
    lastStream!.triggerEnded()
    expect(roomA.voice.getView().micStatus).toBe('off')
    expect(roomA.voice.getView().micStopReason).toBe('ended')

    expect(await roomA.voice.switchMicDevice('denied-mic')).toBe('off')
    expect(roomA.voice.getView().micStopReason).toBeNull()

    expect(await roomA.voice.toggleMic()).toBe('live')
    expect(roomA.voice.getView().micStopReason).toBeNull()

    // Hardware track ends while live switchMicDevice('slow-mic') is awaiting getUserMedia
    pendingGate = { resolve: () => {} }
    const liveStreamDuringSwap = lastStream!
    const midSwapPromise = roomA.voice.switchMicDevice('slow-mic')
    liveStreamDuringSwap.triggerEnded()
    pendingGate.resolve()
    expect(await midSwapPromise).toBe('off')
    expect(roomA.voice.getView().deviceId).toBe('slow-mic')
    pendingGate = null

    // Next toggleMic() acquires 'slow-mic' (proving RoomVoiceController & Meshpost stayed in sync)
    expect(await roomA.voice.toggleMic()).toBe('live')
    expect(requestedDevices[requestedDevices.length - 1]).toBe('slow-mic')

    roomA.voice.stopMic()
    expect(roomA.voice.getView().micStatus).toBe('off')
    expect(roomA.voice.getView().micStopReason).toBe('stopped')

    roomA.leave()
    expect(roomA.voice.getView().micStatus).toBe('off')
    roomB.leave()
    await flushAsync(8)
  })

  it('keeps live mute/volume peerId-isolated across shared userId tabs while hydrating F5 reconnects via sessionStorage', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-voice-v2-prefs', mode: 'mqtt' as const }
    const sharedPrefsStore = makeMemoryStorage()

    const [idA, idB] = await Promise.all([createIdentity(), createIdentity()])

    const roomA = new NetWarsRoom(invite, 'Alpha', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idA,
      voicePrefsStorage: sharedPrefsStore
    })
    const roomB1 = new NetWarsRoom(invite, 'BravoTab1', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idB
    })
    // Same userId idB (simulating 2nd tab in Bravo's browser!)
    const roomB2 = new NetWarsRoom(invite, 'BravoTab2', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idB
    })

    await Promise.all([roomA.connect(), roomB1.connect(), roomB2.connect()])
    await waitUntil(() => roomA.getUiSnapshot().peers.length === 2)

    // Mute & set volume on Tab 1 ONLY -> Tab 2 remains unmuted at volume 1 (peerId-isolated!)
    roomA.voice.setPeerMuted(roomB1.selfPeerId, true)
    roomA.voice.setPeerVolume(roomB1.selfPeerId, 0.35)
    expect(roomA.voice.isPeerMuted(roomB1.selfPeerId)).toBe(true)
    expect(roomA.voice.getPeerVolume(roomB1.selfPeerId)).toBeCloseTo(0.35, 5)
    expect(roomA.voice.isPeerMuted(roomB2.selfPeerId)).toBe(false)
    expect(roomA.voice.getPeerVolume(roomB2.selfPeerId)).toBe(1)
    expect(roomA.getUiSnapshot().voice.peerVolumes[roomB1.selfPeerId]).toBeCloseTo(0.35, 5)
    expect(roomA.getUiSnapshot().voice.peerVolumes[roomB2.selfPeerId]).toBeUndefined()

    // Bravo reloads (F5 -> new peerId, same verified idB): roomA hydrates mute & volume automatically!
    roomB1.leave()
    await waitUntil(() => roomA.getUiSnapshot().peers.length === 1)

    const roomBReloaded = new NetWarsRoom(invite, 'BravoReloaded', undefined, {
      RTCPeerConnection: net.RTCPeerConnection,
      signaling: net.signaling,
      identity: idB
    })
    await roomBReloaded.connect()
    await waitUntil(() =>
      roomA.getUiSnapshot().peers.some((p) => p.peerId === roomBReloaded.selfPeerId)
    )
    expect(roomA.voice.isPeerMuted(roomBReloaded.selfPeerId)).toBe(true)
    expect(roomA.voice.getPeerVolume(roomBReloaded.selfPeerId)).toBeCloseTo(0.35, 5)

    roomA.leave()
    roomB2.leave()
    roomBReloaded.leave()
    await flushAsync(8)
  })

  it('suppresses speaking indicators across all 3 surfaces via authoritative projectVoiceView when muted or deafened', () => {
    const rawVoice: VoiceSnapshot = {
      micStatus: 'live',
      micError: null,
      micStopReason: null,
      deviceId: null,
      autoplayBlocked: false,
      deafened: false,
      volume: 1,
      selfSpeaking: false,
      remotePeers: ['p-muted', 'p-live', 'p-spec-muted', 'p-spec-live'],
      speakingPeers: ['p-muted', 'p-live', 'p-spec-muted', 'p-spec-live'],
      mutedPeers: ['p-muted', 'p-spec-muted'],
      peerVolumes: {}
    }
    const baseVoice = projectVoiceView(rawVoice)
    const deafVoice = projectVoiceView({ ...rawVoice, deafened: true })
    expect([...baseVoice.audibleSpeakingSet]).toEqual(['p-live', 'p-spec-live'])
    expect(deafVoice.audibleSpeakingSet.size).toBe(0)

    // Surface 1: GameUi formatPeerVoiceBadge
    expect(formatPeerVoiceBadge('p-muted', baseVoice)).toBe(' 🔇 MUTED')
    expect(formatPeerVoiceBadge('p-live', baseVoice)).toBe(' ● SPEAKING')
    expect(formatPeerVoiceBadge('p-muted', deafVoice)).toBe(' 🔇 MUTED')
    expect(formatPeerVoiceBadge('p-live', deafVoice)).toBe(' 🎤')

    // Surface 2: selectExtraSpeakers (zero-alloc when empty or only slotted speakers)
    const slotPeerIds = new Set(['p-muted', 'p-live'])
    const peerNames = new Map<string, string>([
      ['p-muted', 'MutedPilot'],
      ['p-live', 'LivePilot'],
      ['p-spec-muted', 'MutedSpec'],
      ['p-spec-live', 'LiveSpec']
    ])
    expect(selectExtraSpeakers(baseVoice, slotPeerIds, (id) => peerNames.get(id))).toEqual([
      'LiveSpec'
    ])
    expect(selectExtraSpeakers(deafVoice, slotPeerIds, (id) => peerNames.get(id))).toEqual([])
    const allSlots = new Set(['p-muted', 'p-live', 'p-spec-live'])
    expect(selectExtraSpeakers(baseVoice, allSlots, (id) => peerNames.get(id))).toEqual([])

    // Surface 3: CockpitHud drawMpStatus canvas text verification (via direct HudTarget seam)
    const drawnTexts: string[] = []
    const mockCtx = {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      translate() {},
      setLineDash() {},
      beginPath() {},
      rect() {},
      clip() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      stroke() {},
      fill() {},
      fillRect() {},
      strokeRect() {},
      fillText(text: string) {
        drawnTexts.push(text)
      },
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textAlign: 'left',
      textBaseline: 'top'
    } as unknown as CanvasRenderingContext2D
    const mockCanvas = {
      width: 800,
      height: 600,
      style: { left: '', top: '', width: '', height: '' },
      remove() {}
    }

    const hud = new CockpitHud({ canvas: mockCanvas, ctx: mockCtx })
    const world = createMultiplayerWorld('self-id', 0, false, 'Self')
    applyRemotePeerSnapshot(world, 'p-muted', 'MutedPilot', {
      slot: 1,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 100,
      pos: [0, 0, 0],
      vel: [0, 0, 0],
      ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0],
      shots: []
    })
    applyRemotePeerSnapshot(world, 'p-live', 'LivePilot', {
      slot: 2,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 200,
      pos: [0, 0, 0],
      vel: [0, 0, 0],
      ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0],
      shots: []
    })

    hud.renderMultiplayer(world, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'test-room',
      voice: baseVoice,
      extraSpeakers: ['LiveSpec'],
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(
      drawnTexts.some(
        (t) => t.includes('P2 MutedPilot') && t.includes('[MUTED]') && !t.startsWith('● ')
      )
    ).toBe(true)
    expect(drawnTexts.some((t) => t.startsWith('● P3 LivePilot'))).toBe(true)
    expect(drawnTexts).toContain('● LiveSpec')

    // Deafened: suppresses ALL remote speaking dots and extraSpeakers even if passed in
    drawnTexts.length = 0
    hud.renderMultiplayer(world, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'test-room',
      voice: deafVoice,
      extraSpeakers: ['LiveSpec'],
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(drawnTexts.some((t) => t.startsWith('● P3 LivePilot'))).toBe(false)
    expect(drawnTexts).not.toContain('● LiveSpec')
  })

  it('filters synthetic default/communications aliases and labels untitled audio inputs cleanly', () => {
    const filtered = filterAudioInputDevices([
      { deviceId: 'default', label: 'Default - Built-in Mic', groupId: 'g1' },
      { deviceId: 'communications', label: 'Communications - Headset', groupId: 'g2' },
      { deviceId: 'hw-1', label: 'USB Studio Mic', groupId: 'g3' },
      { deviceId: 'hw-2', label: '', groupId: 'g4' }
    ])
    expect(filtered).toEqual([
      { deviceId: 'hw-1', label: 'USB Studio Mic' },
      { deviceId: 'hw-2', label: 'Microphone 2' }
    ])
  })
})
