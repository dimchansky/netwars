/**
 * Persisted user settings in localStorage (safe fallback if storage is unavailable).
 */

import { DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, type KeyBindings } from '../input/keyboard'
import type { KeyName } from '../core/types'
import type { ControlMode } from '../input/mouse'
import { isValidRoomName } from '../net/invite'
import type { GraphicsMode } from '../render/meshes'
import type { FramingMode } from '../render/renderer'
import { hasDesktopPointerLock } from './mobile'

export type TouchControlsMode = 'auto' | 'on' | 'off'
export type TouchHandedness = 'left_stick' | 'right_stick'

/** Default to Normal Mouse (Pointer Lock) on desktop browsers with Pointer Lock, else Keyboard. */
export function defaultControlMode(): ControlMode {
  return hasDesktopPointerLock() ? 'mouse_normal' : 'keyboard'
}

export interface UserSettings {
  controlMode: ControlMode
  mouseSensitivity: number
  soundEnabled: boolean
  soundVolume: number
  graphicsMode: GraphicsMode
  framingMode: FramingMode
  keyBindings: KeyBindings
  voiceKeyCodes: string[]
  voiceVolume: number
  voiceDeafened: boolean
  voiceDeviceId: string
  playerName: string
  wsRelayUrl: string
  turnBrokerUrl: string
  turnAccessKey: string
  /** Persisted multiplayer lobby room preferences. */
  lastRoomName: string
  lastRoomPassword: string
  lastPrivateTopic: boolean
  /** Mobile touch & gyroscope controls. */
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

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val)
    ? Math.max(min, Math.min(max, val))
    : fallback
}

export function normalizePlayerName(raw: unknown, fallback = 'Pilot'): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().slice(0, 16)
  return trimmed.length > 0 ? trimmed : fallback
}

function resolveLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function defaultSettings(): UserSettings {
  return {
    controlMode: defaultControlMode(),
    mouseSensitivity: 1.0,
    soundEnabled: true,
    soundVolume: 0.8,
    graphicsMode: 'polygons',
    framingMode: 'widescreen',
    keyBindings: structuredClone(DEFAULT_KEY_BINDINGS),
    voiceKeyCodes: [...DEFAULT_VOICE_KEY_CODES],
    voiceVolume: 1.0,
    voiceDeafened: false,
    voiceDeviceId: '',
    playerName: 'Pilot',
    wsRelayUrl: '',
    turnBrokerUrl: '',
    turnAccessKey: '',
    lastRoomName: '',
    lastRoomPassword: '',
    lastPrivateTopic: false,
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

function sanitizeAllKeyBindings(
  raw: unknown,
  rawVoice: unknown,
  defaults: KeyBindings,
  defaultVoice: readonly string[]
): { keyBindings: KeyBindings; voiceKeyCodes: string[] } {
  const src =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Partial<Record<KeyName, unknown>>)
      : null

  // Step 1: per-key fallback (preserving intentionally empty [] arrays)
  const merged = {} as KeyBindings
  for (const action of Object.keys(defaults) as KeyName[]) {
    const val = src?.[action]
    if (Array.isArray(val)) {
      merged[action] = val.filter((c): c is string => typeof c === 'string' && c.length > 0)
    } else {
      merged[action] = [...defaults[action]]
    }
  }
  const mergedVoice = Array.isArray(rawVoice)
    ? rawVoice.filter((c): c is string => typeof c === 'string' && c.length > 0)
    : [...defaultVoice]

  // Step 2: cross-action deduplication pass AFTER fallback (flight keys + voice toggle)
  const seen = new Set<string>()
  for (const action of Object.keys(defaults) as KeyName[]) {
    const unique: string[] = []
    for (const code of merged[action]) {
      if (!seen.has(code)) {
        seen.add(code)
        unique.push(code)
      }
    }
    merged[action] = unique
  }
  const uniqueVoice: string[] = []
  for (const code of mergedVoice) {
    if (!seen.has(code)) {
      seen.add(code)
      uniqueVoice.push(code)
    }
  }

  return { keyBindings: merged, voiceKeyCodes: uniqueVoice }
}

export function loadSettings(storage: Storage | null = resolveLocalStorage()): UserSettings {
  const defaults = defaultSettings()
  if (!storage) return defaults
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<UserSettings>
    const { keyBindings, voiceKeyCodes } = sanitizeAllKeyBindings(
      parsed.keyBindings,
      parsed.voiceKeyCodes,
      defaults.keyBindings,
      defaults.voiceKeyCodes
    )
    const lastRoomPassword =
      typeof parsed.lastRoomPassword === 'string' ? parsed.lastRoomPassword.trim().slice(0, 64) : ''
    return {
      controlMode:
        parsed.controlMode === 'keyboard' ||
        parsed.controlMode === 'mouse_normal' ||
        parsed.controlMode === 'mouse_reversed'
          ? parsed.controlMode
          : defaults.controlMode,
      mouseSensitivity: clampFinite(parsed.mouseSensitivity, 0.2, 3.0, defaults.mouseSensitivity),
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      soundVolume: clampFinite(parsed.soundVolume, 0, 1, defaults.soundVolume),
      graphicsMode: parsed.graphicsMode === 'lines' ? 'lines' : 'polygons',
      framingMode: parsed.framingMode === '4:3' ? '4:3' : 'widescreen',
      keyBindings,
      voiceKeyCodes,
      voiceVolume: clampFinite(parsed.voiceVolume, 0, 1, defaults.voiceVolume),
      voiceDeafened: typeof parsed.voiceDeafened === 'boolean' ? parsed.voiceDeafened : false,
      voiceDeviceId:
        typeof parsed.voiceDeviceId === 'string' ? parsed.voiceDeviceId.trim().slice(0, 256) : '',
      playerName: normalizePlayerName(parsed.playerName, defaults.playerName),
      wsRelayUrl:
        typeof parsed.wsRelayUrl === 'string' ? parsed.wsRelayUrl.trim().slice(0, 256) : '',
      turnBrokerUrl:
        typeof parsed.turnBrokerUrl === 'string' ? parsed.turnBrokerUrl.trim().slice(0, 256) : '',
      turnAccessKey:
        typeof parsed.turnAccessKey === 'string' ? parsed.turnAccessKey.trim().slice(0, 128) : '',
      lastRoomName:
        typeof parsed.lastRoomName === 'string' && isValidRoomName(parsed.lastRoomName.trim())
          ? parsed.lastRoomName.trim()
          : '',
      lastRoomPassword,
      lastPrivateTopic: Boolean(parsed.lastPrivateTopic === true && lastRoomPassword.length > 0),
      touchControlsMode:
        parsed.touchControlsMode === 'on' || parsed.touchControlsMode === 'off'
          ? parsed.touchControlsMode
          : 'auto',
      touchHandedness: parsed.touchHandedness === 'right_stick' ? 'right_stick' : 'left_stick',
      touchSensitivity: clampFinite(parsed.touchSensitivity, 0.4, 2.0, defaults.touchSensitivity),
      touchDeadzone: clampFinite(parsed.touchDeadzone, 0.05, 0.3, defaults.touchDeadzone),
      gyroEnabled: typeof parsed.gyroEnabled === 'boolean' ? parsed.gyroEnabled : false,
      gyroSensitivity: clampFinite(parsed.gyroSensitivity, 0.4, 2.0, defaults.gyroSensitivity),
      gyroInvertedPitch:
        typeof parsed.gyroInvertedPitch === 'boolean' ? parsed.gyroInvertedPitch : false,
      gyroInvertedYaw: typeof parsed.gyroInvertedYaw === 'boolean' ? parsed.gyroInvertedYaw : false
    }
  } catch {
    return defaults
  }
}

export function saveSettings(
  settings: UserSettings,
  storage: Storage | null = resolveLocalStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore restricted storage errors
  }
}
