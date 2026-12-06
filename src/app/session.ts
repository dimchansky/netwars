/**
 * Deep application session state machine for NetWars (Single-Player + P2P Multiplayer).
 *
 * Owns user settings, multiplayer room/session/UI state, flight capture arbitration,
 * keyboard/mouse/touch/gyro command routing, invite & credential normalization,
 * stale-room connect race guards, and browser visibility/bfcache lifecycle rules.
 */

import { saveHighScores, type HighScoreEntry, type SinglePlayerCampaign } from './campaign'
import type { LoopRoom, MultiplayerLoopSession } from './loop'
import { shouldShowTouchControls } from './mobile'
import { saveSettings, type TouchControlsMode, type UserSettings } from './settings'
import type { RetroAudioBackend } from '../audio/retro'
import { createMultiplayerWorld, respawnMultiplayerPlayer } from '../core/multiplayer'
import { BorlandLcgRng } from '../core/rng'
import type { GyroInput } from '../input/gyro'
import type { KeyboardInput } from '../input/keyboard'
import type { MouseInput } from '../input/mouse'
import type { TouchControls } from '../input/touch'
import { loadOrCreatePilotIdentity, regeneratePilotIdentity } from '../net/identity'
import {
  buildInviteUrl,
  canUseWebCrypto,
  generateRoomName,
  generateRoomPassword,
  isValidRoomName,
  parseInviteHash,
  validateWsRelayUrl,
  type InviteParams
} from '../net/invite'
import { clearReloadState } from '../net/reclaim'
import { NetWarsRoom, type RoomUiSnapshot } from '../net/room'
import type { RoomVoiceController } from '../net/room-voice'
import type { GameRenderer } from '../render/renderer'
import type {
  GameUi,
  MultiplayerDraftPatch,
  MultiplayerUiState,
  UiCallbacks
} from '../ui/screens'

export type SessionRendererPort = Pick<
  GameRenderer,
  'setGraphicsMode' | 'setFramingMode' | 'setMenuFullViewport'
>

export type SessionAudioPort = Pick<
  RetroAudioBackend,
  'setEnabled' | 'setVolume' | 'setPaused' | 'isRunning' | 'unlock' | 'playEffect'
>

export type SessionKeyboardPort = Pick<
  KeyboardInput,
  'setBindings' | 'setVoiceKeyCodes' | 'setFlightActive'
>

export type SessionMousePort = Pick<
  MouseInput,
  'setMode' | 'setSensitivity' | 'setFlightActive' | 'requestLock' | 'exitLock' | 'isLocked'
>

export type SessionGyroPort = Pick<
  GyroInput,
  'setConfig' | 'requestPermission' | 'calibrate' | 'permissionState'
>

export type SessionTouchPort = Pick<
  TouchControls,
  'setConfig' | 'setFlightState' | 'setVoiceState'
>

export interface SessionMobilePort {
  setFlightActive(active: boolean): void
}

export interface SessionLoopPort {
  start(): void
  setMultiplayerSession(session: MultiplayerLoopSession | null): void
  resetAccumulator(): void
}

export type SessionUiPort = Pick<
  GameUi,
  | 'hasOpenModal'
  | 'render'
  | 'closeModal'
  | 'closeRetroModalOnEnter'
  | 'handleMenuKey'
  | 'handleMenuEscape'
  | 'handleMenuConfirm'
  | 'setPointerLockBanner'
  | 'setContextLostBanner'
  | 'updateMpNameEntryScores'
  | 'updateMpPeersUi'
  | 'updateMpFlightMenuUi'
  | 'updateMpVoiceUi'
  | 'requestRenderOrDefer'
  | 'syncMicSelectValue'
  | 'refreshAudioInputDevices'
>

export type SessionRoomVoicePort = Pick<
  RoomVoiceController,
  | 'getView'
  | 'getExtraSpeakers'
  | 'setConfig'
  | 'switchMicDevice'
  | 'toggleMic'
  | 'stopMic'
  | 'unlockPlayback'
  | 'setPeerMuted'
  | 'setPeerVolume'
  | 'onUpdate'
  | 'onDeviceSync'
>

export type SessionRoomPort = Omit<LoopRoom, 'voice'> &
  Pick<
    NetWarsRoom,
    | 'role'
    | 'slot'
    | 'selfPeerId'
    | 'onUpdate'
    | 'onSlotEvicted'
    | 'onSlotReclaimed'
    | 'connect'
    | 'leave'
    | 'getUiSnapshot'
    | 'setPlayerName'
    | 'claimSlot'
    | 'releaseToLobby'
    | 'startSpectating'
    | 'pingPeer'
    | 'setAway'
    | 'saveReloadStateOnPageHide'
  > & {
    readonly voice: SessionRoomVoicePort
  }

