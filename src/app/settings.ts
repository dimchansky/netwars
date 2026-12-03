/**
 * Persisted user settings in localStorage (safe fallback if storage is unavailable).
 */

import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../input/keyboard'
import type { ControlMode } from '../input/mouse'
import type { GraphicsMode } from '../render/meshes'
import type { FramingMode } from '../render/renderer'

export interface UserSettings {
  controlMode: ControlMode
  mouseSensitivity: number
  soundEnabled: boolean
  soundVolume: number
  graphicsMode: GraphicsMode
  framingMode: FramingMode
  keyBindings: KeyBindings
  playerName: string
  turnBrokerUrl: string
  turnAccessKey: string
}

const STORAGE_KEY = 'netwars.settings.v1'

export function defaultSettings(): UserSettings {
  return {
    controlMode: 'keyboard',
    mouseSensitivity: 1.0,
    soundEnabled: true,
    soundVolume: 0.8,
    graphicsMode: 'polygons',
    framingMode: 'widescreen',
    keyBindings: structuredClone(DEFAULT_KEY_BINDINGS),
    playerName: 'Pilot',
    turnBrokerUrl: '',
    turnAccessKey: ''
  }
}

export function loadSettings(): UserSettings {
  const defaults = defaultSettings()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<UserSettings>
    return {
      controlMode:
        parsed.controlMode === 'mouse_normal' || parsed.controlMode === 'mouse_reversed'
          ? parsed.controlMode
          : 'keyboard',
      mouseSensitivity:
        typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)
          ? Math.max(0.2, Math.min(3.0, parsed.mouseSensitivity))
          : defaults.mouseSensitivity,
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      soundVolume:
        typeof parsed.soundVolume === 'number' && Number.isFinite(parsed.soundVolume)
          ? Math.max(0, Math.min(1, parsed.soundVolume))
          : defaults.soundVolume,
      graphicsMode: parsed.graphicsMode === 'lines' ? 'lines' : 'polygons',
      framingMode: parsed.framingMode === '4:3' ? '4:3' : 'widescreen',
      keyBindings: parsed.keyBindings
        ? { ...defaults.keyBindings, ...parsed.keyBindings }
        : defaults.keyBindings,
      playerName:
        typeof parsed.playerName === 'string' && parsed.playerName.trim().length > 0
          ? parsed.playerName.trim().slice(0, 16)
          : defaults.playerName,
      turnBrokerUrl: typeof parsed.turnBrokerUrl === 'string' ? parsed.turnBrokerUrl.trim() : '',
      turnAccessKey: typeof parsed.turnAccessKey === 'string' ? parsed.turnAccessKey.trim() : ''
    }
  } catch {
    return defaults
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore restricted storage errors
  }
}
