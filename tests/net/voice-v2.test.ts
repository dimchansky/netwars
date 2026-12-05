import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdentity } from '@dimchansky/meshpost/identity'
import type { VoiceSnapshot } from '@dimchansky/meshpost/voice'
import { selectExtraSpeakers } from '../../src/app/loop'
import { applyRemotePeerSnapshot, createMultiplayerWorld } from '../../src/core/multiplayer'
import { CockpitHud } from '../../src/hud/hud'
import { NetWarsRoom } from '../../src/net/room'
import {
  clearPeerVoicePrefs,
  loadPeerVoicePref,
  MAX_SAVED_VOICE_PREFS,
  savePeerVoicePref,
  VOICE_PREFS_STORAGE_KEY
} from '../../src/net/voice-prefs'
import { formatPeerVoiceBadge } from '../../src/ui/screens'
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

function makeFakeStream(deviceId: string): MediaStream {
  const tracks: MediaStreamTrack[] = [
    {
      id: `track-${deviceId}-${crypto.randomUUID().slice(0, 8)}`,
      kind: 'audio',
      enabled: true,
      readyState: 'live',
      stop() {
        ;(this as { readyState: string }).readyState = 'ended'
      },
      getSettings() {
        return { deviceId }
      },
      addEventListener() {},
      removeEventListener() {}
    } as unknown as MediaStreamTrack
  ]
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
    }
  } as unknown as MediaStream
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

  it('hot-swaps microphone via replaceTrack with zero SDP renegotiation and auto-recovers unplugged devices across toggleMic, live switch, and requesting switch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const net = createLoopbackNetwork()
    const invite = { room: 'di-voice-v2-swap', mode: 'mqtt' as const }

    const requestedDevices: (string | undefined)[] = []
    let failDevices = new Set<string>(['unplugged-mic'])
    let failDefault = false
    let pendingGate: { resolve: () => void } | null = null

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
      if (
        (exactId && failDevices.has(exactId)) ||
        (failDefault && (!exactId || exactId === 'system-default'))
      ) {
        const err = new Error('Requested device not found')
        err.name = 'OverconstrainedError'
        throw err
      }
      return makeFakeStream(exactId ?? 'system-default')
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
    let resetCount = 0
    roomA.onVoiceDeviceReset = () => {
      resetCount += 1
    }

    await Promise.all([roomA.connect(), roomB.connect()])
    await waitUntil(
      () => roomA.getUiSnapshot().peers.length === 1 && roomB.getUiSnapshot().peers.length === 1
    )

    // 1. toggleMic() with saved unplugged device auto-recovers to System Default & invokes onVoiceDeviceReset
    const status1 = await roomA.toggleMic()
    expect(status1).toBe('live')
    expect(resetCount).toBe(1)
    expect(requestedDevices).toEqual(['unplugged-mic', undefined])

    // Wait for initial addStream renegotiation to settle, then snapshot offerCount
    await flushAsync(10)
    const offersBeforeSwap = net.getOfferCount()
    const replacesBeforeSwap = net.getReplaceTrackCount()

    // 2. Live switchMicDevice('usb-mic-2') uses replaceTrack with ZERO new SDP offers!
    const status2 = await roomA.switchMicDevice('usb-mic-2')
    expect(status2).toBe('live')
    await flushAsync(8)
    expect(net.getOfferCount()).toBe(offersBeforeSwap)
    expect(net.getReplaceTrackCount()).toBeGreaterThan(replacesBeforeSwap)

    // 3. Live switchMicDevice('unplugged-mic') auto-recovers back to System Default & fires onVoiceDeviceReset
    const status3 = await roomA.switchMicDevice('unplugged-mic')
    expect(status3).toBe('live')
    expect(resetCount).toBe(2)
    expect(net.getOfferCount()).toBe(offersBeforeSwap)

    // 4. Stale 'error' guard: genuinely enter micStatus === 'error' with micError.code === 'not-found',
    //    then select a valid device while in 'error' -> MUST NOT wipe the valid selection or fire reset!
    roomA.stopMic()
    failDefault = true
    const errStatus = await roomA.toggleMic()
    expect(errStatus).toBe('error')
    expect(roomA.getVoiceSnapshot().micError?.code).toBe('not-found')
    failDefault = false

    const reqsBefore = requestedDevices.length
    const afterSelect = await roomA.switchMicDevice('valid-mic-3')
    expect(afterSelect).toBe('error')
    expect(roomA.getVoiceSnapshot().deviceId).toBe('valid-mic-3')
    expect(resetCount).toBe(2)
    expect(requestedDevices.length).toBe(reqsBefore)

    // Subsequent toggleMic() acquires the newly selected valid device cleanly
    expect(await roomA.toggleMic()).toBe('live')
    expect(requestedDevices[requestedDevices.length - 1]).toBe('valid-mic-3')

    // 5. 'requesting'-state switchMicDevice('dead-b') recovers by starting System Default ('live')
    roomA.stopMic()
    failDevices = new Set(['dead-b'])
    pendingGate = { resolve: () => {} }
    await roomA.switchMicDevice('slow-mic')
    const inflightToggle = roomA.toggleMic()
    expect(roomA.getVoiceSnapshot().micStatus).toBe('requesting')
    const recoveredFromRequesting = await roomA.switchMicDevice('dead-b')
    pendingGate.resolve()
    await inflightToggle
    expect(recoveredFromRequesting).toBe('live')
    expect(resetCount).toBe(3)

    roomA.leave()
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
    roomA.setPeerMuted(roomB1.selfPeerId, true)
    roomA.setPeerVolume(roomB1.selfPeerId, 0.35)
    expect(roomA.isPeerMuted(roomB1.selfPeerId)).toBe(true)
    expect(roomA.getPeerVolume(roomB1.selfPeerId)).toBeCloseTo(0.35, 5)
    expect(roomA.isPeerMuted(roomB2.selfPeerId)).toBe(false)
    expect(roomA.getPeerVolume(roomB2.selfPeerId)).toBe(1)
    expect(roomA.getUiSnapshot().peerVolumes[roomB1.selfPeerId]).toBeCloseTo(0.35, 5)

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
    expect(roomA.isPeerMuted(roomBReloaded.selfPeerId)).toBe(true)
    expect(roomA.getPeerVolume(roomBReloaded.selfPeerId)).toBeCloseTo(0.35, 5)

    roomA.leave()
    roomB2.leave()
    roomBReloaded.leave()
    await flushAsync(8)
  })

  it('suppresses speaking indicators across all 3 surfaces (CockpitHud, GameLoop extraSpeakers, GameUi formatPeerVoiceBadge) when muted or deafened', () => {
    const baseVoice: VoiceSnapshot = {
      micStatus: 'live',
      micError: null,
      deviceId: null,
      autoplayBlocked: false,
      deafened: false,
      volume: 1,
      selfSpeaking: false,
      remotePeers: ['p-muted', 'p-live', 'p-spec-muted', 'p-spec-live'],
      speakingPeers: ['p-muted', 'p-live', 'p-spec-muted', 'p-spec-live'],
      mutedPeers: ['p-muted', 'p-spec-muted']
    }

    // Surface 1: GameUi formatPeerVoiceBadge
    expect(formatPeerVoiceBadge('p-muted', baseVoice)).toBe(' 🔇 MUTED')
    expect(formatPeerVoiceBadge('p-live', baseVoice)).toBe(' ● SPEAKING')
    const deafVoice: VoiceSnapshot = { ...baseVoice, deafened: true }
    expect(formatPeerVoiceBadge('p-muted', deafVoice)).toBe(' 🔇 MUTED')
    expect(formatPeerVoiceBadge('p-live', deafVoice)).toBe(' 🎤')

    // Surface 2: GameLoop selectExtraSpeakers
    const slotPeerIds = new Set(['p-muted', 'p-live'])
    const peers = [
      { peerId: 'p-muted', name: 'MutedPilot' },
      { peerId: 'p-live', name: 'LivePilot' },
      { peerId: 'p-spec-muted', name: 'MutedSpec' },
      { peerId: 'p-spec-live', name: 'LiveSpec' }
    ]
    expect(selectExtraSpeakers(baseVoice, slotPeerIds, peers)).toEqual(['LiveSpec'])
    expect(selectExtraSpeakers(deafVoice, slotPeerIds, peers)).toEqual([])

    // Surface 3: CockpitHud drawMpStatus canvas text verification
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
    }
    const mockCanvas = {
      className: '',
      width: 800,
      height: 600,
      style: {},
      getContext: () => mockCtx,
      remove() {}
    }
    const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    const origWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { createElement: () => mockCanvas }
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { devicePixelRatio: 1 }
    })
    try {
      const container = { appendChild() {} } as unknown as HTMLElement
      const hud = new CockpitHud(container)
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
    } finally {
      if (origDoc) Object.defineProperty(globalThis, 'document', origDoc)
      else delete (globalThis as { document?: unknown }).document
      if (origWin) Object.defineProperty(globalThis, 'window', origWin)
      else delete (globalThis as { window?: unknown }).window
    }
  })
})
