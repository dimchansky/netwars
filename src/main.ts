import './ui/styles.css'

import {
  loadHighScores,
  saveHighScores,
  SinglePlayerCampaign
} from './app/campaign'
import { GameLoop, type MultiplayerLoopSession } from './app/loop'
import { MobileErgonomics, shouldShowTouchControls } from './app/mobile'
import { loadSettings, saveSettings, type UserSettings } from './app/settings'
import { RetroAudioBackend } from './audio/retro'
import {
  createMultiplayerWorld,
  respawnMultiplayerPlayer
} from './core/multiplayer'
import { BorlandLcgRng } from './core/rng'
import { CockpitHud } from './hud/hud'
import { GyroInput } from './input/gyro'
import { KeyboardInput } from './input/keyboard'
import { MouseInput } from './input/mouse'
import { TouchControls } from './input/touch'
import {
  loadOrCreatePilotIdentity,
  regeneratePilotIdentity
} from './net/identity'
import {
  buildInviteUrl,
  canUseWebCrypto,
  generateRoomName,
  generateRoomPassword,
  isValidRoomName,
  parseInviteHash,
  validateWsRelayUrl,
  type InviteParams
} from './net/invite'
import { clearReloadState } from './net/reclaim'
import { NetWarsRoom } from './net/room'
import { GameRenderer } from './render/renderer'
import { GameUi, type MultiplayerUiState } from './ui/screens'

const root = document.getElementById('app')
if (!root) {
  throw new Error('Missing #app mount container')
}

let settings = loadSettings()
const campaign = new SinglePlayerCampaign(undefined, loadHighScores())
const renderer = new GameRenderer(root)
const hud = new CockpitHud(root)
const audio = new RetroAudioBackend()
const keyboard = new KeyboardInput(settings.keyBindings)
const mouse = new MouseInput()
const gyro = new GyroInput()
const mobile = new MobileErgonomics(root)
const touch = new TouchControls(root, {
  onMenuTap() {
    keyboard.onEscapeKey?.()
  },
  onDeathConfirmTap() {
    keyboard.onConfirmKey?.()
  },
  onGyroActivateTap() {
    void gyro.requestPermission()
  },
  onGyroCalibrateTap() {
    gyro.calibrate()
  },
  onMicTap() {
    toggleMultiplayerMic()
  }
})

function toggleMultiplayerMic(): void {
  if (!mpRoom) return
  const status = mpRoom.voice.getView().micStatus
  if (status === 'off' || status === 'error') {
    mouse.exitLock()
  }
  void mpRoom.voice.toggleMic()
}

gyro.onPermissionChange = () => {
  syncTouchConfig()
  if (ui.hasOpenModal) ui.render()
}

let mpRoom: NetWarsRoom | null = null
let mpSession: MultiplayerLoopSession | null = null
let mpUi: MultiplayerUiState | null = null
let hiddenSinceMs: number | null = null

function syncTouchConfig(): void {
  const touchEnabled = shouldShowTouchControls(settings.touchControlsMode)
  touch.setConfig({
    enabled: touchEnabled,
    handedness: settings.touchHandedness,
    sensitivity: settings.touchSensitivity,
    deadzone: settings.touchDeadzone,
    gyroEnabled: settings.gyroEnabled,
    gyroPermission: gyro.permissionState
  })
}

function applySettings(next: UserSettings, opts?: { skipMicSwitch?: boolean }): void {
  const prevVoiceDeviceId = settings.voiceDeviceId
  settings = next
  saveSettings(settings)
  renderer.setGraphicsMode(settings.graphicsMode)
  renderer.setFramingMode(settings.framingMode)
  audio.setEnabled(settings.soundEnabled)
  audio.setVolume(settings.soundVolume)
  keyboard.setBindings(settings.keyBindings)
  keyboard.setVoiceKeyCodes(settings.voiceKeyCodes)
  mpRoom?.voice.setConfig(settings.voiceVolume, settings.voiceDeafened)
  if (!opts?.skipMicSwitch && settings.voiceDeviceId !== prevVoiceDeviceId) {
    void mpRoom?.voice.switchMicDevice(settings.voiceDeviceId || null)
  }
  mouse.setMode(settings.controlMode)
  mouse.setSensitivity(settings.mouseSensitivity)
  gyro.setConfig(
    settings.gyroEnabled,
    settings.gyroSensitivity,
    settings.gyroInvertedPitch,
    settings.gyroInvertedYaw
  )
  syncTouchConfig()
  syncCaptureState()
}

