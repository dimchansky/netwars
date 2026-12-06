import './ui/styles.css'

import { loadHighScores, SinglePlayerCampaign } from './app/campaign'
import { GameLoop } from './app/loop'
import { MobileErgonomics } from './app/mobile'
import { AppSession } from './app/session'
import { loadSettings } from './app/settings'
import { RetroAudioBackend } from './audio/retro'
import { CockpitHud } from './hud/hud'
import { GyroInput } from './input/gyro'
import { KeyboardInput } from './input/keyboard'
import { MouseInput } from './input/mouse'
import { TouchControls } from './input/touch'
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
const keyboard = new KeyboardInput(initialSettings.keyBindings)
const mouse = new MouseInput()
const gyro = new GyroInput()
const mobile = new MobileErgonomics(root)

let session: AppSession | null = null

const touch = new TouchControls(root, {
  onMenuTap() {
    session?.handleEscapeKey()
  },
  onDeathConfirmTap() {
    session?.handleConfirmKey()
  },
  onGyroActivateTap() {
    void gyro.requestPermission()
  },
  onGyroCalibrateTap() {
    gyro.calibrate()
  },
  onMicTap() {
    session?.toggleMultiplayerMic()
  }
})

let gameUi: GameUi | null = null

session = new AppSession({
  campaign,
  initialSettings,
  renderer,
  audio,
  keyboard,
  mouse,
  gyro,
  touch,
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
      keyboard,
      mouse,
      touch,
      gyro,
      getSettings,
      onPhaseChange,
      () => gameUi?.getMenuRenderState() ?? { slots: [], showStars: false }
    )
})

const activeSession = session

gyro.onPermissionChange = () => activeSession.handleGyroPermissionChange()
keyboard.onMenuKey = (code) => activeSession.handleMenuKey(code)
keyboard.onPauseKey = () => activeSession.handlePauseKey()
keyboard.onEscapeKey = () => activeSession.handleEscapeKey()
keyboard.onConfirmKey = () => activeSession.handleConfirmKey()
keyboard.onVoiceToggleKey = () => activeSession.handleVoiceToggleKey()
mouse.onPointerLockChange = () => activeSession.handlePointerLockChange()
mouse.onPointerUnlockDuringFlight = () => activeSession.handlePointerUnlockDuringFlight()
renderer.onContextLostChange = (lost) => activeSession.handleContextLostChange(lost)

document.addEventListener('visibilitychange', () => {
  activeSession.handleVisibilityChange(document.hidden)
})

window.addEventListener('pageshow', (e) => {
  activeSession.handlePageShow(e.persisted)
})

window.addEventListener('pagehide', (e) => {
  activeSession.handlePageHide(e.persisted)
})

window.addEventListener('resize', () => {
  renderer.resize()
})
window.visualViewport?.addEventListener('resize', () => {
  renderer.resize()
})

// Unlock Web Audio PC-speaker synthesizer on user gestures (capture phase bypasses TouchControls stopPropagation)
const unlockAudioOnGesture = (): void => {
  activeSession.handleUserGesture()
}
const gestureUnlockOpts: AddEventListenerOptions = { capture: true, passive: true }
window.addEventListener('pointerdown', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('touchend', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('click', unlockAudioOnGesture, gestureUnlockOpts)
window.addEventListener('keydown', unlockAudioOnGesture, gestureUnlockOpts)

keyboard.attach()
mouse.attach(renderer.canvas)
activeSession.start()