export interface SessionUiHost {
  getSettings: () => UserSettings
  getMpState: () => MultiplayerUiState | null
  callbacks: UiCallbacks
}

export interface SessionLoopHost {
  getSettings: () => UserSettings
  onPhaseChange: () => void
}

export interface AppSessionEnv {
  saveSettings: (settings: UserSettings) => void
  saveHighScores: (scores: HighScoreEntry[]) => void
  shouldShowTouchControls: (mode: TouchControlsMode) => boolean
  canUseWebCrypto: () => boolean
  generateRoomName: () => string
  generateRoomPassword: () => string
  clearReloadState: () => void
  loadOrCreatePilotIdentity: () => Promise<unknown>
  regeneratePilotIdentity: () => Promise<unknown>
  createRoom: (
    invite: InviteParams,
    playerName: string,
    voiceConfig: { volume?: number; deafened?: boolean; deviceId?: string | null }
  ) => SessionRoomPort
  now: () => number
  getLocationHref: () => string
  getLocationHash: () => string
  replaceHash: (hash: string | null) => void
  isEditingOverlayInput: () => boolean
  isMenuUtilityFocused: () => boolean
}

export interface AppSessionPorts {
  campaign: SinglePlayerCampaign
  initialSettings: UserSettings
  renderer: SessionRendererPort
  audio: SessionAudioPort
  keyboard: SessionKeyboardPort
  mouse: SessionMousePort
  gyro: SessionGyroPort
  touch: SessionTouchPort
  mobile: SessionMobilePort
  ui: SessionUiPort | ((host: SessionUiHost) => SessionUiPort)
  loop: SessionLoopPort | ((host: SessionLoopHost) => SessionLoopPort)
  env?: Partial<AppSessionEnv>
}

interface MutableMultiplayerUiState {
  view: 'lobby' | 'name_entry' | 'flight' | 'flight_menu'
  snapshot: RoomUiSnapshot | null
  connecting: boolean
  error: string | null
  inviteUrl: string
  draftRoom: string
  draftPassword: string
  draftPrivateTopic: boolean
}

const AWAY_RECONNECT_THRESHOLD_MS = 5000

function defaultEnv(): AppSessionEnv {
  return {
    saveSettings,
    saveHighScores,
    shouldShowTouchControls,
    canUseWebCrypto,
    generateRoomName,
    generateRoomPassword,
    clearReloadState,
    loadOrCreatePilotIdentity,
    regeneratePilotIdentity,
    createRoom: (invite, playerName, voiceConfig) =>
      new NetWarsRoom(invite, playerName, voiceConfig),
    now: () => Date.now(),
    getLocationHref: () =>
      typeof window !== 'undefined' ? window.location.href : 'https://localhost/',
    getLocationHash: () => (typeof window !== 'undefined' ? window.location.hash : ''),
    replaceHash: (hash) => {
      if (typeof window === 'undefined') return
      if (hash !== null) {
        window.history.replaceState(null, '', hash)
      } else if (
        window.location.hash.includes('c=') ||
        window.location.hash.includes('room=')
      ) {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search
        )
      }
    },
    isEditingOverlayInput: () => {
      if (typeof document === 'undefined') return false
      const active = document.activeElement
      return (
        active instanceof HTMLInputElement &&
        (active.type === 'text' || active.type === 'password' || active.type === 'url') &&
        active.closest('.nw-overlay-root') !== null
      )
    },
    isMenuUtilityFocused: () => {
      if (typeof document === 'undefined') return false
      const activeEl = document.activeElement
      return activeEl instanceof HTMLElement && activeEl.dataset.menuUtility === 'true'
    }
  }
}

export class AppSession {
  private settings: UserSettings
  private mpRoom: SessionRoomPort | null = null
  private mpSession: MultiplayerLoopSession | null = null
  private mpUi: MutableMultiplayerUiState | null = null
  private hiddenSinceMs: number | null = null

  private readonly campaign: SinglePlayerCampaign
  private readonly renderer: SessionRendererPort
  private readonly audio: SessionAudioPort
  private readonly keyboard: SessionKeyboardPort
  private readonly mouse: SessionMousePort
  private readonly gyro: SessionGyroPort
  private readonly touch: SessionTouchPort
  private readonly mobile: SessionMobilePort
  private readonly env: AppSessionEnv
  private readonly ui: SessionUiPort
  private readonly loop: SessionLoopPort

  readonly uiCallbacks: UiCallbacks