function syncCaptureState(): void {
  const inSpFlight = !mpUi && campaign.phase === 'playing' && !ui.hasOpenModal
  const inMpFlight = mpUi?.view === 'flight' && mpSession !== null && !ui.hasOpenModal
  const inFlight = inSpFlight || inMpFlight
  const inGameplayCanvas =
    inSpFlight || (!mpUi && campaign.phase === 'paused') || (mpSession !== null && mpUi !== null)
  const touchEnabled = shouldShowTouchControls(settings.touchControlsMode)

  renderer.setMenuFullViewport(!inGameplayCanvas)
  keyboard.setFlightActive(inFlight)
  mouse.setFlightActive(inFlight && !touchEnabled)
  touch.setFlightState(inFlight, inMpFlight, Boolean(mpSession?.world.spectator))
  touch.setVoiceState(mpRoom?.voice.getView().micStatus ?? 'off')
  mobile.setFlightActive(inFlight)
  audio.setPaused(!mpUi && campaign.phase === 'paused')
  ui.setPointerLockBanner(
    inFlight && !touchEnabled && settings.controlMode !== 'keyboard' && !mouse.isLocked
  )
}

function openMultiplayerSetup(prefill?: InviteParams, initialError?: string): void {
  campaign.abandonToTitle()
  const hasSavedRoom = settings.lastRoomName.length > 0
  const draftRoom = prefill?.room || (hasSavedRoom ? settings.lastRoomName : generateRoomName())
  const draftPassword = prefill
    ? (prefill.password ?? '')
    : hasSavedRoom
      ? settings.lastRoomPassword
      : canUseWebCrypto()
        ? generateRoomPassword()
        : ''
  const draftPrivateTopic = Boolean(
    canUseWebCrypto() &&
      draftPassword.trim().length > 0 &&
      (prefill ? Boolean(prefill.privateTopic) : hasSavedRoom ? settings.lastPrivateTopic : false)
  )
  mpUi = {
    view: 'lobby',
    snapshot: null,
    connecting: false,
    error: initialError ?? null,
    inviteUrl: '',
    draftRoom,
    draftPassword,
    draftPrivateTopic
  }
  syncCaptureState()
  ui.render()
}

