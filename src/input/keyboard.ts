/**
 * Layout-independent keyboard input handler with NetWars latch semantics (ch11-input.html).
 *
 * - Uses event.code so keyboard layouts do not matter.
 * - Continuous actions (steer, throttle, fire) track `held` + `latched`.
 * - Edge-triggered actions (missile, zoom_in, zoom_out) latch ONCE per physical press
 *   (!e.repeat, matching DOS KEY(scan) = 0 in control.c) so holding never double-fires.
 * - Only calls preventDefault() while flight capture is active (or when a screen transition
 *   callback handles the key), so High Score initials & Settings inputs work cleanly.
 */

import type { FrameKeyMap, KeyName } from '../core/types'

export type KeyBindings = Record<KeyName, string[]>
export type BindableAction = KeyName | 'voice'

export const DEFAULT_VOICE_KEY_CODES: readonly string[] = ['KeyC']

export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  shift: ['ShiftLeft', 'ShiftRight', 'KeyE'],
  ctrl: ['ControlLeft', 'ControlRight', 'KeyQ'],
  fire: ['Space'],
  missile: ['Enter', 'KeyF'],
  zoom_in: ['NumpadAdd', 'Equal'],
  zoom_out: ['NumpadSubtract', 'Minus']
}

export const PAUSE_CODES = new Set(['F2', 'KeyP'])

export interface RemapResult {
  bindings: KeyBindings
  clearedFrom: { action: KeyName; becameUnbound: boolean }[]
}

/**
 * Assign `code` as the sole binding of `target` and remove `code` from all other actions
 * so two actions can never share the same physical key.
 */
export function remapKeyBinding(current: KeyBindings, target: KeyName, code: string): RemapResult {
  const bindings = cloneBindings(current)
  const clearedFrom: { action: KeyName; becameUnbound: boolean }[] = []
  for (const key of Object.keys(bindings) as KeyName[]) {
    if (key === target) continue
    const prev = bindings[key]
    if (prev.includes(code)) {
      const next = prev.filter((c) => c !== code)
      bindings[key] = next
      clearedFrom.push({ action: key, becameUnbound: next.length === 0 })
    }
  }
  bindings[target] = [code]
  return { bindings, clearedFrom }
}

export interface RemapAllResult {
  keyBindings: KeyBindings
  voiceKeyCodes: string[]
  clearedFrom: { action: BindableAction; becameUnbound: boolean }[]
}

/**
 * Assign `code` as the sole binding of `target` (any flight action or `'voice'`) and remove
 * `code` from all other flight actions and `voiceKeyCodes` so no two actions share a key.
 */
export function remapAllBindings(
  current: KeyBindings,
  currentVoice: readonly string[],
  target: BindableAction,
  code: string
): RemapAllResult {
  const keyBindings = cloneBindings(current)
  let voiceKeyCodes = [...currentVoice]
  const clearedFrom: { action: BindableAction; becameUnbound: boolean }[] = []

  for (const key of Object.keys(keyBindings) as KeyName[]) {
    if (key === target) continue
    const prev = keyBindings[key]
    if (prev.includes(code)) {
      const next = prev.filter((c) => c !== code)
      keyBindings[key] = next
      clearedFrom.push({ action: key, becameUnbound: next.length === 0 })
    }
  }

  if (target !== 'voice' && voiceKeyCodes.includes(code)) {
    voiceKeyCodes = voiceKeyCodes.filter((c) => c !== code)
    clearedFrom.push({ action: 'voice', becameUnbound: voiceKeyCodes.length === 0 })
  }

  if (target === 'voice') {
    voiceKeyCodes = [code]
  } else {
    keyBindings[target] = [code]
  }

  return { keyBindings, voiceKeyCodes, clearedFrom }
}

/** Actions that trigger once per physical keydown (not repeated every frame while held). */
const EDGE_ACTIONS = new Set<KeyName>(['missile', 'zoom_in', 'zoom_out'])

export interface KeyEventLike {
  code: string
  repeat?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  target?: EventTarget | null
  preventDefault: () => void
}

const MENU_NAV_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyW',
  'KeyS',
  'KeyA',
  'KeyD',
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Numpad1',
  'Numpad2',
  'Numpad3',
  'Numpad4',
  'Numpad5',
  'Numpad6',
  'Numpad7',
  'Numpad8'
])

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean }
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable === true
  )
}

export class KeyboardInput {
  private bindings: KeyBindings
  private codeToAction = new Map<string, KeyName>()
  private voiceKeyCodes = new Set<string>(DEFAULT_VOICE_KEY_CODES)
  private readonly heldCodes = new Map<KeyName, Set<string>>()
  private readonly latched = new Set<KeyName>()
  private flightActive = false

  /** Return true if pause/resume was handled (prevents default). */
  onPauseKey: (() => boolean) | null = null
  onEscapeKey: (() => void) | null = null
  /** Return true if a screen transition consumed Enter (prevents leaking into flight missile). */
  onConfirmKey: (() => boolean) | null = null
  /** Return true if a menu screen consumed a navigation/shortcut key (only when !flightActive). */
  onMenuKey: ((code: string) => boolean) | null = null
  /** Return true if the voice mic toggle key was handled (prevents default). */
  onVoiceToggleKey: (() => boolean) | null = null