  constructor(ports: AppSessionPorts) {
    this.campaign = ports.campaign
    this.settings = ports.initialSettings
    this.renderer = ports.renderer
    this.audio = ports.audio
    this.keyboard = ports.keyboard
    this.mouse = ports.mouse
    this.gyro = ports.gyro
    this.touch = ports.touch
    this.mobile = ports.mobile
    this.env = { ...defaultEnv(), ...ports.env }

    this.uiCallbacks = this.buildUiCallbacks()

    const uiHost: SessionUiHost = {
      getSettings: () => this.settings,
      getMpState: () => this.mpUi,
      callbacks: this.uiCallbacks
    }
    this.ui = typeof ports.ui === 'function' ? ports.ui(uiHost) : ports.ui

    const loopHost: SessionLoopHost = {
      getSettings: () => this.settings,
      onPhaseChange: () => this.handleLoopPhaseChange()
    }
    this.loop = typeof ports.loop === 'function' ? ports.loop(loopHost) : ports.loop
  }

  getSettings(): UserSettings {
    return this.settings
  }

  getMpState(): MultiplayerUiState | null {
    return this.mpUi
  }

  /** Exposed for read-only inspection in tests/diagnostics. */
  getActiveRoom(): SessionRoomPort | null {
    return this.mpRoom
  }

  /** Exposed for read-only inspection in tests/diagnostics. */
  getMultiplayerSession(): MultiplayerLoopSession | null {
    return this.mpSession
  }

  start(): void {
    this.applySettings(this.settings)
    void this.env
      .loadOrCreatePilotIdentity()
      .then(() => {
        if (this.ui.hasOpenModal) this.ui.render()
      })
      .catch(() => {})

    const parsedInvite = parseInviteHash(this.env.getLocationHash())
    if (parsedInvite.invite) {
      void this.joinMultiplayerRoom(parsedInvite.invite)
    } else {
      this.env.clearReloadState()
      if (parsedInvite.error) {
        this.openMultiplayerSetup(undefined, parsedInvite.error)
      } else {
        this.ui.render()
      }
    }

    this.loop.start()
  }

  applySettings(next: UserSettings, opts?: { skipMicSwitch?: boolean }): void {
    const prevVoiceDeviceId = this.settings.voiceDeviceId
    this.settings = next
    this.env.saveSettings(this.settings)
    this.renderer.setGraphicsMode(this.settings.graphicsMode)
    this.renderer.setFramingMode(this.settings.framingMode)
    this.audio.setEnabled(this.settings.soundEnabled)
    this.audio.setVolume(this.settings.soundVolume)
    this.keyboard.setBindings(this.settings.keyBindings)
    this.keyboard.setVoiceKeyCodes(this.settings.voiceKeyCodes)
    this.mpRoom?.voice.setConfig(this.settings.voiceVolume, this.settings.voiceDeafened)
    if (!opts?.skipMicSwitch && this.settings.voiceDeviceId !== prevVoiceDeviceId) {
      void this.mpRoom?.voice.switchMicDevice(this.settings.voiceDeviceId || null)
    }
    this.mouse.setMode(this.settings.controlMode)
    this.mouse.setSensitivity(this.settings.mouseSensitivity)
    this.gyro.setConfig(
      this.settings.gyroEnabled,
      this.settings.gyroSensitivity,
      this.settings.gyroInvertedPitch,
      this.settings.gyroInvertedYaw
    )
    this.syncTouchConfig()
    this.syncCaptureState()
  }

  syncTouchConfig(): void {
    const touchEnabled = this.env.shouldShowTouchControls(this.settings.touchControlsMode)
    this.touch.setConfig({
      enabled: touchEnabled,
      handedness: this.settings.touchHandedness,
      sensitivity: this.settings.touchSensitivity,
      deadzone: this.settings.touchDeadzone,
      gyroEnabled: this.settings.gyroEnabled,
      gyroPermission: this.gyro.permissionState
    })
  }

  syncCaptureState(): void {
    const inSpFlight = !this.mpUi && this.campaign.phase === 'playing' && !this.ui.hasOpenModal
    const inMpFlight =
      this.mpUi?.view === 'flight' && this.mpSession !== null && !this.ui.hasOpenModal
    const inFlight = inSpFlight || inMpFlight
    const inGameplayCanvas =
      inSpFlight ||
      (!this.mpUi && this.campaign.phase === 'paused') ||
      (this.mpSession !== null && this.mpUi !== null)
    const touchEnabled = this.env.shouldShowTouchControls(this.settings.touchControlsMode)

    this.renderer.setMenuFullViewport(!inGameplayCanvas)
    this.keyboard.setFlightActive(inFlight)
    this.mouse.setFlightActive(inFlight && !touchEnabled)
    this.touch.setFlightState(inFlight, inMpFlight, Boolean(this.mpSession?.world.spectator))
    this.touch.setVoiceState(this.mpRoom?.voice.getView().micStatus ?? 'off')
    this.mobile.setFlightActive(inFlight)
    this.audio.setPaused(!this.mpUi && this.campaign.phase === 'paused')
    this.ui.setPointerLockBanner(
      inFlight &&
        !touchEnabled &&
        this.settings.controlMode !== 'keyboard' &&
        !this.mouse.isLocked
    )
  }