async function joinMultiplayerRoom(invite: InviteParams, noticeOverride?: string): Promise<void> {
  if (!isValidRoomName(invite.room)) {
    if (mpUi) {
      mpUi.error = 'Room name must be 1–64 letters, numbers, hyphens, or underscores.'
      ui.render()
    }
    return
  }

  // Tear down any previous room
  loop.setMultiplayerSession(null)
  mpSession = null
  mpRoom?.leave()
  mpRoom = null

  const hasInviteTurn = Boolean(invite.turnUrl)
  const effectiveTurnUrl =
    invite.mode === 'tab' ? undefined : invite.turnUrl || settings.turnBrokerUrl || undefined
  const effectiveTurnKey = !effectiveTurnUrl
    ? undefined
    : hasInviteTurn && invite.turnUrl !== settings.turnBrokerUrl
      ? invite.turnKey || undefined
      : invite.turnKey || settings.turnAccessKey || undefined

  const rawWsUrl =
    invite.mode === 'tab' ? undefined : invite.wsUrl || settings.wsRelayUrl || undefined
  const validWsUrl = rawWsUrl ? (validateWsRelayUrl(rawWsUrl) ?? undefined) : undefined
  const cleanPassword = invite.password?.trim().slice(0, 64) || undefined
  const effectivePrivateTopic = Boolean(
    invite.privateTopic && cleanPassword && invite.mode !== 'tab' && canUseWebCrypto()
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

  mpUi = {
    view: 'lobby',
    snapshot: null,
    connecting: true,
    error: noticeOverride ?? null,
    inviteUrl: buildInviteUrl(window.location.href, normalizedInvite),
    draftRoom: normalizedInvite.room,
    draftPassword: normalizedInvite.password ?? '',
    draftPrivateTopic: effectivePrivateTopic
  }
  syncCaptureState()
  ui.render()

  const room = new NetWarsRoom(normalizedInvite, settings.playerName || 'Pilot', {
    volume: settings.voiceVolume,
    deafened: settings.voiceDeafened,
    deviceId: settings.voiceDeviceId || null
  })
  mpRoom = room
  let lastMicStatus = room.voice.getView().micStatus

  room.onUpdate = () => {
    if (mpRoom !== room || !mpUi) return
    const snap = room.getUiSnapshot()
    mpUi.snapshot = snap
    mpUi.inviteUrl = buildInviteUrl(window.location.href, room.invite)
    touch.setVoiceState(snap.voice.micStatus)
    if (mpUi.view === 'name_entry' && !ui.hasOpenModal) {
      if (!ui.updateMpNameEntryScores(snap)) {
        ui.render()
      }
    } else if (mpUi.view === 'lobby' && !ui.hasOpenModal) {
      const active = document.activeElement
      const editingInput =
        active instanceof HTMLInputElement &&
        (active.type === 'text' || active.type === 'password' || active.type === 'url') &&
        active.closest('.nw-overlay-root') !== null
      if (!editingInput && !ui.updateMpPeersUi(snap)) {
        ui.requestRenderOrDefer()
      }
    } else if (mpUi.view === 'flight_menu' && !ui.hasOpenModal) {
      if (!ui.updateMpFlightMenuUi(snap)) {
        ui.requestRenderOrDefer()
      }
    }
  }

  room.voice.onUpdate = () => {
    if (mpRoom !== room || !mpUi) return
    const snap = room.getUiSnapshot()
    mpUi.snapshot = snap
    const nextMicStatus = snap.voice.micStatus
    touch.setVoiceState(nextMicStatus)
    if ((lastMicStatus === 'off' || lastMicStatus === 'requesting') && nextMicStatus === 'live') {
      void ui.refreshAudioInputDevices()
    }
    lastMicStatus = nextMicStatus
    if (!ui.hasOpenModal) {
      ui.updateMpVoiceUi(snap)
    }
  }

  room.voice.onDeviceSync = (deviceId) => {
    if (mpRoom !== room) return
    const nextId = deviceId ?? ''
    if (settings.voiceDeviceId !== nextId) {
      applySettings({ ...settings, voiceDeviceId: nextId }, { skipMicSwitch: true })
    }
    ui.syncMicSelectValue(nextId)
  }

  room.onSlotEvicted = () => {
    if (mpRoom !== room || !mpUi) return
    loop.setMultiplayerSession(null)
    mpSession = null
    mpUi.view = 'lobby'
    mpUi.snapshot = room.getUiSnapshot()
    syncCaptureState()
    ui.render()
  }

  room.onSlotReclaimed = () => {
    if (mpRoom !== room || !mpUi) return
    mpUi.view = 'name_entry'
    mpUi.snapshot = room.getUiSnapshot()
    syncCaptureState()
    ui.render()
  }

  try {
    await room.connect(effectiveTurnUrl, effectiveTurnKey, rawWsUrl)
    if (mpRoom !== room || !mpUi) {
      room.leave()
      return
    }
    mpUi.connecting = false
    mpUi.snapshot = room.getUiSnapshot()
    mpUi.inviteUrl = buildInviteUrl(window.location.href, room.invite)
    // Remember last connected room/password/privateTopic for subsequent visits
    if (
      settings.lastRoomName !== normalizedInvite.room ||
      settings.lastRoomPassword !== (normalizedInvite.password ?? '') ||
      settings.lastPrivateTopic !== effectivePrivateTopic
    ) {
      settings = {
        ...settings,
        lastRoomName: normalizedInvite.room,
        lastRoomPassword: normalizedInvite.password ?? '',
        lastPrivateTopic: effectivePrivateTopic
      }
      saveSettings(settings)
    }
    window.history.replaceState(null, '', new URL(mpUi.inviteUrl).hash)
    ui.render()
  } catch (err) {
    if (mpRoom === room) {
      room.leave()
      mpRoom = null
    }
    if (mpUi) {
      mpUi.connecting = false
      mpUi.snapshot = null
      mpUi.error = err instanceof Error ? err.message : 'Failed to connect to room.'
      ui.render()
    }
  }
}

function enterMultiplayerFlight(): void {
  if (!mpRoom || !mpUi) return
  const isPlayer = mpRoom.role === 'player' && mpRoom.slot >= 0
  const isSpectator = mpRoom.role === 'spectator'
  if (!isPlayer && !isSpectator) return

  audio.unlock()
  audio.playEffect(4, 32)
  const world = createMultiplayerWorld(
    mpRoom.selfPeerId,
    isPlayer ? mpRoom.slot : -1,
    isSpectator,
    settings.playerName || 'Pilot'
  )
  mpRoom.attachWorld(world)
  mpSession = {
    room: mpRoom,
    world,
    rng: new BorlandLcgRng((Date.now() & 0x7fffffff) >>> 0),
    prevWorld: null,
    lastFlash: null,
    menuOpen: false
  }
  mpUi.view = 'flight'
  loop.setMultiplayerSession(mpSession)
  syncCaptureState()
  ui.render()
  if (settings.controlMode !== 'keyboard') {
    mouse.requestLock()
  }
}

function returnToMultiplayerLobby(): void {
  clearReloadState()
  loop.setMultiplayerSession(null)
  mpSession = null
  if (mpRoom) {
    mpRoom.releaseToLobby()
    if (mpUi) {
      mpUi.view = 'lobby'
      mpUi.snapshot = mpRoom.getUiSnapshot()
    }
  }
  syncCaptureState()
  ui.render()
}

function leaveMultiplayerRoom(): void {
  clearReloadState()
  loop.setMultiplayerSession(null)
  mpSession = null
  mpRoom?.leave()
  mpRoom = null
  mpUi = null
  hiddenSinceMs = null
  if (window.location.hash.includes('c=') || window.location.hash.includes('room=')) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }
  syncCaptureState()
  ui.render()
}