  private readonly handleKeyDown: (e: KeyboardEvent) => void
  private readonly handleKeyUp: (e: KeyboardEvent) => void
  private readonly handleBlur: () => void
  private readonly handleVisibility: () => void

  constructor(bindings: KeyBindings = DEFAULT_KEY_BINDINGS) {
    this.bindings = cloneBindings(bindings)
    this.rebuildMap()

    this.handleKeyDown = (e: KeyboardEvent) => this.onKeyDown(e)
    this.handleKeyUp = (e: KeyboardEvent) => this.onKeyUp(e)
    this.handleBlur = () => this.clearHeld()
    this.handleVisibility = () => {
      if (document.hidden) this.clearHeld()
    }
  }

  attach(target: Window = window, doc: Document = document): void {
    target.addEventListener('keydown', this.handleKeyDown)
    target.addEventListener('keyup', this.handleKeyUp)
    target.addEventListener('blur', this.handleBlur)
    doc.addEventListener('visibilitychange', this.handleVisibility)
  }

  detach(target: Window = window, doc: Document = document): void {
    target.removeEventListener('keydown', this.handleKeyDown)
    target.removeEventListener('keyup', this.handleKeyUp)
    target.removeEventListener('blur', this.handleBlur)
    doc.removeEventListener('visibilitychange', this.handleVisibility)
  }

  setFlightActive(active: boolean): void {
    this.flightActive = active
    if (!active) {
      this.clearAll()
    }
  }

  setBindings(bindings: KeyBindings): void {
    this.bindings = cloneBindings(bindings)
    this.rebuildMap()
    this.heldCodes.clear()
  }

  getBindings(): KeyBindings {
    return cloneBindings(this.bindings)
  }

  setVoiceKeyCodes(codes: readonly string[]): void {
    this.voiceKeyCodes = new Set(codes)
  }

  /** Directly process a keydown event (exported for unit testing without DOM). */
  onKeyDown(e: KeyEventLike): void {
    if (e.code === 'Escape') {
      if (this.flightActive) e.preventDefault()
      if (!e.repeat) this.onEscapeKey?.()
      return
    }

    if (PAUSE_CODES.has(e.code) && !isEditableTarget(e.target)) {
      if (!e.repeat && this.onPauseKey?.()) {
        e.preventDefault()
        return
      }
      if (this.flightActive) {
        e.preventDefault()
        return
      }
    }

    if (e.code === 'Enter' && !e.repeat && !isEditableTarget(e.target)) {
      if (this.onConfirmKey?.()) {
        e.preventDefault()
        return
      }
    }

    if (
      e.code === 'F1' &&
      !e.repeat &&
      !this.flightActive &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      if (this.onMenuKey?.('F1')) {
        e.preventDefault()
        return
      }
    }

    if (
      !this.flightActive &&
      !isEditableTarget(e.target) &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      MENU_NAV_CODES.has(e.code)
    ) {
      if (this.onMenuKey?.(e.code)) {
        e.preventDefault()
        return
      }
    }

    if (
      !e.repeat &&
      !isEditableTarget(e.target) &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      this.voiceKeyCodes.has(e.code)
    ) {
      if (this.onVoiceToggleKey?.()) {
        e.preventDefault()
        return
      }
    }

    const action = this.codeToAction.get(e.code)
    if (!action) return

    if (this.flightActive) {
      e.preventDefault()
      if (EDGE_ACTIONS.has(action)) {
        if (!e.repeat) {
          this.latched.add(action)
        }
      } else {
        let codes = this.heldCodes.get(action)
        if (!codes) {
          codes = new Set<string>()
          this.heldCodes.set(action, codes)
        }
        codes.add(e.code)
        this.latched.add(action)
      }
    }
  }

  /** Directly process a keyup event. */
  onKeyUp(e: { code: string }): void {
    for (const [action, codes] of this.heldCodes.entries()) {
      if (codes.delete(e.code) && codes.size === 0) {
        this.heldCodes.delete(action)
      }
    }
  }

  /** Consume latched keys for one simulation step and build FrameKeyMap. */
  consumeFrameKeys(): FrameKeyMap {
    const map: FrameKeyMap = {}
    for (const [action, codes] of this.heldCodes.entries()) {
      if (codes.size > 0) {
        map[action] = 'held'
      }
    }
    for (const action of this.latched) {
      if (!map[action]) {
        map[action] = 'tapped'
      }
    }
    this.latched.clear()
    return map
  }

  clearHeld(): void {
    this.heldCodes.clear()
  }

  clearAll(): void {
    this.heldCodes.clear()
    this.latched.clear()
  }

  private rebuildMap(): void {
    this.codeToAction.clear()
    for (const [action, codes] of Object.entries(this.bindings) as [KeyName, string[]][]) {
      for (const code of codes) {
        this.codeToAction.set(code, action)
      }
    }
  }
}

function cloneBindings(b: KeyBindings): KeyBindings {
  const out = {} as KeyBindings
  for (const [k, v] of Object.entries(b) as [KeyName, string[]][]) {
    out[k] = [...v]
  }
  return out
}