  toggleMultiplayerMic(): void {
    if (!this.mpRoom) return
    const status = this.mpRoom.voice.getView().micStatus
    if (status === 'off' || status === 'error') {
      this.mouse.exitLock()
    }
    void this.mpRoom.voice.toggleMic()
  }

  openMultiplayerSetup(prefill?: InviteParams, initialError?: string): void {
    this.loop.setMultiplayerSession(null)
    this.mpSession = null
    this.hiddenSinceMs = null
    this.mpRoom?.leave()
    this.mpRoom = null
    this.campaign.abandonToTitle()
    const hasSavedRoom = this.settings.lastRoomName.length > 0
    const cryptoOk = this.env.canUseWebCrypto()
    const draftRoom =
      prefill?.room || (hasSavedRoom ? this.settings.lastRoomName : this.env.generateRoomName())
    const draftPassword = prefill
      ? (prefill.password ?? '')
      : hasSavedRoom
        ? this.settings.lastRoomPassword
        : cryptoOk
          ? this.env.generateRoomPassword()
          : ''
    const draftPrivateTopic = Boolean(
      cryptoOk &&
        draftPassword.trim().length > 0 &&
        (prefill
          ? Boolean(prefill.privateTopic)
          : hasSavedRoom
            ? this.settings.lastPrivateTopic
            : false)
    )
    this.mpUi = {
      view: 'lobby',
      snapshot: null,
      connecting: false,
      error: initialError ?? null,
      inviteUrl: '',
      draftRoom,
      draftPassword,
      draftPrivateTopic
    }
    this.syncCaptureState()
    this.ui.render()
  }