function reconnectToLobby(reason: string): void {
  clearReloadState()
  if (!mpRoom) return
  const invite = { ...mpRoom.invite }
  void joinMultiplayerRoom(invite, reason)
}

const ui = new GameUi(
  root,
  campaign,
  () => settings,
  () => mpUi,
  {
    onSelectSinglePlayer() {
      audio.unlock()
      audio.playEffect(4, 32)
      campaign.enterBriefing()
      syncCaptureState()
      ui.render()
    },
    onBriefingContinue() {
      audio.unlock()
      audio.playEffect(4, 32)
      campaign.enterLevelSelect()
      syncCaptureState()
      ui.render()
    },
    onBackFromBriefing() {
      campaign.abandonToTitle()
      syncCaptureState()
      ui.render()
    },
    onBackFromLevelSelect() {
      campaign.enterBriefing()
      syncCaptureState()
      ui.render()
    },
    onBackFromLevelIntro() {
      campaign.backFromLevelIntro()
      syncCaptureState()
      ui.render()
    },
    onStartGame(startLevel) {
      audio.unlock()
      audio.playEffect(4, 32)
      campaign.startNewGame(startLevel, settings.graphicsMode === 'lines')
      syncCaptureState()
      ui.render()
    },
    onOpenMultiplayer() {
      audio.unlock()
      audio.playEffect(4, 32)
      openMultiplayerSetup()
    },
    onBeginFlight() {
      audio.unlock()
      audio.playEffect(4, campaign.world?.player.shields ?? 32)
      campaign.beginFlight()
      loop.resetAccumulator()
      syncCaptureState()
      ui.render()
      if (settings.controlMode !== 'keyboard') {
        mouse.requestLock()
      }
    },
    onResume() {
      audio.unlock()
      campaign.resume()
      loop.resetAccumulator()
      syncCaptureState()
      ui.render()
      if (settings.controlMode !== 'keyboard') {
        mouse.requestLock()
      }
    },
    onAbandon() {
      campaign.abandonToTitle()
      syncCaptureState()
      ui.render()
    },
    onNextLevel() {
      audio.unlock()
      audio.playEffect(4, campaign.world?.player.shields ?? 32)
      campaign.advanceToNextLevel(settings.graphicsMode === 'lines')
      syncCaptureState()
      ui.render()
    },
    onSubmitHighScore(initials) {
      campaign.submitHighScore(initials)
      saveHighScores(campaign.highScores)
      syncCaptureState()
      ui.render()
    },
    onUpdateSettings(next) {
      const wasSoundEnabled = settings.soundEnabled
      applySettings(next)
      if (!wasSoundEnabled && next.soundEnabled && !audio.isRunning()) {
        audio.unlock()
      }
    },
    onMpJoinRoom(roomName: string, password: string, privateTopic: boolean) {
      audio.unlock()
      void joinMultiplayerRoom({
        room: roomName,
        mode: 'mqtt',
        ...(password ? { password } : {}),
        ...(password && privateTopic ? { privateTopic: true } : {})
      })
    },
    onMpLeaveRoom() {
      leaveMultiplayerRoom()
    },
    onMpSetPlayerName(name: string) {
      const clean = name.trim().slice(0, 16) || 'Pilot'
      applySettings({ ...settings, playerName: clean })
      mpRoom?.setPlayerName(clean)
    },
    onMpClaimSlot(slot: number) {
      audio.unlock()
      if (!mpRoom || !mpUi) return
      if (mpRoom.claimSlot(slot)) {
        audio.playEffect(4, 32)
        mpUi.view = 'name_entry'
        mpUi.snapshot = mpRoom.getUiSnapshot()
        syncCaptureState()
        ui.render()
      }
    },
    onMpReleaseToLobby() {
      clearReloadState()
      if (!mpRoom || !mpUi) return
      mpRoom.releaseToLobby()
      mpUi.view = 'lobby'
      mpUi.snapshot = mpRoom.getUiSnapshot()
      syncCaptureState()
      ui.render()
    },
    onMpStartSpectating() {
      audio.unlock()
      mpRoom?.startSpectating()
    },
    onMpEnterFlight() {
      enterMultiplayerFlight()
    },
    onMpResumeFlight() {
      if (!mpSession || !mpUi) return
      audio.unlock()
      mpSession.menuOpen = false
      mpUi.view = 'flight'
      syncCaptureState()
      ui.render()
      if (settings.controlMode !== 'keyboard') {
        mouse.requestLock()
      }
    },
    onMpReturnToLobby() {
      returnToMultiplayerLobby()
    },
    onMpToggleMic() {
      audio.unlock()
      toggleMultiplayerMic()
    },
    onMpStopMic() {
      mpRoom?.voice.stopMic()
    },
    onMpUnlockVoice() {
      audio.unlock()
      mpRoom?.voice.unlockPlayback()
    },
    onMpSetPeerMuted(peerId: string, muted: boolean) {
      mpRoom?.voice.setPeerMuted(peerId, muted)
    },
    onMpSetPeerVolume(peerId: string, volume: number) {
      mpRoom?.voice.setPeerVolume(peerId, volume)
    },
    onMpSwitchMicDevice(deviceId: string) {
      applySettings({ ...settings, voiceDeviceId: deviceId })
    },
    onMpPingPeer(peerId: string) {
      return mpRoom ? mpRoom.pingPeer(peerId) : Promise.resolve(null)
    },
    async onRegeneratePilotIdentity() {
      await regeneratePilotIdentity()
    },
    onRequestGyroPermission() {
      void gyro.requestPermission()
    },
    getGyroPermissionState() {
      return gyro.permissionState
    }
  }
)

