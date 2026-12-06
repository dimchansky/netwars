import './ui/styles.css'

import { loadHighScores, SinglePlayerCampaign } from './app/campaign'
import { GameLoop } from './app/loop'
import {
  isFullscreen,
  isFullscreenSupported,
  MobileErgonomics,
  toggleFullscreen
} from './app/mobile'
import { AppSession } from './app/session'
import { loadSettings } from './app/settings'
import { RetroAudioBackend } from './audio/retro'
import { CockpitHud } from './hud/hud'
import { FlightInput } from './input/flight-input'
import { GameRenderer } from './render/renderer'
import { GameUi } from './ui/screens'

const root = document.getElementById('app')
if (!root) {
  throw new Error('Missing #app mount container')
}

const initialSettings = loadSettings()
const campaign = new SinglePlayerCampaign(undefined, loadHighScores())
const renderer = new GameRenderer(root)
const hud = new CockpitHud(root)
const audio = new RetroAudioBackend()
const mobile = new MobileErgonomics(root)
const input = FlightInput.create(root, initialSettings.keyBindings, {
  fullscreen: {
    isSupported: isFullscreenSupported,
    isFullscreen,
    toggle: toggleFullscreen
  }
})

let gameUi: GameUi | null = null

const session = new AppSession({
  campaign,
  initialSettings,
  renderer,
  audio,
  input,
  mobile,
  ui: ({ getSettings, getMpState, callbacks }) => {
    gameUi = new GameUi(root, campaign, getSettings, getMpState, callbacks)
    return gameUi
  },
  loop: ({ getSettings, onPhaseChange }) =>
    new GameLoop(
      campaign,
      renderer,
      hud,
      audio,
      input,
      getSettings,
      onPhaseChange,
      () => gameUi?.getMenuRenderState() ?? { slots: [], showStars: false }
    )
})

input.bindCallbacks({
  onMenuKey: (code) => session.handleMenuKey(code),
  onPauseKey: () => session.handlePauseKey(),
  onEscapeKey: () => session.handleEscapeKey(),
  onConfirmKey: () => session.handleConfirmKey(),
  onVoiceToggleKey: () => session.handleVoiceToggleKey(),
  onPointerLockChange: () => session.handlePointerLockChange(),
  onPointerUnlockDuringFlight: () => session.handlePointerUnlockDuringFlight(),
  onGyroPermissionChange: () => session.handleGyroPermissionChange(),
  onMicTap: () => session.toggleMultiplayerMic()
})
renderer.onContextLostChange = (lost) => session.handleContextLostChange(lost)

document.addEventListener('visibilitychange', () => {
  session.handleVisibilityChange(document.hidden)
})

window.addEventListener('pageshow', (e) => {
  session.handlePageShow(e.persisted)
})

window.addEventListener('pagehide', (e) => {
  session.handlePageHide(e.persisted)
})

window.addEventListener('resize', () => {
  renderer.resize()
})
window.visualViewport?.addEventListener('resize', () => {
  renderer.resize()
})

// Unlock Web Audio PC-speaker synthesizer on user gestures (capture phase bypasses TouchControls stopPropagation)
const unlockAudioOnGesture = (): void => {
  session.handleUserGesture()
}
const gestureUnlockOpts: AddEventListenerOptions = { capture: true, passive: true }
window.addEventListener('pointerdown', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('touchend', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('click', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('keydown', unlockAudioOnGesture, gestureUnlockOpts)

input.attach(renderer.canvas)
session.start()