  async joinMultiplayerRoom(invite: InviteParams, noticeOverride?: string): Promise<void> {
    if (!isValidRoomName(invite.room)) {
      if (this.mpUi) {
        this.mpUi.error = 'Room name must be 1–64 letters, numbers, hyphens, or underscores.'
        this.ui.render()
      }
      return
    }

    // Tear down any previous room and clear stale away timer
    this.loop.setMultiplayerSession(null)
    this.mpSession = null
    this.hiddenSinceMs = null
    this.mpRoom?.leave()
    this.mpRoom = null

    const hasInviteTurn = Boolean(invite.turnUrl)
    const effectiveTurnUrl =
      invite.mode === 'tab'
        ? undefined
        : invite.turnUrl || this.settings.turnBrokerUrl || undefined
    const effectiveTurnKey = !effectiveTurnUrl
      ? undefined
      : hasInviteTurn && invite.turnUrl !== this.settings.turnBrokerUrl
        ? invite.turnKey || undefined
        : invite.turnKey || this.settings.turnAccessKey || undefined

    const rawWsUrl =
      invite.mode === 'tab' ? undefined : invite.wsUrl || this.settings.wsRelayUrl || undefined
    const validWsUrl = rawWsUrl ? (validateWsRelayUrl(rawWsUrl) ?? undefined) : undefined
    const cleanPassword = invite.password?.trim().slice(0, 64) || undefined
    const effectivePrivateTopic = Boolean(
      invite.privateTopic &&
        cleanPassword &&
        invite.mode !== 'tab' &&
        this.env.canUseWebCrypto()
    )

    const normalizedInvite: InviteParams = {
      room: invite.room,
      mode: invite.mode,
      ...(cleanPassword ? { password: cleanPassword } : {}),
      ...(effectivePrivateTopic ? { privateTopic: true } : {}),
      ...(validWsUrl ? { wsUrl: validWsUrl } : {}),
      ...(effectiveTurnUrl ? { turnUrl: effectiveTurnUrl } : {}),
      ...(effectiveTurnKey ? { turnKey: effectiveTurnKey } : {})
    }

    this.mpUi = {
      view: 'lobby',
      snapshot: null,
      connecting: true,
      error: noticeOverride ?? null,
      inviteUrl: buildInviteUrl(this.env.getLocationHref(), normalizedInvite),
      draftRoom: normalizedInvite.room,
      draftPassword: normalizedInvite.password ?? '',
      draftPrivateTopic: effectivePrivateTopic
    }
    this.syncCaptureState()
    this.ui.render()

    const room = this.env.createRoom(normalizedInvite, this.settings.playerName || 'Pilot', {
      volume: this.settings.voiceVolume,
      deafened: this.settings.voiceDeafened,
      deviceId: this.settings.voiceDeviceId || null
    })
    this.mpRoom = room
    let lastMicStatus = room.voice.getView().micStatus

    room.onUpdate = () => {
      if (this.mpRoom !== room || !this.mpUi) return
      const snap = room.getUiSnapshot()
      this.mpUi.snapshot = snap
      this.mpUi.inviteUrl = buildInviteUrl(this.env.getLocationHref(), room.invite)
      this.touch.setVoiceState(snap.voice.micStatus)
      if (this.mpUi.view === 'name_entry' && !this.ui.hasOpenModal) {
        if (!this.ui.updateMpNameEntryScores(snap)) {
          this.ui.render()
        }
      } else if (this.mpUi.view === 'lobby' && !this.ui.hasOpenModal) {
        if (!this.env.isEditingOverlayInput() && !this.ui.updateMpPeersUi(snap)) {
          this.ui.requestRenderOrDefer()
        }
      } else if (this.mpUi.view === 'flight_menu' && !this.ui.hasOpenModal) {
        if (!this.ui.updateMpFlightMenuUi(snap)) {
          this.ui.requestRenderOrDefer()
        }
      }
    }

    room.voice.onUpdate = () => {
      if (this.mpRoom !== room || !this.mpUi) return
      const snap = room.getUiSnapshot()
      this.mpUi.snapshot = snap
      const nextMicStatus = snap.voice.micStatus
      this.touch.setVoiceState(nextMicStatus)
      if ((lastMicStatus === 'off' || lastMicStatus === 'requesting') && nextMicStatus === 'live') {
        void this.ui.refreshAudioInputDevices()
      }
      lastMicStatus = nextMicStatus
      if (!this.ui.hasOpenModal) {
        this.ui.updateMpVoiceUi(snap)
      }
    }

    room.voice.onDeviceSync = (deviceId) => {
      if (this.mpRoom !== room) return
      const nextId = deviceId ?? ''
      if (this.settings.voiceDeviceId !== nextId) {
        this.applySettings({ ...this.settings, voiceDeviceId: nextId }, { skipMicSwitch: true })
      }
      this.ui.syncMicSelectValue(nextId)
    }

    room.onSlotEvicted = () => {
      if (this.mpRoom !== room || !this.mpUi) return
      this.loop.setMultiplayerSession(null)
      this.mpSession = null
      this.mpUi.view = 'lobby'
      this.mpUi.snapshot = room.getUiSnapshot()
      this.syncCaptureState()
      this.ui.render()
    }

    room.onSlotReclaimed = () => {
      if (this.mpRoom !== room || !this.mpUi) return
      this.mpUi.view = 'name_entry'
      this.mpUi.snapshot = room.getUiSnapshot()
      this.syncCaptureState()
      this.ui.render()
    }

    try {
      await room.connect(effectiveTurnUrl, effectiveTurnKey, rawWsUrl)
      if (this.mpRoom !== room || !this.mpUi) {
        room.leave()
        return
      }
      this.mpUi.connecting = false
      this.mpUi.snapshot = room.getUiSnapshot()
      this.mpUi.inviteUrl = buildInviteUrl(this.env.getLocationHref(), room.invite)
      // Remember last connected room/password/privateTopic for subsequent visits
      if (
        this.settings.lastRoomName !== normalizedInvite.room ||
        this.settings.lastRoomPassword !== (normalizedInvite.password ?? '') ||
        this.settings.lastPrivateTopic !== effectivePrivateTopic
      ) {
        this.settings = {
          ...this.settings,
          lastRoomName: normalizedInvite.room,
          lastRoomPassword: normalizedInvite.password ?? '',
          lastPrivateTopic: effectivePrivateTopic
        }
        this.env.saveSettings(this.settings)
      }
      this.env.replaceHash(new URL(this.mpUi.inviteUrl).hash)
      this.ui.render()
    } catch (err) {
      const isCurrent = this.mpRoom === room
      room.leave()
      if (!isCurrent) return
      this.mpRoom = null
      if (this.mpUi) {
        this.mpUi.connecting = false
        this.mpUi.snapshot = null
        this.mpUi.error = err instanceof Error ? err.message : 'Failed to connect to room.'
        this.ui.render()
      }
    }
  }

  enterMultiplayerFlight(): void {
    if (!this.mpRoom || !this.mpUi) return
    const isPlayer = this.mpRoom.role === 'player' && this.mpRoom.slot >= 0
    const isSpectator = this.mpRoom.role === 'spectator'
    if (!isPlayer && !isSpectator) return

    this.audio.unlock()
    this.audio.playEffect(4, 32)
    const world = createMultiplayerWorld(
      this.mpRoom.selfPeerId,
      isPlayer ? this.mpRoom.slot : -1,
      isSpectator,
      this.settings.playerName || 'Pilot'
    )
    const getMenuOpen = (): boolean => this.mpUi?.view === 'flight_menu'
    this.mpSession = {
      room: this.mpRoom,
      world,
      rng: new BorlandLcgRng((this.env.now() & 0x7fffffff) >>> 0),
      prevWorld: null,
      lastFlash: null,
      get menuOpen(): boolean {
        return getMenuOpen()
      }
    }
    this.mpUi.view = 'flight'
    this.loop.setMultiplayerSession(this.mpSession)
    this.syncCaptureState()
    this.ui.render()
    this.requestFlightPointerLock()
  }

