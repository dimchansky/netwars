import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdentity } from '@dimchansky/meshpost/identity'
import { SinglePlayerCampaign } from '../../src/app/campaign'
import type { MultiplayerLoopSession } from '../../src/app/loop'
import {
  AppSession,
  type AppSessionEnv,
  type SessionRoomPort,
  type SessionRoomVoicePort,
  type SessionUiPort
} from '../../src/app/session'
import { defaultSettings, type UserSettings } from '../../src/app/settings'
import type { InviteParams } from '../../src/net/invite'
import type { MicStatus } from '@dimchansky/meshpost/voice'
import { NetWarsRoom, type RoomUiSnapshot } from '../../src/net/room'
import { projectVoiceView } from '../../src/net/room-voice'
import { createLoopbackNetwork } from '../helpers/rtc-loopback'

const realSetTimeout = globalThis.setTimeout

async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0))
  }
}

async function waitUntil(pred: () => boolean, maxTurns = 50): Promise<void> {
  for (let i = 0; i < maxTurns; i++) {
    if (pred()) return
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0))
  }
  throw new Error('Timed out waiting for condition')
}

interface StubRoomRecord {
  room: SessionRoomPort
  invite: InviteParams
  connectCalls: Array<{ turnUrl?: string; turnKey?: string; rawWsUrl?: string }>
  leaveCount: number
  awayCalls: boolean[]
  stopMicCount: number
  saveReloadCount: number
  releaseToLobbyCount: number
  resolveConnect: () => void
  rejectConnect: (err: Error) => void
  setRole: (role: 'lobby' | 'player' | 'spectator', slot?: number) => void
  setMicStatus: (status: MicStatus) => void
}

function makeRoomSnapshot(
  invite: InviteParams,
  selfRole: 'lobby' | 'player' | 'spectator',
  selfSlot: number,
  micStatus: MicStatus = 'off'
): RoomUiSnapshot {
  return {
    roomName: invite.room,
    selfPeerId: 'peer-self',
    selfUserId: null,
    signalingMode: invite.mode,
    signalingState: 'online',
    signalingTransports: [],
    encrypted: Boolean(invite.password),
    privateTopic: Boolean(invite.privateTopic),
    turnStatus: 'off',
    turnMessage: null,
    stepRateHz: 18,
    stepRateLocked: true,
    discoveryReady: true,
    selfRole,
    selfSlot,
    slots: [null, null, null, null],
    slotScores: [0, 0, 0, 0],
    peers: [],
    notice: null,
    voice: projectVoiceView({
      micStatus,
      micError: null,
      micStopReason: null,
      autoplayBlocked: false,
      deafened: false,
      volume: 1,
      deviceId: null,
      selfSpeaking: false,
      remotePeers: [],
      speakingPeers: [],
      mutedPeers: [],
      peerVolumes: {}
    })
  }
}

