/**
 * Multi-touch flight controls (virtual analog stick, throttle +/-, fire, missile/cloak,
 * radar zoom, menu, gyro calibrate/activate, and tap-to-continue/respawn prompt).
 *
 * Maps analog stick deflection into `MouseSteeringInput` centered at `(316, 171)` so
 * `src/core/` stays 100% untouched and desktop/mobile cross-play remains completely fair.
 */

import type { MouseSteeringInput } from '../core/player'
import type { FrameKeyMap, KeyName } from '../core/types'
import type { GyroPermissionState } from './gyro'
import { MOUSE_PARK_X, MOUSE_PARK_Y, normalizedStickToMouseInput } from './mouse'

export const TOUCH_PARK_X = MOUSE_PARK_X // 316
export const TOUCH_PARK_Y = MOUSE_PARK_Y // 171

export type TouchHandedness = 'left_stick' | 'right_stick'
export type TouchMicStatus = 'off' | 'requesting' | 'live' | 'muted' | 'error'
export type TouchMicStopReason = 'stopped' | 'ended' | null
export type DeathConfirmPromptMode = 'none' | 'continue' | 'respawn'

export interface TouchFullscreenPort {
  isSupported(): boolean
  isFullscreen(): boolean
  toggle(): void | Promise<void>
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

/**
 * Pure virtual-stick solver: converts pointer offset `(dx, dy)` relative to stick center
 * into `MouseSteeringInput` centered at `(316, 171)` (`pitchRate = 0, yawRate = 0`).
 */
export function computeStickSteering(
  dx: number,
  dy: number,
  radius: number,
  deadzone: number,
  sensitivity: number
): MouseSteeringInput {
  if (radius <= 0) {
    return { enabled: true, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y }
  }
  const dist = Math.hypot(dx, dy)
  const normDist = Math.min(1, dist / radius)
  const dz = clamp(deadzone, 0.01, 0.5)
  if (normDist <= dz) {
    return { enabled: true, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y }
  }

  const scaledMag = (normDist - dz) / (1 - dz)
  const dirX = dist > 0 ? dx / dist : 0
  const dirY = dist > 0 ? dy / dist : 0
  const nx = dirX * scaledMag
  const ny = dirY * scaledMag

  return normalizedStickToMouseInput(nx, ny, sensitivity)
}

/**
 * Merge two `FrameKeyMap`s with precedence `'held' > 'tapped' > undefined`.
 */
export function mergeFrameKeys(a: FrameKeyMap, b: FrameKeyMap): FrameKeyMap {
  const out: FrameKeyMap = { ...a }
  for (const key of Object.keys(b) as KeyName[]) {
    const bv = b[key]
    if (!bv) continue
    const av = out[key]
    if (av === 'held' || bv === 'held') {
      out[key] = 'held'
    } else {
      out[key] = 'tapped'
    }
  }
  return out
}

export interface TouchControlsCallbacks {
  onMenuTap(): void
  onDeathConfirmTap(): void
  onGyroActivateTap(): void
  onGyroCalibrateTap(): void
  onMicTap(): void
  fullscreen?: TouchFullscreenPort
}

const EDGE_TRIGGERED_TOUCH_KEYS = new Set<KeyName>(['missile', 'zoom_in', 'zoom_out'])

export class TouchControls {
  private readonly root: HTMLDivElement
  private readonly stickZone: HTMLDivElement
  private readonly stickBase: HTMLDivElement
  private readonly stickKnob: HTMLDivElement
  private readonly actionCluster: HTMLDivElement
  private readonly fireBtn: HTMLButtonElement
  private readonly missileBtn: HTMLButtonElement
  private readonly gyroBtn: HTMLButtonElement
  private readonly micBtn: HTMLButtonElement
  private readonly fsBtn: HTMLButtonElement | null
  private readonly deathPromptBtn: HTMLButtonElement
  private readonly keyButtons: HTMLButtonElement[] = []

  private enabled = false
  private flightActive = false
  private isMultiplayer = false
  private isSpectator = false
  private micStatus: TouchMicStatus = 'off'
  private micStopReason: TouchMicStopReason = null
  private sensitivity = 1.0
  private deadzone = 0.12
  private gyroEnabled = false
  private gyroPermission: GyroPermissionState = 'unsupported'
  private deathPromptMode: DeathConfirmPromptMode = 'none'

