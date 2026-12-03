import './ui/styles.css'

import {
  loadHighScores,
  saveHighScores,
  SinglePlayerCampaign
} from './app/campaign'
import { GameLoop } from './app/loop'
import { loadSettings, saveSettings, type UserSettings } from './app/settings'
import { RetroAudioBackend } from './audio/retro'
import { CockpitHud } from './hud/hud'
import { KeyboardInput } from './input/keyboard'
import { MouseInput } from './input/mouse'
import { GameRenderer } from './render/renderer'
import { GameUi } from './ui/screens'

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

function applySettings(next: UserSettings): void {
  settings = next
  saveSettings(settings)
  renderer.setGraphicsMode(settings.graphicsMode)
  renderer.setFramingMode(settings.framingMode)
  audio.setEnabled(settings.soundEnabled)
  audio.setVolume(settings.soundVolume)
  keyboard.setBindings(settings.keyBindings)
  mouse.setMode(settings.controlMode)
  mouse.setSensitivity(settings.mouseSensitivity)
  syncCaptureState()
}

function syncCaptureState(): void {
  const inFlight = campaign.phase === 'playing' && !ui.hasOpenModal
  keyboard.setFlightActive(inFlight)
  mouse.setFlightActive(inFlight)
  audio.setPaused(campaign.phase === 'paused')
  ui.setPointerLockBanner(inFlight && settings.controlMode !== 'keyboard' && !mouse.isLocked)
}

const ui = new GameUi(root, campaign, () => settings, {
  onStartGame(startLevel) {
    audio.unlock()
    audio.playEffect(4, 32)
    campaign.startNewGame(startLevel, settings.graphicsMode === 'lines')
    syncCaptureState()
    ui.render()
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
    applySettings(next)
  }
})

const loop = new GameLoop(
  campaign,
  renderer,
  hud,
  audio,
  keyboard,
  mouse,
  () => settings,
  () => {
    syncCaptureState()
    ui.render()
  }
)

keyboard.onPauseKey = () => {
  if (campaign.phase === 'playing' && !ui.hasOpenModal) {
    campaign.pause()
    syncCaptureState()
    ui.render()
    return true
  }
  if (campaign.phase === 'paused' && !ui.hasOpenModal) {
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
  if (ui.hasOpenModal) return false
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

mouse.onPointerLockChange = () => {
  syncCaptureState()
}

mouse.onPointerUnlockDuringFlight = () => {
  if (campaign.phase === 'playing') {
    campaign.pause()
    syncCaptureState()
    ui.render()
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && campaign.phase === 'playing') {
    campaign.pause()
    syncCaptureState()
    ui.render()
  }
})

window.addEventListener('resize', () => {
  renderer.resize()
})

// Unlock audio on first user gesture anywhere
const unlockOnce = (): void => {
  audio.unlock()
}
window.addEventListener('pointerdown', unlockOnce, { once: true })
window.addEventListener('keydown', unlockOnce, { once: true })

keyboard.attach()
mouse.attach(renderer.canvas)
applySettings(settings)
ui.render()
loop.start()