function createStubRoom(
  invite: InviteParams,
  opts?: { deferredConnect?: boolean }
): StubRoomRecord {
  let resolveConnect!: () => void
  let rejectConnect!: (err: Error) => void
  let role: 'lobby' | 'player' | 'spectator' = 'lobby'
  let slot = -1
  let micStatus: MicStatus = 'off'

  const record: StubRoomRecord = {
    room: null as unknown as SessionRoomPort,
    invite,
    connectCalls: [],
    leaveCount: 0,
    awayCalls: [],
    stopMicCount: 0,
    saveReloadCount: 0,
    releaseToLobbyCount: 0,
    resolveConnect: () => resolveConnect(),
    rejectConnect: (err: Error) => rejectConnect(err),
    setRole: (nextRole, nextSlot = -1) => {
      role = nextRole
      slot = nextSlot
    },
    setMicStatus: (nextStatus) => {
      micStatus = nextStatus
    }
  }

  const voice: SessionRoomVoicePort = {
    getView: () =>
      projectVoiceView({
        micStatus,
        micError: null,
        micStopReason: null,
        autoplayBlocked: false,
        deafened: false,
        volume: 1,
        deviceId: null,
        selfSpeaking: false,
        remotePeers: [],
        speakingPeers: [],
        mutedPeers: [],
        peerVolumes: {}
      }),
    getExtraSpeakers: () => [],
    setConfig: vi.fn(),
    switchMicDevice: vi.fn(() => Promise.resolve('off' as const)),
    toggleMic: vi.fn(() => Promise.resolve('live' as const)),
    stopMic: () => {
      record.stopMicCount += 1
    },
    unlockPlayback: vi.fn(),
    setPeerMuted: vi.fn(),
    setPeerVolume: vi.fn(),
    onUpdate: null,
    onDeviceSync: null
  }

  const room: SessionRoomPort = {
    invite,
    get role() {
      return role
    },
    get slot() {
      return slot
    },
    selfPeerId: 'peer-self',
    voice,
    onUpdate: null,
    onSlotEvicted: null,
    onSlotReclaimed: null,
    connect: (turnUrl?: string, turnKey?: string, rawWsUrl?: string) => {
      record.connectCalls.push({ turnUrl, turnKey, rawWsUrl })
      if (!opts?.deferredConnect) return Promise.resolve()
      return new Promise<void>((res, rej) => {
        resolveConnect = res
        rejectConnect = rej
      })
    },
    leave: () => {
      record.leaveCount += 1
    },
    getUiSnapshot: () => makeRoomSnapshot(invite, role, slot, micStatus),
    setPlayerName: vi.fn(),
    claimSlot: (s: number) => {
      role = 'player'
      slot = s
      return true
    },
    releaseToLobby: () => {
      record.releaseToLobbyCount += 1
      role = 'lobby'
      slot = -1
    },
    startSpectating: () => {
      role = 'spectator'
      slot = -1
    },
    pingPeer: () => Promise.resolve(12),
    setAway: (away: boolean) => {
      record.awayCalls.push(away)
    },
    saveReloadStateOnPageHide: () => {
      record.saveReloadCount += 1
    },
    advancePeerInterpolation: vi.fn(),
    syncWorld: vi.fn(),
    drainIncomingEvents: () => ({ hits: [], sats: [] }),
    sendOutgoingEvents: vi.fn(),
    broadcastState: vi.fn(),
    samplePeerRenderStates: () => [],
    getSlotRttMs: () => [null, null, null, null]
  }

  record.room = room
  return record
}