  // Stick pointer state
  private stickPointerId: number | null = null
  private stickDx = 0
  private stickDy = 0
  private stickRadius = 56
  private pendingNeutralPulse = false

  // Multi-touch button latches
  private readonly heldPointers = new Map<KeyName, Set<number>>()
  private readonly tappedKeys = new Set<KeyName>()

  private readonly handleWindowBlur = (): void => {
    this.resetAllInputs()
  }

  private readonly handleFullscreenChange = (): void => {
    if (this.fsBtn && this.callbacks.fullscreen) {
      this.fsBtn.textContent = this.callbacks.fullscreen.isFullscreen() ? 'EXIT FS' : 'FS'
    }
  }

  constructor(
    container: HTMLElement,
    private readonly callbacks: TouchControlsCallbacks
  ) {
    this.root = document.createElement('div')
    this.root.className = 'nw-touch-root'
    this.root.dataset.testid = 'touch-controls'
    this.root.style.display = 'none'

    // Top bar: Menu + Fullscreen (if supported) + Gyro/Calibrate
    const topBar = document.createElement('div')
    topBar.className = 'nw-touch-topbar'

    const menuBtn = this.makeSimpleButton('MENU', 'nw-touch-pill', 'touch-menu-btn', () => {
      this.callbacks.onMenuTap()
    })
    topBar.appendChild(menuBtn)

    const fullscreen = this.callbacks.fullscreen
    if (fullscreen?.isSupported()) {
      this.fsBtn = this.makeSimpleButton(
        fullscreen.isFullscreen() ? 'EXIT FS' : 'FS',
        'nw-touch-pill',
        'touch-fs-btn',
        () => {
          void fullscreen.toggle()
        }
      )
      topBar.appendChild(this.fsBtn)
    } else {
      this.fsBtn = null
    }

    this.gyroBtn = this.makeSimpleButton(
      'CAL',
      'nw-touch-pill nw-touch-pill-hi',
      'touch-gyro-btn',
      () => {
        if (this.gyroPermission === 'needs_gesture') {
          this.callbacks.onGyroActivateTap()
        } else {
          this.callbacks.onGyroCalibrateTap()
        }
      }
    )
    this.gyroBtn.style.display = 'none'
    topBar.appendChild(this.gyroBtn)

    this.micBtn = this.makeSimpleButton('MIC', 'nw-touch-pill', 'touch-mic-btn', () => {
      this.callbacks.onMicTap()
    })
    this.micBtn.style.display = 'none'
    topBar.appendChild(this.micBtn)
    this.root.appendChild(topBar)

    // Left/Right Stick Zone
    this.stickZone = document.createElement('div')
    this.stickZone.className = 'nw-touch-stick-zone'
    this.stickZone.dataset.testid = 'touch-stick-zone'

    this.stickBase = document.createElement('div')
    this.stickBase.className = 'nw-touch-stick-base'
    this.stickKnob = document.createElement('div')
    this.stickKnob.className = 'nw-touch-stick-knob'
    this.stickBase.appendChild(this.stickKnob)
    this.stickZone.appendChild(this.stickBase)
    this.bindStickEvents(this.stickZone)
    this.root.appendChild(this.stickZone)

    // Opposite Action Cluster (Throttle + Zoom + Fire + Missile/Cloak)
    this.actionCluster = document.createElement('div')
    this.actionCluster.className = 'nw-touch-actions'
    this.actionCluster.dataset.testid = 'touch-action-cluster'

    const subRow = document.createElement('div')
    subRow.className = 'nw-touch-subrow'
    subRow.appendChild(this.makeKeyButton('Z−', 'zoom_out', 'nw-touch-btn-sm', 'touch-zoom-out'))
    subRow.appendChild(this.makeKeyButton('Z+', 'zoom_in', 'nw-touch-btn-sm', 'touch-zoom-in'))
    this.actionCluster.appendChild(subRow)

    const throttleRow = document.createElement('div')
    throttleRow.className = 'nw-touch-subrow'
    throttleRow.appendChild(
      this.makeKeyButton('SPD −', 'ctrl', 'nw-touch-btn-sm', 'touch-throttle-down')
    )
    throttleRow.appendChild(
      this.makeKeyButton('SPD +', 'shift', 'nw-touch-btn-sm', 'touch-throttle-up')
    )
    this.actionCluster.appendChild(throttleRow)

    this.missileBtn = this.makeKeyButton(
      'MISSILE',
      'missile',
      'nw-touch-btn-secondary',
      'touch-missile-btn'
    )
    this.actionCluster.appendChild(this.missileBtn)

    this.fireBtn = this.makeKeyButton('FIRE', 'fire', 'nw-touch-btn-fire', 'touch-fire-btn')
    this.actionCluster.appendChild(this.fireBtn)

    this.root.appendChild(this.actionCluster)

    // Centered Tap-to-Continue / Tap-to-Respawn prompt (shown only when dead & countdown === 0)
    this.deathPromptBtn = this.makeSimpleButton(
      'TAP TO CONTINUE',
      'nw-touch-death-prompt',
      'touch-death-prompt',
      () => {
        this.callbacks.onDeathConfirmTap()
      }
    )
    this.deathPromptBtn.style.display = 'none'
    this.root.appendChild(this.deathPromptBtn)

    container.appendChild(this.root)
    window.addEventListener('blur', this.handleWindowBlur)
    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', this.handleFullscreenChange)
      document.addEventListener('webkitfullscreenchange', this.handleFullscreenChange)
    }
  }