const loop = new GameLoop(
  campaign,
  renderer,
  hud,
  audio,
  keyboard,
  mouse,
  touch,
  gyro,
  () => settings,
  () => {
    syncCaptureState()
    ui.render()
  },
  () => ui.getMenuRenderState()
)

keyboard.onMenuKey = (code) => {
  return ui.handleMenuKey(code)
}

keyboard.onPauseKey = () => {
  if (ui.hasOpenModal) return false
  if (mpSession && mpUi) {
    if (mpUi.view === 'flight') {
      mpSession.menuOpen = true
      mpUi.view = 'flight_menu'
      syncCaptureState()
      ui.render()
      return true
    }
    if (mpUi.view === 'flight_menu') {
      mpSession.menuOpen = false
      mpUi.view = 'flight'
      syncCaptureState()
      ui.render()
      if (settings.controlMode !== 'keyboard') {
        mouse.requestLock()
      }
      return true
    }
    return false
  }

  if (campaign.phase === 'playing') {
    campaign.pause()
    syncCaptureState()
    ui.render()
    return true
  }
  if (campaign.phase === 'paused') {
    campaign.resume()
    loop.resetAccumulator()
    syncCaptureState()
    ui.render()
    if (settings.controlMode !== 'keyboard') {
      mouse.requestLock()
    }
    return true
  }
  return false
}