  returnToMultiplayerLobby(): void {
    this.loop.setMultiplayerSession(null)
    this.mpSession = null
    if (this.mpRoom) {
      this.mpRoom.releaseToLobby()
      if (this.mpUi) {
        this.mpUi.view = 'lobby'
        this.mpUi.snapshot = this.mpRoom.getUiSnapshot()
      }
    }
    this.syncCaptureState()
    this.ui.render()
  }

  leaveMultiplayerRoom(): void {
    this.loop.setMultiplayerSession(null)
    this.mpSession = null
    this.mpRoom?.leave()
    this.mpRoom = null
    this.mpUi = null
    this.hiddenSinceMs = null
    this.env.replaceHash(null)
    this.syncCaptureState()
    this.ui.render()
  }

  handleMenuKey(code: string): boolean {
    return this.ui.handleMenuKey(code)
  }

  handlePauseKey(): boolean {
    if (this.ui.hasOpenModal) return false
    if (this.mpSession && this.mpUi) {
      if (this.mpUi.view === 'flight') {
        return this.openMpFlightMenu()
      }
      if (this.mpUi.view === 'flight_menu') {
        return this.resumeMpFlight()
      }
      return false
    }

    if (this.campaign.phase === 'playing') {
      this.pauseSpFlight()
      return true
    }
    if (this.campaign.phase === 'paused') {
      this.resumeSpFlight()
      return true
    }
    return false
  }

  handleEscapeKey(): void {
    if (this.ui.hasOpenModal) {
      this.ui.closeModal()
      this.syncCaptureState()
      return
    }
    if (this.mpSession && this.mpUi) {
      if (this.mpUi.view === 'flight') {
        this.openMpFlightMenu()
      } else if (this.mpUi.view === 'flight_menu') {
        this.resumeMpFlight()
      }
      return
    }
    if (this.mpUi) {
      if (this.mpUi.view === 'name_entry') {
        this.releaseMpSlotToLobby()
      } else if (this.mpUi.view === 'lobby') {
        this.leaveMultiplayerRoom()
      }
      return
    }
    if (this.ui.handleMenuEscape()) return
    if (this.campaign.phase === 'playing') {
      this.pauseSpFlight()
    } else if (this.campaign.phase === 'paused') {
      this.resumeSpFlight()
    }
  }

  handleConfirmKey(): boolean {
    if (this.ui.hasOpenModal) {
      if (this.ui.closeRetroModalOnEnter()) {
        this.syncCaptureState()
        return true
      }
      return false
    }

    // Multiplayer respawn on Enter when dead & countdown elapsed
    if (
      this.mpSession &&
      this.mpUi?.view === 'flight' &&
      !this.mpSession.world.spectator &&
      this.mpSession.world.player.shields <= 0 &&
      this.mpSession.world.player.deathCountdown <= 0
    ) {
      respawnMultiplayerPlayer(this.mpSession.world)
      this.audio.playEffect(4, 32)
      return true
    }

    if (this.env.isMenuUtilityFocused()) {
      return false
    }

    if (this.ui.handleMenuConfirm()) {
      return true
    }

    if (this.mpUi) return false

    if (this.campaign.phase === 'level_intro') {
      this.beginSpFlight()
      return true
    }
    if (this.campaign.phase === 'level_complete') {
      this.advanceSpLevel()
      return true
    }
    if (
      this.campaign.phase === 'playing' &&
      this.campaign.world &&
      this.campaign.world.player.shields <= 0
    ) {
      const next = this.campaign.confirmAfterDeath()
      if (next !== null) {
        this.audio.playEffect(4, 32)
        this.syncCaptureState()
        this.ui.render()
        return true
      }
    }
    return false
  }

  handleVoiceToggleKey(): boolean {
    if (!this.mpRoom || this.ui.hasOpenModal) return false
    this.audio.unlock()
    this.toggleMultiplayerMic()
    return true
  }

  handlePointerLockChange(): void {
    this.syncCaptureState()
  }

  handlePointerUnlockDuringFlight(): void {
    if (this.mpSession && this.mpUi?.view === 'flight') {
      this.openMpFlightMenu()
      return
    }
    if (!this.mpUi && this.campaign.phase === 'playing') {
      this.pauseSpFlight()
    }
  }

  handleContextLostChange(lost: boolean): void {
    this.ui.setContextLostBanner(lost)
  }

  handleGyroPermissionChange(): void {
    this.syncTouchConfig()
    if (this.ui.hasOpenModal) this.ui.render()
  }