  get isVisible(): boolean {
    return this.enabled && this.flightActive
  }

  setConfig(opts: {
    enabled: boolean
    handedness: TouchHandedness
    sensitivity: number
    deadzone: number
    gyroEnabled: boolean
    gyroPermission: GyroPermissionState
  }): void {
    this.enabled = opts.enabled
    this.sensitivity = opts.sensitivity
    this.deadzone = opts.deadzone
    this.gyroEnabled = opts.gyroEnabled
    this.gyroPermission = opts.gyroPermission
    this.root.classList.toggle('right-stick', opts.handedness === 'right_stick')
    this.syncDom()
  }

  setFlightState(active: boolean, isMultiplayer: boolean, isSpectator: boolean): void {
    const wasActive = this.flightActive
    this.flightActive = active
    this.isMultiplayer = isMultiplayer
    this.isSpectator = isSpectator
    if (wasActive && !active) {
      this.resetAllInputs()
      this.setDeathConfirmPrompt('none')
    }
    this.syncDom()
  }

  setVoiceState(status: TouchMicStatus, stopReason: TouchMicStopReason = null): void {
    this.micStatus = status
    this.micStopReason = stopReason
    this.syncMicButton()
  }

  /**
   * Measure actual horizontal space occupied by left/right touch clusters (including
   * safe-area insets on notched landscape phones), capped so the central HUD stays readable.
   */
  getHorizontalInsets(vw: number, vh: number): { insetLeft: number; insetRight: number } {
    if (!this.isVisible || vw <= (vh * 4) / 3) {
      return { insetLeft: 0, insetRight: 0 }
    }
    const maxInset = Math.min(200, Math.max(0, Math.round((vw - vh * 1.1) / 2)))
    const stickRect = this.stickZone.getBoundingClientRect()
    const actionRect = this.actionCluster.getBoundingClientRect()
    if (stickRect.width <= 0 || actionRect.width <= 0) {
      const fallback = Math.min(148, maxInset)
      return { insetLeft: fallback, insetRight: fallback }
    }
    const leftEdge = stickRect.left <= actionRect.left ? stickRect.right : actionRect.right
    const rightEdge =
      actionRect.right >= stickRect.right ? vw - actionRect.left : vw - stickRect.left
    return {
      insetLeft: Math.min(maxInset, Math.max(0, Math.ceil(leftEdge + 6))),
      insetRight: Math.min(maxInset, Math.max(0, Math.ceil(rightEdge + 6)))
    }
  }

  setDeathConfirmPrompt(mode: DeathConfirmPromptMode): void {
    if (this.deathPromptMode === mode) return
    this.deathPromptMode = mode
    if (mode === 'none') {
      this.deathPromptBtn.style.display = 'none'
    } else {
      this.deathPromptBtn.textContent = mode === 'respawn' ? 'TAP TO RESPAWN' : 'TAP TO CONTINUE'
      this.deathPromptBtn.style.display = 'block'
    }
  }