keyboard.onEscapeKey = () => {
  if (ui.hasOpenModal) {
    ui.closeModal()
    syncCaptureState()
    return
  }
  if (mpSession && mpUi) {
    if (mpUi.view === 'flight') {
      mpSession.menuOpen = true
      mpUi.view = 'flight_menu'
      syncCaptureState()
      ui.render()
    } else if (mpUi.view === 'flight_menu') {
      mpSession.menuOpen = false
      mpUi.view = 'flight'
      syncCaptureState()
      ui.render()
    }
    return
  }
  if (mpUi) {
    if (mpUi.view === 'name_entry') {
      clearReloadState()
      if (mpRoom) {
        mpRoom.releaseToLobby()
        mpUi.view = 'lobby'
        mpUi.snapshot = mpRoom.getUiSnapshot()
        syncCaptureState()
        ui.render()
      }
    } else if (mpUi.view === 'lobby') {
      leaveMultiplayerRoom()
    }
    return
  }
  if (ui.handleMenuEscape()) return
  if (campaign.phase === 'playing') {
    campaign.pause()
    syncCaptureState()
    ui.render()
  } else if (campaign.phase === 'paused') {
    campaign.resume()
    loop.resetAccumulator()
    syncCaptureState()
    ui.render()
  }
}

keyboard.onConfirmKey = () => {
  if (ui.hasOpenModal) {
    if (ui.closeRetroModalOnEnter()) {
      syncCaptureState()
      return true
    }
    return false
  }

  // Multiplayer respawn on Enter when dead & countdown elapsed
  if (
    mpSession &&
    mpUi?.view === 'flight' &&
    !mpSession.world.spectator &&
    mpSession.world.player.shields <= 0 &&
    mpSession.world.player.deathCountdown <= 0
  ) {
    respawnMultiplayerPlayer(mpSession.world)
    audio.playEffect(4, 32)
    return true
  }

  const activeEl = document.activeElement
  if (activeEl instanceof HTMLElement && activeEl.dataset.menuUtility === 'true') {
    return false
  }

  if (ui.handleMenuConfirm()) {
    return true
  }

  if (mpUi) return false

  if (campaign.phase === 'level_intro') {
    audio.unlock()
    audio.playEffect(4, campaign.world?.player.shields ?? 32)
    campaign.beginFlight()
    loop.resetAccumulator()
    syncCaptureState()
    ui.render()
    if (settings.controlMode !== 'keyboard') {
      mouse.requestLock()
    }
    return true
  }
  if (campaign.phase === 'level_complete') {
    audio.unlock()
    audio.playEffect(4, campaign.world?.player.shields ?? 32)
    campaign.advanceToNextLevel(settings.graphicsMode === 'lines')
    syncCaptureState()
    ui.render()
    return true
  }
  if (campaign.phase === 'playing' && campaign.world && campaign.world.player.shields <= 0) {
    const next = campaign.confirmAfterDeath()
    if (next !== null) {
      audio.playEffect(4, 32)
      syncCaptureState()
      ui.render()
      return true
    }
  }
  return false
}