  handleLoopPhaseChange(): void {
    this.syncCaptureState()
    this.ui.render()
  }

  handleVisibilityChange(hidden: boolean): void {
    if (hidden) {
      this.audio.setPaused(true)
      if (this.mpRoom) {
        this.hiddenSinceMs = this.env.now()
        this.mpRoom.setAway(true)
      } else if (this.campaign.phase === 'playing') {
        this.pauseSpFlight()
      }
      return
    }

    this.syncCaptureState()
    if (this.settings.soundEnabled && !this.audio.isRunning()) {
      this.audio.unlock()
    }
    if (this.mpRoom && this.hiddenSinceMs !== null) {
      const elapsed = this.env.now() - this.hiddenSinceMs
      this.hiddenSinceMs = null
      if (elapsed > AWAY_RECONNECT_THRESHOLD_MS) {
        this.reconnectToLobby(
          'Returned after >5s away. Reconnected cleanly — please re-claim a ship.'
        )
      } else {
        this.mpRoom.setAway(false)
      }
    }
  }

  handlePageShow(persisted: boolean): void {
    if (!persisted) return
    this.hiddenSinceMs = null
    this.env.clearReloadState()
    if (this.mpRoom) {
      this.reconnectToLobby(
        'Page restored from browser cache. Reconnected cleanly — please re-claim a ship.'
      )
    }
  }

  /**
   * Preserves Meshpost 0.6.0 instant F5 ghost-session eviction & ship reclaim:
   * NEVER calls mpRoom.leave() on pagehide.
   */
  handlePageHide(persisted: boolean): void {
    if (persisted) {
      this.mpRoom?.voice.stopMic()
    } else {
      this.mpRoom?.saveReloadStateOnPageHide()
    }
  }

  handleUserGesture(): void {
    if (this.settings.soundEnabled && !this.audio.isRunning()) {
      this.audio.unlock()
    }
  }

  private requestFlightPointerLock(): void {
    if (
      this.settings.controlMode !== 'keyboard' &&
      !this.env.shouldShowTouchControls(this.settings.touchControlsMode)
    ) {
      this.mouse.requestLock()
    }
  }

  private beginSpFlight(): void {
    this.audio.unlock()
    this.audio.playEffect(4, this.campaign.world?.player.shields ?? 32)
    this.campaign.beginFlight()
    this.loop.resetAccumulator()
    this.syncCaptureState()
    this.ui.render()
    this.requestFlightPointerLock()
  }

  private pauseSpFlight(): void {
    this.campaign.pause()
    this.syncCaptureState()
    this.ui.render()
  }

  private resumeSpFlight(): void {
    this.audio.unlock()
    this.campaign.resume()
    this.loop.resetAccumulator()
    this.syncCaptureState()
    this.ui.render()
    this.requestFlightPointerLock()
  }

  private advanceSpLevel(): void {
    this.audio.unlock()
    this.audio.playEffect(4, this.campaign.world?.player.shields ?? 32)
    this.campaign.advanceToNextLevel(this.settings.graphicsMode === 'lines')
    this.syncCaptureState()
    this.ui.render()
  }

  private openMpFlightMenu(): boolean {
    if (!this.mpSession || !this.mpUi || this.mpUi.view !== 'flight') return false
    this.mpUi.view = 'flight_menu'
    this.syncCaptureState()
    this.ui.render()
    return true
  }

  private resumeMpFlight(): boolean {
    if (!this.mpSession || !this.mpUi || this.mpUi.view !== 'flight_menu') return false
    this.audio.unlock()
    this.mpUi.view = 'flight'
    this.syncCaptureState()
    this.ui.render()
    this.requestFlightPointerLock()
    return true
  }

  private releaseMpSlotToLobby(): void {
    if (!this.mpRoom || !this.mpUi) return
    this.mpRoom.releaseToLobby()
    this.mpUi.view = 'lobby'
    this.mpUi.snapshot = this.mpRoom.getUiSnapshot()
    this.syncCaptureState()
    this.ui.render()
  }

  private reconnectToLobby(reason: string): void {
    if (!this.mpRoom) return
    const invite = { ...this.mpRoom.invite }
    void this.joinMultiplayerRoom(invite, reason)
  }