function createHarness(opts?: {
  settings?: Partial<UserSettings>
  touchEnabled?: boolean
  canCrypto?: boolean
  hash?: string
  deferredConnect?: boolean
  createRoom?: AppSessionEnv['createRoom']
}) {
  let nowMs = 10_000
  let currentHash = opts?.hash ?? ''
  let menuUtilityFocused = false
  const replacedHashes: Array<string | null> = []
  const createdRooms: StubRoomRecord[] = []
  const savedSettings: UserSettings[] = []
  let clearReloadCount = 0
  let loopStarted = false
  let loopSession: MultiplayerLoopSession | null = null
  let loopResetCount = 0

  const campaign = new SinglePlayerCampaign(undefined, [])
  const initialSettings: UserSettings = {
    ...defaultSettings(),
    ...opts?.settings
  }

  const renderer = {
    setGraphicsMode: vi.fn(),
    setFramingMode: vi.fn(),
    setMenuFullViewport: vi.fn()
  }
  const audio = {
    running: false,
    setEnabled: vi.fn(),
    setVolume: vi.fn(),
    setPaused: vi.fn(),
    isRunning() {
      return this.running
    },
    unlock: vi.fn(() => {
      audio.running = true
    }),
    playEffect: vi.fn()
  }
  const input = {
    pointerLocked: false,
    applySettings: vi.fn(),
    syncTouchConfig: vi.fn(),
    setFlightState: vi.fn(),
    setVoiceState: vi.fn(),
    requestPointerLock: vi.fn(),
    exitPointerLock: vi.fn(),
    get isPointerLocked() {
      return this.pointerLocked
    },
    requestGyroPermission: vi.fn(() => Promise.resolve('granted' as const)),
    gyroPermissionState: 'needs_gesture' as const
  }
  const mobile = {
    setFlightActive: vi.fn()
  }
  const ui: SessionUiPort & {
    modalOpen: boolean
    renderCount: number
    menuEscapeResult: boolean
    menuConfirmResult: boolean
    retroCloseResult: boolean
  } = {
    modalOpen: false,
    renderCount: 0,
    menuEscapeResult: false,
    menuConfirmResult: false,
    retroCloseResult: false,
    get hasOpenModal() {
      return this.modalOpen
    },
    render: vi.fn(() => {
      ui.renderCount += 1
    }),
    closeModal: vi.fn(() => {
      ui.modalOpen = false
    }),
    closeRetroModalOnEnter: vi.fn(() => {
      if (ui.retroCloseResult) ui.modalOpen = false
      return ui.retroCloseResult
    }),
    handleMenuKey: vi.fn(() => false),
    handleMenuEscape: vi.fn(() => ui.menuEscapeResult),
    handleMenuConfirm: vi.fn(() => ui.menuConfirmResult),
    setPointerLockBanner: vi.fn(),
    setContextLostBanner: vi.fn(),
    syncMultiplayer: vi.fn(),
    syncVoiceDevice: vi.fn()
  }

  const loop = {
    start: () => {
      loopStarted = true
    },
    setMultiplayerSession: (s: MultiplayerLoopSession | null) => {
      loopSession = s
    },
    resetAccumulator: () => {
      loopResetCount += 1
    }
  }

  const session = new AppSession({
    campaign,
    initialSettings,
    renderer,
    audio,
    input,
    mobile,
    ui,
    loop,
    env: {
      saveSettings: (s) => savedSettings.push(s),
      saveHighScores: vi.fn(),
      shouldShowTouchControls: () => opts?.touchEnabled ?? false,
      canUseWebCrypto: () => opts?.canCrypto ?? true,
      generateRoomName: () => 'gen-room',
      generateRoomPassword: () => 'gen-pass',
      clearReloadState: () => {
        clearReloadCount += 1
      },
      loadOrCreatePilotIdentity: () => Promise.resolve(),
      regeneratePilotIdentity: () => Promise.resolve(),
      createRoom:
        opts?.createRoom ??
        ((invite) => {
          const rec = createStubRoom(invite, { deferredConnect: opts?.deferredConnect })
          createdRooms.push(rec)
          return rec.room
        }),
      now: () => nowMs,
      getLocationHref: () => 'https://netwars.test/play/',
      getLocationHash: () => currentHash,
      replaceHash: (h) => {
        replacedHashes.push(h)
        currentHash = h ?? ''
      },
      isMenuUtilityFocused: () => menuUtilityFocused
    }
  })

  return {
    session,
    campaign,
    renderer,
    audio,
    input,
    mobile,
    ui,
    createdRooms,
    savedSettings,
    replacedHashes,
    get clearReloadCount() {
      return clearReloadCount
    },
    get loopStarted() {
      return loopStarted
    },
    get loopSession() {
      return loopSession
    },
    get loopResetCount() {
      return loopResetCount
    },
    advanceNow(ms: number) {
      nowMs += ms
    },
    setMenuUtilityFocused(v: boolean) {
      menuUtilityFocused = v
    }
  }
}