  /**
   * Consume touch steering for one simulation step.
   * Returns active stick deflection while held, a 1-step neutral pulse on release (crisp stop),
   * and `{ enabled: false }` otherwise so gyro/keyboard/mouse can steer freely.
   */
  consumeSteeringInput(): MouseSteeringInput {
    if (!this.enabled || !this.flightActive) {
      return { enabled: false, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y }
    }
    if (this.stickPointerId !== null) {
      return computeStickSteering(
        this.stickDx,
        this.stickDy,
        this.stickRadius,
        this.deadzone,
        this.sensitivity
      )
    }
    if (this.pendingNeutralPulse) {
      this.pendingNeutralPulse = false
      return { enabled: true, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y }
    }
    return { enabled: false, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y }
  }

  consumeFrameKeys(): FrameKeyMap {
    const out: FrameKeyMap = {}
    if (!this.enabled || !this.flightActive) {
      this.tappedKeys.clear()
      return out
    }
    for (const [key, pointers] of this.heldPointers.entries()) {
      if (pointers.size > 0 && !EDGE_TRIGGERED_TOUCH_KEYS.has(key)) {
        out[key] = 'held'
      }
    }
    for (const key of this.tappedKeys) {
      if (!out[key]) {
        out[key] = 'tapped'
      }
    }
    this.tappedKeys.clear()
    return out
  }