keyboard.onVoiceToggleKey = () => {
  if (!mpRoom || ui.hasOpenModal) return false
  audio.unlock()
  toggleMultiplayerMic()
  return true
}

mouse.onPointerLockChange = () => {
  syncCaptureState()
}

renderer.onContextLostChange = (lost) => {
  ui.setContextLostBanner(lost)
}

mouse.onPointerUnlockDuringFlight = () => {
  if (mpSession && mpUi?.view === 'flight') {
    mpSession.menuOpen = true
    mpUi.view = 'flight_menu'
    syncCaptureState()
    ui.render()
    return
  }
  if (!mpUi && campaign.phase === 'playing') {
    campaign.pause()
    syncCaptureState()
    ui.render()
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    audio.setPaused(true)
    if (mpRoom) {
      hiddenSinceMs = Date.now()
      mpRoom.setAway(true)
    } else if (campaign.phase === 'playing') {
      campaign.pause()
      syncCaptureState()
      ui.render()
    }
  } else {
    syncCaptureState()
    if (settings.soundEnabled && !audio.isRunning()) {
      audio.unlock()
    }
    if (mpRoom && hiddenSinceMs !== null) {
      const elapsed = Date.now() - hiddenSinceMs
      hiddenSinceMs = null
      if (elapsed > 5000) {
        reconnectToLobby('Returned after >5s away. Reconnected cleanly — please re-claim a ship.')
      } else {
        mpRoom.setAway(false)
      }
    }
  }
})

window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    clearReloadState()
    if (mpRoom) {
      reconnectToLobby('Page restored from browser cache. Reconnected cleanly — please re-claim a ship.')
    }
  }
})

window.addEventListener('pagehide', (e) => {
  if (e.persisted) {
    mpRoom?.voice.stopMic()
  } else {
    mpRoom?.saveReloadStateOnPageHide()
  }
})

window.addEventListener('resize', () => {
  renderer.resize()
})
window.visualViewport?.addEventListener('resize', () => {
  renderer.resize()
})

// Unlock Web Audio PC-speaker synthesizer on user gestures (capture phase bypasses TouchControls stopPropagation)
const unlockAudioOnGesture = (): void => {
  if (settings.soundEnabled && !audio.isRunning()) {
    audio.unlock()
  }
}
const gestureUnlockOpts: AddEventListenerOptions = { capture: true, passive: true }
window.addEventListener('pointerdown', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('touchend', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('click', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('keydown', unlockAudioOnGesture, gestureUnlockOpts)

keyboard.attach()
mouse.attach(renderer.canvas)
applySettings(settings)
void loadOrCreatePilotIdentity().then(() => {
  if (ui.hasOpenModal) ui.render()
})

// Auto-join room if opened via an invite link (#room=...)
const parsedInvite = parseInviteHash(window.location.hash)
if (parsedInvite.invite) {
  void joinMultiplayerRoom(parsedInvite.invite)
} else {
  clearReloadState()
  if (parsedInvite.error) {
    openMultiplayerSetup(undefined, parsedInvite.error)
  } else {
    ui.render()
  }
}

loop.start()