  private buildUiCallbacks(): UiCallbacks {
    return {
      onSelectSinglePlayer: () => {
        this.audio.unlock()
        this.audio.playEffect(4, 32)
        this.campaign.enterBriefing()
        this.syncCaptureState()
        this.ui.render()
      },
      onBriefingContinue: () => {
        this.audio.unlock()
        this.audio.playEffect(4, 32)
        this.campaign.enterLevelSelect()
        this.syncCaptureState()
        this.ui.render()
      },
      onBackFromBriefing: () => {
        this.campaign.abandonToTitle()
        this.syncCaptureState()
        this.ui.render()
      },
      onBackFromLevelSelect: () => {
        this.campaign.enterBriefing()
        this.syncCaptureState()
        this.ui.render()
      },
      onBackFromLevelIntro: () => {
        this.campaign.backFromLevelIntro()
        this.syncCaptureState()
        this.ui.render()
      },
      onStartGame: (startLevel) => {
        this.audio.unlock()
        this.audio.playEffect(4, 32)
        this.campaign.startNewGame(startLevel, this.settings.graphicsMode === 'lines')
        this.syncCaptureState()
        this.ui.render()
      },
      onOpenMultiplayer: () => {
        this.audio.unlock()
        this.audio.playEffect(4, 32)
        this.openMultiplayerSetup()
      },
      onBeginFlight: () => {
        this.beginSpFlight()
      },
      onResume: () => {
        this.resumeSpFlight()
      },
      onAbandon: () => {
        this.campaign.abandonToTitle()
        this.syncCaptureState()
        this.ui.render()
      },
      onNextLevel: () => {
        this.advanceSpLevel()
      },
      onSubmitHighScore: (initials) => {
        this.campaign.submitHighScore(initials)
        this.env.saveHighScores(this.campaign.highScores)
        this.syncCaptureState()
        this.ui.render()
      },
      onUpdateSettings: (next) => {
        const wasSoundEnabled = this.settings.soundEnabled
        this.applySettings(next)
        if (!wasSoundEnabled && next.soundEnabled && !this.audio.isRunning()) {
          this.audio.unlock()
        }
      },
      onMpDraftChange: (patch: MultiplayerDraftPatch) => {
        if (!this.mpUi) return
        if (patch.draftRoom !== undefined) this.mpUi.draftRoom = patch.draftRoom
        if (patch.draftPassword !== undefined) this.mpUi.draftPassword = patch.draftPassword
        if (patch.draftPrivateTopic !== undefined) {
          this.mpUi.draftPrivateTopic = patch.draftPrivateTopic
        }
      },
      onMpJoinRoom: (roomName, password, privateTopic) => {
        this.audio.unlock()
        void this.joinMultiplayerRoom({
          room: roomName,
          mode: 'mqtt',
          ...(password ? { password } : {}),
          ...(password && privateTopic ? { privateTopic: true } : {})
        })
      },
      onMpLeaveRoom: () => {
        this.leaveMultiplayerRoom()
      },
      onMpSetPlayerName: (name) => {
        const clean = name.trim().slice(0, 16) || 'Pilot'
        this.applySettings({ ...this.settings, playerName: clean })
        this.mpRoom?.setPlayerName(clean)
      },
      onMpClaimSlot: (slot) => {
        this.audio.unlock()
        if (!this.mpRoom || !this.mpUi) return
        if (this.mpRoom.claimSlot(slot)) {
          this.audio.playEffect(4, 32)
          this.mpUi.view = 'name_entry'
          this.mpUi.snapshot = this.mpRoom.getUiSnapshot()
          this.syncCaptureState()
          this.ui.render()
        }
      },
      onMpReleaseToLobby: () => {
        this.releaseMpSlotToLobby()
      },
      onMpStartSpectating: () => {
        this.audio.unlock()
        this.mpRoom?.startSpectating()
      },
      onMpEnterFlight: () => {
        this.enterMultiplayerFlight()
      },
      onMpResumeFlight: () => {
        this.resumeMpFlight()
      },
      onMpReturnToLobby: () => {
        this.returnToMultiplayerLobby()
      },
      onMpToggleMic: () => {
        this.audio.unlock()
        this.toggleMultiplayerMic()
      },
      onMpStopMic: () => {
        this.mpRoom?.voice.stopMic()
      },
      onMpUnlockVoice: () => {
        this.audio.unlock()
        this.mpRoom?.voice.unlockPlayback()
      },
      onMpSetPeerMuted: (peerId, muted) => {
        this.mpRoom?.voice.setPeerMuted(peerId, muted)
      },
      onMpSetPeerVolume: (peerId, volume) => {
        this.mpRoom?.voice.setPeerVolume(peerId, volume)
      },
      onMpSwitchMicDevice: (deviceId) => {
        this.applySettings({ ...this.settings, voiceDeviceId: deviceId })
      },
      onMpPingPeer: (peerId) => {
        return this.mpRoom ? this.mpRoom.pingPeer(peerId) : Promise.resolve(null)
      },
      onRegeneratePilotIdentity: async () => {
        await this.env.regeneratePilotIdentity()
      },
      onRequestGyroPermission: () => {
        void this.gyro.requestPermission()
      },
      getGyroPermissionState: () => {
        return this.gyro.permissionState
      }
    }
  }
}