  dispose(): void {
    this.resetAllInputs()
    window.removeEventListener('blur', this.handleWindowBlur)
    if (typeof document !== 'undefined') {
      document.removeEventListener('fullscreenchange', this.handleFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', this.handleFullscreenChange)
    }
    this.root.remove()
  }

  private syncDom(): void {
    const show = this.enabled && this.flightActive
    this.root.style.display = show ? 'block' : 'none'
    if (!show) return

    this.missileBtn.textContent = this.isMultiplayer ? 'CLOAK' : 'MISSILE'
    this.fireBtn.style.display = this.isSpectator ? 'none' : ''
    this.missileBtn.style.display = this.isSpectator ? 'none' : ''

    if (
      this.gyroEnabled &&
      this.gyroPermission !== 'unsupported' &&
      this.gyroPermission !== 'denied'
    ) {
      this.gyroBtn.style.display = 'inline-flex'
      this.gyroBtn.textContent =
        this.gyroPermission === 'needs_gesture' ? 'ACTIVATE GYRO' : 'CAL GYRO'
    } else {
      this.gyroBtn.style.display = 'none'
    }
    this.syncMicButton()
  }

  private syncMicButton(): void {
    if (!this.isMultiplayer) {
      this.micBtn.style.display = 'none'
      return
    }
    this.micBtn.style.display = 'inline-block'
    if (this.micStatus === 'live') {
      this.micBtn.textContent = 'LIVE'
      this.micBtn.className = 'nw-touch-pill nw-touch-pill-hi'
    } else if (this.micStatus === 'muted') {
      this.micBtn.textContent = 'MUTE'
      this.micBtn.className = 'nw-touch-pill'
    } else if (this.micStatus === 'requesting') {
      this.micBtn.textContent = 'MIC...'
      this.micBtn.className = 'nw-touch-pill'
    } else if (this.micStatus === 'off' && this.micStopReason === 'ended') {
      this.micBtn.textContent = 'MIC: LOST'
      this.micBtn.className = 'nw-touch-pill'
    } else {
      this.micBtn.textContent = 'MIC'
      this.micBtn.className = 'nw-touch-pill'
    }
  }

  private resetAllInputs(): void {
    this.stickPointerId = null
    this.stickDx = 0
    this.stickDy = 0
    this.pendingNeutralPulse = false
    this.updateKnobVisual(0, 0)
    for (const set of this.heldPointers.values()) set.clear()
    for (const btn of this.keyButtons) btn.classList.remove('pressed')
    this.tappedKeys.clear()
  }

  private makeSimpleButton(
    label: string,
    className: string,
    testId: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = className
    btn.textContent = label
    btn.dataset.testid = testId

    let activePointerId: number | null = null
    let lastPointerUpMs = 0

    const clearPointer = (pointerId: number): void => {
      if (activePointerId === pointerId) activePointerId = null
    }

    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      activePointerId = e.pointerId
      try {
        btn.setPointerCapture(e.pointerId)
      } catch {
        // Ignore synthetic events
      }
    })
    btn.addEventListener('pointerup', (e) => {
      if (activePointerId !== e.pointerId) return
      activePointerId = null
      e.stopPropagation()
      const rect = btn.getBoundingClientRect()
      const slop = 8
      const inside =
        rect.width === 0 ||
        (e.clientX >= rect.left - slop &&
          e.clientX <= rect.right + slop &&
          e.clientY >= rect.top - slop &&
          e.clientY <= rect.bottom + slop)
      if (!inside) return
      lastPointerUpMs = performance.now()
      onClick()
    })
    btn.addEventListener('pointercancel', (e) => clearPointer(e.pointerId))
    btn.addEventListener('lostpointercapture', (e) => clearPointer(e.pointerId))
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (lastPointerUpMs > 0 && performance.now() - lastPointerUpMs < 400) {
        lastPointerUpMs = 0
        return
      }
      onClick()
    })
    return btn
  }

  private makeKeyButton(
    label: string,
    key: KeyName,
    className: string,
    testId: string
  ): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `nw-touch-btn ${className}`
    btn.textContent = label
    btn.dataset.testid = testId

    const pointers = new Set<number>()
    this.heldPointers.set(key, pointers)
    this.keyButtons.push(btn)

    const release = (pointerId: number): void => {
      pointers.delete(pointerId)
      if (pointers.size === 0) btn.classList.remove('pressed')
    }

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      try {
        btn.setPointerCapture(e.pointerId)
      } catch {
        // Ignore in synthetic test events without active pointer
      }
      const wasEmpty = pointers.size === 0
      pointers.add(e.pointerId)
      btn.classList.add('pressed')
      if (wasEmpty) {
        this.tappedKeys.add(key)
      }
    })
    btn.addEventListener('pointerup', (e) => {
      e.preventDefault()
      release(e.pointerId)
    })
    btn.addEventListener('pointercancel', (e) => {
      release(e.pointerId)
    })
    btn.addEventListener('lostpointercapture', (e) => {
      release(e.pointerId)
    })

    return btn
  }

  private bindStickEvents(zone: HTMLDivElement): void {
    const updateFromEvent = (e: PointerEvent): void => {
      const rect = this.stickBase.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      this.stickRadius = Math.max(24, rect.width / 2)
      const dx = e.clientX - cx
      const dy = e.clientY - cy
      const dist = Math.hypot(dx, dy)
      if (dist > this.stickRadius) {
        this.stickDx = (dx / dist) * this.stickRadius
        this.stickDy = (dy / dist) * this.stickRadius
      } else {
        this.stickDx = dx
        this.stickDy = dy
      }
      this.updateKnobVisual(this.stickDx, this.stickDy)
    }

    const releaseStick = (pointerId: number): void => {
      if (this.stickPointerId !== pointerId) return
      this.stickPointerId = null
      this.stickDx = 0
      this.stickDy = 0
      this.pendingNeutralPulse = true
      this.updateKnobVisual(0, 0)
    }

    zone.addEventListener('pointerdown', (e) => {
      if (this.stickPointerId !== null) return
      e.preventDefault()
      e.stopPropagation()
      this.stickPointerId = e.pointerId
      this.pendingNeutralPulse = false
      try {
        zone.setPointerCapture(e.pointerId)
      } catch {
        // Ignore synthetic events
      }
      updateFromEvent(e)
    })
    zone.addEventListener('pointermove', (e) => {
      if (this.stickPointerId !== e.pointerId) return
      e.preventDefault()
      updateFromEvent(e)
    })
    zone.addEventListener('pointerup', (e) => {
      releaseStick(e.pointerId)
    })
    zone.addEventListener('pointercancel', (e) => {
      releaseStick(e.pointerId)
    })
    zone.addEventListener('lostpointercapture', (e) => {
      releaseStick(e.pointerId)
    })
  }

  private updateKnobVisual(dx: number, dy: number): void {
    this.stickKnob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`
  }
}
