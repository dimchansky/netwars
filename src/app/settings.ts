/**
 * Persisted user settings in localStorage (safe fallback if storage is unavailable).
 */

import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../input/keyboard'
import type { ControlMode } from '../input/mouse'
import { isValidRoomName, type SignalingMode } from '../net/invite'
import type { GraphicsMode } from '../render/meshes'
import type { FramingMode } from '../render/renderer'

export type TouchControlsMode = 'auto' | 'on' | 'off'
export type TouchHandedness = 'left_stick' | 'right_stick'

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
  // Phase 8: Persisted multiplayer lobby room preferences
  lastRoomName: string
  lastRoomPassword: string
  lastSignalingMode: SignalingMode
  // Phase 4: Mobile touch & gyroscope controls
  touchControlsMode: TouchControlsMode
  touchHandedness: TouchHandedness
  touchSensitivity: number
  touchDeadzone: number
  gyroEnabled: boolean
  gyroSensitivity: number
  gyroInvertedPitch: boolean
  gyroInvertedYaw: boolean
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
    turnAccessKey: '',
    lastRoomName: '',
    lastRoomPassword: '',
    lastSignalingMode: 'mqtt',
    touchControlsMode: 'auto',
    touchHandedness: 'left_stick',
    touchSensitivity: 1.0,
    touchDeadzone: 0.12,
    gyroEnabled: false,
    gyroSensitivity: 1.0,
    gyroInvertedPitch: false,
    gyroInvertedYaw: false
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
      turnAccessKey: typeof parsed.turnAccessKey === 'string' ? parsed.turnAccessKey.trim() : '',
      lastRoomName:
        typeof parsed.lastRoomName === 'string' && isValidRoomName(parsed.lastRoomName.trim())
          ? parsed.lastRoomName.trim()
          : '',
      lastRoomPassword:
        typeof parsed.lastRoomPassword === 'string'
          ? parsed.lastRoomPassword.trim().slice(0, 64)
          : '',
      lastSignalingMode: parsed.lastSignalingMode === 'tab' ? 'tab' : 'mqtt',
      touchControlsMode:
        parsed.touchControlsMode === 'on' || parsed.touchControlsMode === 'off'
          ? parsed.touchControlsMode
          : 'auto',
      touchHandedness:
        parsed.touchHandedness === 'right_stick' ? 'right_stick' : 'left_stick',
      touchSensitivity:
        typeof parsed.touchSensitivity === 'number' && Number.isFinite(parsed.touchSensitivity)
          ? Math.max(0.4, Math.min(2.0, parsed.touchSensitivity))
          : defaults.touchSensitivity,
      touchDeadzone:
        typeof parsed.touchDeadzone === 'number' && Number.isFinite(parsed.touchDeadzone)
          ? Math.max(0.05, Math.min(0.3, parsed.touchDeadzone))
          : defaults.touchDeadzone,
      gyroEnabled: typeof parsed.gyroEnabled === 'boolean' ? parsed.gyroEnabled : false,
      gyroSensitivity:
        typeof parsed.gyroSensitivity === 'number' && Number.isFinite(parsed.gyroSensitivity)
          ? Math.max(0.4, Math.min(2.0, parsed.gyroSensitivity))
          : defaults.gyroSensitivity,
      gyroInvertedPitch:
        typeof parsed.gyroInvertedPitch === 'boolean' ? parsed.gyroInvertedPitch : false,
      gyroInvertedYaw:
        typeof parsed.gyroInvertedYaw === 'boolean' ? parsed.gyroInvertedYaw : false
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
