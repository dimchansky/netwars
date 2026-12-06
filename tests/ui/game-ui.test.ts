// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AudioInputDevice } from '@dimchansky/meshpost/voice'
import { SinglePlayerCampaign } from '../../src/app/campaign'
import { defaultSettings, type UserSettings } from '../../src/app/settings'
import type { PeerInfo, RoomUiSnapshot } from '../../src/net/room'
import { projectVoiceView } from '../../src/net/room-voice'
import { makeCopyInviteButton } from '../../src/ui/dom'
import {
  GameUi,
  type MultiplayerUiState,
  type UiCallbacks,
  type UiPlatformPort
} from '../../src/ui/screens'

function makePeer(peerId: string, name: string, rttMs: number | null = 20): PeerInfo {
  return {
    peerId,
    userId: `uid-${peerId}`,
    name,
    role: 'player',
    slot: 0,
    lastClaimSeq: 1,
    away: false,
    silent: false,
    compatible: true,
    incompatibleReason: null,
    rttMs,
    clockOffsetMs: 0,
    route: 'direct',
    lastHeardMs: 1000,
    lastStateStep: 1,
    lastScore: 0,
    sendDivider: 1
  }
}

function makeSnap(overrides: Partial<RoomUiSnapshot> = {}): RoomUiSnapshot {
  return {
    roomName: 'arena-1',
    selfPeerId: 'self-peer',
    selfUserId: 'uid-self',
    signalingMode: 'mqtt',
    signalingState: 'online',
    signalingTransports: [{ transport: 'ws', host: 'relay.test', state: 'online' }],
    encrypted: true,
    privateTopic: false,
    turnStatus: 'off',
    turnMessage: null,
    discoveryReady: true,
    selfRole: 'lobby',
    selfSlot: -1,
    slots: [null, null, null, null],
    slotScores: [0, 0, 0, 0],
    peers: [],
    notice: null,
    voice: projectVoiceView({
      micStatus: 'off',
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
    ...overrides
  }
}

function createUiHarness(opts?: {
  initialMp?: MultiplayerUiState | null
  initialDevices?: AudioInputDevice[]
  listAudioInputs?: () => Promise<AudioInputDevice[]>
}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const campaign = new SinglePlayerCampaign(undefined, [])
  let settings: UserSettings = defaultSettings()
  let mpState: MultiplayerUiState | null = opts?.initialMp ?? null
  let audioChangeCb: ((devices: AudioInputDevice[]) => void) | null = null

  const callbacks: UiCallbacks = {
    onSelectSinglePlayer: vi.fn(),
    onBriefingContinue: vi.fn(),
    onBackFromBriefing: vi.fn(),
    onBackFromLevelSelect: vi.fn(),
    onBackFromLevelIntro: vi.fn(),
    onStartGame: vi.fn(),
    onOpenMultiplayer: vi.fn(),
    onBeginFlight: vi.fn(),
    onResume: vi.fn(),
    onAbandon: vi.fn(),
    onNextLevel: vi.fn(),
    onSubmitHighScore: vi.fn(),
    onUpdateSettings: vi.fn((next) => {
      settings = next
    }),
    onMpDraftChange: vi.fn(),
    onMpRandomizeDraft: vi.fn(() => ({
      draftRoom: 'rand-42',
      draftPassword: 'rand-password',
      draftPrivateTopic: false
    })),
    onMpJoinRoom: vi.fn(),
    onMpLeaveRoom: vi.fn(),
    onMpSetPlayerName: vi.fn(),
    onMpClaimSlot: vi.fn(),
    onMpReleaseToLobby: vi.fn(),
    onMpStartSpectating: vi.fn(),
    onMpEnterFlight: vi.fn(),
    onMpResumeFlight: vi.fn(),
    onMpReturnToLobby: vi.fn(),
    onMpToggleMic: vi.fn(),
    onMpStopMic: vi.fn(),
    onMpUnlockVoice: vi.fn(),
    onMpSetPeerMuted: vi.fn(),
    onMpSetPeerVolume: vi.fn(),
    onMpSwitchMicDevice: vi.fn(),
    onMpPingPeer: vi.fn(() => Promise.resolve(15)),
    onRegeneratePilotIdentity: vi.fn(() => Promise.resolve()),
    onRequestGyroPermission: vi.fn(),
    getGyroPermissionState: vi.fn(() => 'granted' as const)
  }

  const platform: UiPlatformPort = {
    listAudioInputs:
      opts?.listAudioInputs ?? vi.fn(() => Promise.resolve(opts?.initialDevices ?? [])),
    onAudioInputsChange: vi.fn((cb, listenOpts) => {
      audioChangeCb = cb
      if (listenOpts?.immediate) {
        cb(opts?.initialDevices ?? [])
      }
      return () => {
        audioChangeCb = null
      }
    })
  }

  const ui = new GameUi(
    container,
    campaign,
    () => settings,
    () => mpState,
    callbacks,
    platform
  )

  return {
    container,
    campaign,
    ui,
    callbacks,
    platform,
    getSettings: () => settings,
    setMpState(next: MultiplayerUiState | null) {
      mpState = next
    },
    emitAudioInputs(devices: AudioInputDevice[]) {
      audioChangeCb?.(devices)
    }
  }
}

describe('GameUi in-process DOM behavior (happy-dom)', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('patches Lobby metrics in-place without DOM rebuild, defers structural rebuild during range drag, and rebuilds on pointerup', () => {
    const peerA = makePeer('peer-a', 'Alpha', 22)
    const initialMp: MultiplayerUiState = {
      view: 'lobby',
      snapshot: makeSnap({ peers: [peerA] }),
      connecting: false,
      error: null,
      inviteUrl: 'https://netwars.test/#c=abc',
      draftRoom: 'arena-1',
      draftPassword: '',
      draftPrivateTopic: false
    }
    const h = createUiHarness({ initialMp })
    h.ui.render()

    // Expand Connected Peers so peer card + volume slider are mounted
    const toggleBtn = h.container.querySelector<HTMLButtonElement>(
      '[data-testid="mp-peers-toggle"]'
    )!
    toggleBtn.click()
    const cardBefore = h.container.querySelector('.nw-mp-peer-card')!
    const netEl = cardBefore.querySelector('.nw-mp-peer-net')!
    expect(netEl.textContent).toBe('Direct · 22 ms')

    // Metric-only room update patches in-place (exact same DOM card node preserved)
    h.setMpState({
      ...initialMp,
      snapshot: makeSnap({ peers: [makePeer('peer-a', 'Alpha', 48)] })
    })
    h.ui.syncMultiplayer('room')
    expect(h.container.querySelector('.nw-mp-peer-card')).toBe(cardBefore)
    expect(netEl.textContent).toBe('Direct · 48 ms')

    // Start dragging peer volume range slider -> structural change (new peer joins) must be DEFERRED
    const slider = cardBefore.querySelector<HTMLInputElement>('input[type="range"]')!
    slider.dispatchEvent(new Event('pointerdown'))
    h.setMpState({
      ...initialMp,
      snapshot: makeSnap({
        peers: [makePeer('peer-a', 'Alpha', 48), makePeer('peer-b', 'Bravo', 12)]
      })
    })
    h.ui.syncMultiplayer('room')
    expect(h.container.querySelectorAll('.nw-mp-peer-card')).toHaveLength(1)

    // Releasing drag flushes the deferred render immediately
    window.dispatchEvent(new Event('pointerup'))
    expect(h.container.querySelectorAll('.nw-mp-peer-card')).toHaveLength(2)

    h.ui.dispose()
  })

  it('guards stale listAudioInputs() results with audioDeviceEpoch on micJustWentLive', async () => {
    let resolveSlowRefresh!: (devices: AudioInputDevice[]) => void
    const slowRefresh = new Promise<AudioInputDevice[]>((resolve) => {
      resolveSlowRefresh = resolve
    })
    const initialMp: MultiplayerUiState = {
      view: 'flight_menu',
      snapshot: makeSnap(),
      connecting: false,
      error: null,
      inviteUrl: '',
      draftRoom: 'arena-1',
      draftPassword: '',
      draftPrivateTopic: false
    }
    const h = createUiHarness({
      initialMp,
      listAudioInputs: () => slowRefresh
    })
    h.ui.render()

    // Trigger micJustWentLive refresh (epoch 2), then deliver newer onAudioInputsChange (epoch 3)
    h.ui.syncMultiplayer('voice', { micJustWentLive: true })
    h.emitAudioInputs([
      { deviceId: 'default', label: 'Default', groupId: 'g0' },
      { deviceId: 'fresh-mic', label: 'Fresh USB Mic', groupId: 'g1' }
    ])
    const select = h.container.querySelector<HTMLSelectElement>(
      '[data-testid="mp-flight-mic-device"]'
    )!
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'fresh-mic'])

    // Now the older slowRefresh resolves -> epoch guard must discard it!
    resolveSlowRefresh([{ deviceId: 'stale-mic', label: 'Stale Mic', groupId: 'g2' }])
    await Promise.resolve()
    await Promise.resolve()
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'fresh-mic'])

    h.ui.dispose()
  })

  it('handles Settings key-remap modal, pending Network input flush, and RESET DEFAULTS discarding stale inputs', () => {
    const h = createUiHarness()
    h.ui.render()
    h.ui.openModal('settings')

    // 1. Controls tab: remap Fire Laser -> KeyJ, and reject reserved F1
    h.container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-controls"]')!.click()
    const fireBtn = h.container.querySelector<HTMLButtonElement>('[data-testid="keybind-fire"]')!
    fireBtn.click()

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F1', bubbles: true }))
    expect(h.container.textContent).toContain('F1 is reserved')

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyJ', bubbles: true }))
    expect(h.getSettings().keyBindings.fire).toEqual(['KeyJ'])

    // 2. Network tab: edit callsign without firing change, then click DONE -> flushPendingInputs persists it
    h.container.querySelector<HTMLButtonElement>('[data-testid="settings-tab-network"]')!.click()
    const callsignInput = h.container.querySelector<HTMLInputElement>(
      '[data-testid="settings-callsign"]'
    )!
    callsignInput.value = 'Maverick'
    h.container.querySelector<HTMLButtonElement>('[data-testid="settings-done-btn"]')!.click()
    expect(h.ui.hasOpenModal).toBe(false)
    expect(h.getSettings().playerName).toBe('Maverick')

    // 3. Reopen Network tab, edit callsign, then click RESET DEFAULTS -> stale input must NOT overwrite defaults!
    h.ui.openModal('settings')
    const callsignInput2 = h.container.querySelector<HTMLInputElement>(
      '[data-testid="settings-callsign"]'
    )!
    callsignInput2.value = 'ShouldBeDiscarded'
    const resetBtn = h.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-reset-btn"]'
    )!
    // First click arms two-step confirmation without wiping settings yet
    resetBtn.click()
    expect(resetBtn.textContent).toBe('CONFIRM RESET?')
    expect(h.getSettings().keyBindings.fire).toEqual(['KeyJ'])
    // Second click confirms reset and discards stale pending text inputs
    resetBtn.click()
    expect(h.getSettings().playerName).toBe('Pilot')
    expect(h.getSettings().keyBindings.fire).toEqual(['Space'])

    h.ui.dispose()
  })

  it('routes New Random Room via onMpRandomizeDraft, detects focused menu utility buttons, and cleans up on dispose()', () => {
    const setupMp: MultiplayerUiState = {
      view: 'lobby',
      snapshot: null,
      connecting: false,
      error: null,
      inviteUrl: '',
      draftRoom: 'old-room',
      draftPassword: 'old-password',
      draftPrivateTopic: true
    }
    const h = createUiHarness({ initialMp: setupMp })
    h.ui.render()

    const randomBtn = h.container.querySelector<HTMLButtonElement>(
      '[data-testid="mp-random-room-btn"]'
    )!
    randomBtn.focus()
    expect(h.ui.isMenuUtilityFocused()).toBe(true)

    randomBtn.click()
    expect(h.callbacks.onMpRandomizeDraft).toHaveBeenCalledTimes(1)
    expect(
      h.container.querySelector<HTMLInputElement>('[data-testid="mp-room-input"]')!.value
    ).toBe('rand-42')
    expect(
      h.container.querySelector<HTMLInputElement>('[data-testid="mp-password-input"]')!.value
    ).toBe('rand-password')

    h.ui.dispose()
    expect(h.container.children).toHaveLength(0)
  })

  it('makeCopyInviteButton updates text to Copied! only after clipboard.writeText resolves and reports Copy Failed on rejection', async () => {
    let resolveWrite!: () => void
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve
        })
    )
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const btn = makeCopyInviteButton('https://netwars.test/#c=abc')
    document.body.appendChild(btn)
    btn.click()
    expect(writeText).toHaveBeenCalledWith('https://netwars.test/#c=abc')
    // Must not claim "Copied!" before clipboard promise resolves
    expect(btn.textContent).toBe('Copy Invite')

    resolveWrite()
    await Promise.resolve()
    await Promise.resolve()
    expect(btn.textContent).toBe('Copied!')

    // Rejection shows Copy Failed instead of Copied!
    const failWrite = vi.fn(() => Promise.reject(new Error('denied')))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: failWrite }
    })
    const btn2 = makeCopyInviteButton('https://netwars.test/#c=xyz')
    document.body.appendChild(btn2)
    btn2.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(btn2.textContent).toBe('Copy Failed')
  })

  it('sets dialog semantics, binds form labels, moves focus into modals, and restores focus to trigger on close', () => {
    const h = createUiHarness()
    h.ui.render()

    const settingsBtn = Array.from(h.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Settings'
    )!
    settingsBtn.focus()
    expect(document.activeElement).toBe(settingsBtn)

    settingsBtn.click()
    const dialog = h.container.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(dialog)

    // Every select and range input inside Settings General has an associated <label for="...">
    for (const ctrl of dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      'input, select'
    )) {
      expect(ctrl.id).toBeTruthy()
      expect(dialog.querySelector(`label[for="${ctrl.id}"]`)).not.toBeNull()
    }

    h.ui.closeModal()
    expect(h.ui.hasOpenModal).toBe(false)
    expect((document.activeElement as HTMLElement | null)?.textContent).toBe('Settings')
    h.ui.dispose()
  })
})