describe('AppSession state machine', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  describe('invite, TURN, and WS credential normalization', () => {
    it('rejects invalid room names without creating a room and persists draft changes', async () => {
      const h = createHarness()
      h.session.openMultiplayerSetup()
      h.session.uiCallbacks.onMpDraftChange({
        draftRoom: 'custom-room',
        draftPassword: 'pw',
        draftPrivateTopic: true
      })
      expect(h.session.getMpState()?.draftRoom).toBe('custom-room')
      expect(h.session.getMpState()?.draftPassword).toBe('pw')
      expect(h.session.getMpState()?.draftPrivateTopic).toBe(true)

      await h.session.joinMultiplayerRoom({ room: 'bad room!', mode: 'mqtt' })
      expect(h.createdRooms).toHaveLength(0)
      expect(h.session.getMpState()?.error).toContain('Room name must be')

      // Joining updates URL hash; openMultiplayerSetup tears down active room; leaving clears hash
      await h.session.joinMultiplayerRoom({ room: 'clean-1', mode: 'tab' })
      expect(h.replacedHashes[h.replacedHashes.length - 1]).toMatch(/^#/)
      h.session.openMultiplayerSetup()
      expect(h.createdRooms[0]!.leaveCount).toBe(1)
      expect(h.session.getActiveRoom()).toBeNull()
      h.session.leaveMultiplayerRoom()
      expect(h.replacedHashes[h.replacedHashes.length - 1]).toBeNull()
    })

    it('never leaks saved turnAccessKey to a foreign invite turnUrl, but reuses it for matching or settings URL', async () => {
      const h = createHarness({
        settings: {
          turnBrokerUrl: 'https://my-turn.example',
          turnAccessKey: 'my-secret-key'
        }
      })

      // Foreign invite TURN URL without invite turnKey -> must NOT send my-secret-key
      await h.session.joinMultiplayerRoom({
        room: 'alpha-1',
        mode: 'mqtt',
        turnUrl: 'https://foreign-turn.example'
      })
      expect(h.createdRooms[0]!.invite.turnUrl).toBe('https://foreign-turn.example')
      expect(h.createdRooms[0]!.invite.turnKey).toBeUndefined()
      expect(h.createdRooms[0]!.connectCalls[0]).toEqual({
        turnUrl: 'https://foreign-turn.example',
        turnKey: undefined,
        rawWsUrl: undefined
      })

      // Matching TURN URL -> reuses settings.turnAccessKey
      await h.session.joinMultiplayerRoom({
        room: 'alpha-2',
        mode: 'mqtt',
        turnUrl: 'https://my-turn.example'
      })
      expect(h.createdRooms[1]!.invite.turnKey).toBe('my-secret-key')
      expect(h.createdRooms[1]!.connectCalls[0]!.turnKey).toBe('my-secret-key')
    })

    it('strips network parameters in tab mode and preserves rawWsUrl warning path while sanitizing invite wsUrl', async () => {
      const h = createHarness({
        settings: {
          turnBrokerUrl: 'https://my-turn.example',
          turnAccessKey: 'key-1',
          wsRelayUrl: 'http://not-a-ws-url'
        }
      })

      // tab mode strips turn, ws, privateTopic
      await h.session.joinMultiplayerRoom({
        room: 'tab-room',
        mode: 'tab',
        password: 'pw',
        privateTopic: true,
        turnUrl: 'https://my-turn.example',
        wsUrl: 'wss://relay.example'
      })
      expect(h.createdRooms[0]!.invite).toEqual({
        room: 'tab-room',
        mode: 'tab',
        password: 'pw'
      })
      expect(h.createdRooms[0]!.connectCalls[0]).toEqual({
        turnUrl: undefined,
        turnKey: undefined,
        rawWsUrl: undefined
      })

      // mqtt mode with invalid settings.wsRelayUrl: omitted from invite, passed as rawWsUrl to connect()
      await h.session.joinMultiplayerRoom({
        room: 'mqtt-room',
        mode: 'mqtt',
        password: '  secret  ',
        privateTopic: true
      })
      expect(h.createdRooms[1]!.invite.wsUrl).toBeUndefined()
      expect(h.createdRooms[1]!.invite.password).toBe('secret')
      expect(h.createdRooms[1]!.invite.privateTopic).toBe(true)
      expect(h.createdRooms[1]!.connectCalls[0]!.rawWsUrl).toBe('http://not-a-ws-url')
    })
  })

  describe('stale-room connect race guards', () => {
    it('leaves a stale room that resolves after a newer join starts without clobbering state', async () => {
      const h = createHarness({ deferredConnect: true })
      const p1 = h.session.joinMultiplayerRoom({ room: 'room-1', mode: 'mqtt' })
      const p2 = h.session.joinMultiplayerRoom({ room: 'room-2', mode: 'mqtt' })
      expect(h.createdRooms).toHaveLength(2)
      expect(h.createdRooms[0]!.leaveCount).toBe(1)

      // Room 1 resolves late -> must leave again and NOT flip mpUi.connecting to false
      h.createdRooms[0]!.resolveConnect()
      await p1
      expect(h.createdRooms[0]!.leaveCount).toBe(2)
      expect(h.session.getMpState()?.draftRoom).toBe('room-2')
      expect(h.session.getMpState()?.connecting).toBe(true)

      // Room 2 resolves normally
      h.createdRooms[1]!.resolveConnect()
      await p2
      expect(h.session.getMpState()?.connecting).toBe(false)
      expect(h.session.getMpState()?.snapshot?.roomName).toBe('room-2')
    })

    it('leaves a stale room that rejects after a newer join starts without clobbering newer mpUi', async () => {
      const h = createHarness({ deferredConnect: true })
      const p1 = h.session.joinMultiplayerRoom({ room: 'room-1', mode: 'mqtt' })
      const p2 = h.session.joinMultiplayerRoom({ room: 'room-2', mode: 'mqtt' })

      // Room 1 rejects late -> must NOT clear mpRoom or write error onto room-2's mpUi
      h.createdRooms[0]!.rejectConnect(new Error('old broker timeout'))
      await p1
      expect(h.session.getActiveRoom()).toBe(h.createdRooms[1]!.room)
      expect(h.session.getMpState()?.connecting).toBe(true)
      expect(h.session.getMpState()?.error).toBeNull()

      // Room 2 rejects while current -> leaves, nulls mpRoom, sets error on mpUi
      h.createdRooms[1]!.rejectConnect(new Error('room-2 failed'))
      await p2
      expect(h.createdRooms[1]!.leaveCount).toBe(1)
      expect(h.session.getActiveRoom()).toBeNull()
      expect(h.session.getMpState()?.connecting).toBe(false)
      expect(h.session.getMpState()?.error).toBe('room-2 failed')
    })

    it('forwards room.onUpdate, voice.onUpdate (micJustWentLive transitions), and voice.onDeviceSync through the narrow UI port', async () => {
      const h = createHarness()
      await h.session.joinMultiplayerRoom({ room: 'sync-room', mode: 'mqtt' })
      const rec = h.createdRooms[0]!

      // room.onUpdate -> syncMultiplayer('room')
      rec.room.onUpdate?.()
      expect(h.ui.syncMultiplayer).toHaveBeenCalledWith('room')

      // voice.onUpdate: off -> requesting -> live sets micJustWentLive=true; muted -> live sets micJustWentLive=false
      vi.mocked(h.ui.syncMultiplayer).mockClear()
      rec.setMicStatus('requesting')
      rec.room.voice.onUpdate?.()
      expect(h.ui.syncMultiplayer).toHaveBeenLastCalledWith('voice', { micJustWentLive: false })

      rec.setMicStatus('live')
      rec.room.voice.onUpdate?.()
      expect(h.ui.syncMultiplayer).toHaveBeenLastCalledWith('voice', { micJustWentLive: true })

      rec.setMicStatus('muted')
      rec.room.voice.onUpdate?.()
      expect(h.ui.syncMultiplayer).toHaveBeenLastCalledWith('voice', { micJustWentLive: false })

      rec.setMicStatus('live')
      rec.room.voice.onUpdate?.()
      expect(h.ui.syncMultiplayer).toHaveBeenLastCalledWith('voice', { micJustWentLive: false })

      // voice.onDeviceSync persists voiceDeviceId WITHOUT calling switchMicDevice, and syncs UI picker
      rec.room.voice.onDeviceSync?.('usb-mic-1')
      expect(h.session.getSettings().voiceDeviceId).toBe('usb-mic-1')
      expect(rec.room.voice.switchMicDevice).not.toHaveBeenCalled()
      expect(h.ui.syncVoiceDevice).toHaveBeenCalledWith('usb-mic-1')
    })
  })

  describe('unified flight menu state & command routing', () => {
    it('keeps mpSession.menuOpen synchronized as a single source of truth and unifies ESC/Pause/Resume audio + pointer lock', async () => {
      const h = createHarness({
        settings: { controlMode: 'mouse_normal' },
        touchEnabled: false
      })
      await h.session.joinMultiplayerRoom({ room: 'arena-1', mode: 'mqtt' })
      h.session.uiCallbacks.onMpClaimSlot(0)
      expect(h.session.getMpState()?.view).toBe('name_entry')

      h.session.uiCallbacks.onMpEnterFlight()
      expect(h.session.getMpState()?.view).toBe('flight')
      expect(h.loopSession).not.toBeNull()
      expect(h.loopSession?.menuOpen).toBe(false)
      expect(h.input.requestPointerLock).toHaveBeenCalledTimes(1)

      // ESC opens flight menu -> menuOpen reflects mpUi.view automatically
      h.session.handleEscapeKey()
      expect(h.session.getMpState()?.view).toBe('flight_menu')
      expect(h.loopSession?.menuOpen).toBe(true)

      // ESC again resumes flight AND unlocks audio + requests pointer lock (no drift vs Resume/Pause)
      h.audio.unlock.mockClear()
      h.input.requestPointerLock.mockClear()
      h.session.handleEscapeKey()
      expect(h.session.getMpState()?.view).toBe('flight')
      expect(h.loopSession?.menuOpen).toBe(false)
      expect(h.audio.unlock).toHaveBeenCalledTimes(1)
      expect(h.input.requestPointerLock).toHaveBeenCalledTimes(1)

      // Pointer unlock during flight opens flight menu; Pause resumes
      h.session.handlePointerUnlockDuringFlight()
      expect(h.session.getMpState()?.view).toBe('flight_menu')
      expect(h.loopSession?.menuOpen).toBe(true)
      expect(h.session.handlePauseKey()).toBe(true)
      expect(h.session.getMpState()?.view).toBe('flight')
      expect(h.loopSession?.menuOpen).toBe(false)

      // Dead MP player with elapsed countdown respawns on Enter and clears prevWorld for camera snap
      const world = h.loopSession!.world
      h.loopSession!.prevWorld = structuredClone(world)
      world.player.shields = 0
      world.player.deathCountdown = 0
      h.audio.playEffect.mockClear()
      expect(h.session.handleConfirmKey()).toBe(true)
      expect(world.player.shields).toBeGreaterThan(0)
      expect(h.loopSession!.prevWorld).toBeNull()
      expect(h.audio.playEffect).toHaveBeenCalledWith(4, 32)

      // Changing playerName in Settings broadcasts setPlayerName to active MP room
      const room = h.createdRooms[0]!.room
      vi.mocked(room.setPlayerName).mockClear()
      h.session.applySettings({ ...h.session.getSettings(), playerName: 'Viper' })
      expect(room.setPlayerName).toHaveBeenCalledWith('Viper')

      // Toggling mic while off exits pointer lock via FlightInput
      h.input.exitPointerLock.mockClear()
      h.session.toggleMultiplayerMic()
      expect(h.input.exitPointerLock).toHaveBeenCalledTimes(1)
    })

    it('suppresses mouse.requestLock when touch controls are enabled and enforces modal/utility priority', () => {
      const h = createHarness({
        settings: { controlMode: 'mouse_normal' },
        touchEnabled: true
      })
      h.campaign.startNewGame(1, false)
      expect(h.campaign.phase).toBe('level_intro')

      // Utility focus blocks Enter confirmation
      h.setMenuUtilityFocused(true)
      expect(h.session.handleConfirmKey()).toBe(false)
      expect(h.campaign.phase).toBe('level_intro')

      // Enter starts flight without requesting pointer lock in touch mode
      h.setMenuUtilityFocused(false)
      expect(h.session.handleConfirmKey()).toBe(true)
      expect(h.campaign.phase).toBe('playing')
      expect(h.input.requestPointerLock).not.toHaveBeenCalled()

      // Open modal intercepts Escape/Pause/Voice
      h.ui.modalOpen = true
      expect(h.session.handlePauseKey()).toBe(false)
      expect(h.session.handleVoiceToggleKey()).toBe(false)
      h.session.handleEscapeKey()
      expect(h.ui.closeModal).toHaveBeenCalledTimes(1)
      expect(h.campaign.phase).toBe('playing')

      // Escape pauses, Escape resumes (unlocks audio, resets accumulator)
      h.session.handleEscapeKey()
      expect(h.campaign.phase).toBe('paused')
      const resetsBefore = h.loopResetCount
      h.session.handleEscapeKey()
      expect(h.campaign.phase).toBe('playing')
      expect(h.loopResetCount).toBe(resetsBefore + 1)
    })
  })

  describe('visibilitychange, bfcache pageshow, and pagehide lifecycle', () => {
    it('returns from brief away (<=5s) with setAway(false) and reconnects cleanly after >5s away', async () => {
      const h = createHarness()
      await h.session.joinMultiplayerRoom({ room: 'vis-room', mode: 'mqtt' })
      expect(h.createdRooms).toHaveLength(1)

      // Short hide (3s) -> setAway(true) then setAway(false), no reconnect
      h.session.handleVisibilityChange(true)
      expect(h.createdRooms[0]!.awayCalls).toEqual([true])
      h.advanceNow(3000)
      h.session.handleVisibilityChange(false)
      expect(h.createdRooms[0]!.awayCalls).toEqual([true, false])
      expect(h.createdRooms).toHaveLength(1)

      // Long hide (6s) -> reconnects cleanly to lobby with notice
      h.session.handleVisibilityChange(true)
      h.advanceNow(6000)
      h.session.handleVisibilityChange(false)
      await flushAsync(4)
      expect(h.createdRooms).toHaveLength(2)
      expect(h.session.getMpState()?.error).toContain('>5s away')
    })

    it('never calls leave() on pagehide and avoids double-reconnect on bfcache pageshow + visibilitychange', async () => {
      const h = createHarness()
      await h.session.joinMultiplayerRoom({ room: 'bf-room', mode: 'mqtt' })
      const room1 = h.createdRooms[0]!

      // Normal reload (persisted=false): saves reload state, NEVER calls leave()
      h.session.handlePageHide(false)
      expect(room1.saveReloadCount).toBe(1)
      expect(room1.leaveCount).toBe(0)

      // bfcache freeze + restore >5s later:
      // visibilitychange(true) -> pagehide(true) -> pageshow(true) -> visibilitychange(false)
      h.session.handleVisibilityChange(true)
      h.session.handlePageHide(true)
      expect(room1.stopMicCount).toBe(1)
      expect(room1.leaveCount).toBe(0)

      h.advanceNow(10_000)
      h.session.handlePageShow(true)
      expect(h.clearReloadCount).toBe(1)
      // Subsequent visibilitychange(false) must NOT trigger a second reconnect!
      h.session.handleVisibilityChange(false)
      await flushAsync(4)

      expect(h.createdRooms).toHaveLength(2)
      expect(h.session.getMpState()?.error).toContain('browser cache')
    })
  })

  describe('start() hash routing', () => {
    it('auto-joins valid invite hashes and clears reload state on non-invite startup', async () => {
      const h1 = createHarness({ hash: '#room=star-1&mode=tab' })
      h1.session.start()
      await flushAsync(4)
      expect(h1.loopStarted).toBe(true)
      expect(h1.clearReloadCount).toBe(0)
      expect(h1.createdRooms).toHaveLength(1)
      expect(h1.createdRooms[0]!.invite.room).toBe('star-1')

      const h2 = createHarness({ hash: '#c=not-valid-base64!!!' })
      h2.session.start()
      expect(h2.loopStarted).toBe(true)
      expect(h2.clearReloadCount).toBe(1)
      expect(h2.session.getMpState()?.error).toBeTruthy()

      const h3 = createHarness({ hash: '' })
      h3.session.start()
      expect(h3.loopStarted).toBe(true)
      expect(h3.clearReloadCount).toBe(1)
      expect(h3.session.getMpState()).toBeNull()
    })
  })

  describe('real NetWarsRoom integration via loopback WebRTC', () => {
    it('joins, claims a slot, enters flight, and returns cleanly to lobby on slot eviction', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const net = createLoopbackNetwork()
      const idA = await createIdentity()
      const idB = await createIdentity()

      const hA = createHarness({
        createRoom: (invite, playerName, voiceConfig) =>
          new NetWarsRoom(invite, playerName, voiceConfig, {
            signaling: net.signaling,
            RTCPeerConnection: net.RTCPeerConnection,
            identity: idA,
            reloadState: null
          })
      })
      const roomB = new NetWarsRoom(
        { room: 'int-room', mode: 'tab' },
        'Bravo',
        { volume: 1, deafened: false, deviceId: null },
        {
          signaling: net.signaling,
          RTCPeerConnection: net.RTCPeerConnection,
          identity: idB,
          reloadState: null
        }
      )

      try {
        const joinA = hA.session.joinMultiplayerRoom({ room: 'int-room', mode: 'tab' })
        const joinB = roomB.connect()
        await joinA
        await joinB
        await vi.advanceTimersByTimeAsync(360)

        hA.session.uiCallbacks.onMpClaimSlot(0)
        expect(hA.session.getMpState()?.view).toBe('name_entry')
        hA.session.uiCallbacks.onMpEnterFlight()
        expect(hA.session.getMpState()?.view).toBe('flight')
        expect(hA.loopSession).not.toBeNull()

        // Confirm peer B sees Alpha in Slot 0
        await waitUntil(() => roomB.getUiSnapshot().slots[0]?.name === 'Pilot')

        // Simulate eviction callback from room -> AppSession tears down loop session & returns to lobby
        hA.session.getActiveRoom()?.onSlotEvicted?.('Slot claimed by peer')
        expect(hA.session.getMpState()?.view).toBe('lobby')
        expect(hA.loopSession).toBeNull()
      } finally {
        hA.session.leaveMultiplayerRoom()
        roomB.leave()
        await flushAsync(4)
      }
    })
  })
})
