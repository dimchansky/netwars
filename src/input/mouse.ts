/**
 * Pointer Lock virtual flight-box mouse joystick (src/input_math.asm, ch04-motion.html).
 *
 * - Flight box range: x in [44, 587], y in [28, 313], parked at (316, 171) = origin - 4.
 * - Base scale factor (MOUSE_BASE_SCALE = 0.22) normalizes modern high-DPI mice
 *   to 1993 640x350 DOS mouse feel so 100% sensitivity is smooth and controllable.
 * - Left click fires laser; Right click launches a single homing missile.
 * - Supports Normal Mouse and Reversed Mouse (inverts vertical movement).
 */

import { SCREEN_ORIGIN_X, SCREEN_ORIGIN_Y } from '../core/constants'
import type { MouseSteeringInput } from '../core/player'

export const MOUSE_BOX_MIN_X = 44
export const MOUSE_BOX_MAX_X = 587
export const MOUSE_BOX_MIN_Y = 28
export const MOUSE_BOX_MAX_Y = 313
export const MOUSE_PARK_X = SCREEN_ORIGIN_X - 4 // 316
export const MOUSE_PARK_Y = SCREEN_ORIGIN_Y - 4 // 171

/** Normalizes modern high-DPI browser movementX/Y to classic 640x350 DOS mouse speed. */
export const MOUSE_BASE_SCALE = 0.22

export type ControlMode = 'keyboard' | 'mouse_normal' | 'mouse_reversed'

/**
 * Map normalized `[-1, 1]` stick or tilt axes `(nx, ny)` into authentic DOS flight-box
 * `MouseSteeringInput` centered at `(MOUSE_PARK_X, MOUSE_PARK_Y)`.
 */
export function normalizedStickToMouseInput(
  nx: number,
  ny: number,
  sensitivity: number
): MouseSteeringInput {
  const sens = clamp(sensitivity, 0.4, 2.0)
  const mouseX = clamp(Math.round(MOUSE_PARK_X + nx * 160 * sens), MOUSE_BOX_MIN_X, MOUSE_BOX_MAX_X)
  const mouseY = clamp(Math.round(MOUSE_PARK_Y + ny * 100 * sens), MOUSE_BOX_MIN_Y, MOUSE_BOX_MAX_Y)
  return { enabled: true, mouseX, mouseY }
}

export class MouseInput {
  private mode: ControlMode = 'keyboard'
  private sensitivity = 1.0
  private x = MOUSE_PARK_X
  private y = MOUSE_PARK_Y
  private fireHeld = false
  private fireLatched = false
  private missileLatched = false
  private locked = false
  private suppressNextUnlockCallback = false
  private flightActive = false
  private canvas: HTMLCanvasElement | null = null
  private doc: Document | null = null

  /** Fired after `this.locked` has been updated on every pointerlockchange. */
  onPointerLockChange: ((locked: boolean) => void) | null = null
  /** Fired when Pointer Lock is released while in active mouse flight (e.g. ESC). */
  onPointerUnlockDuringFlight: (() => void) | null = null

  private readonly handleMouseMove: (e: MouseEvent) => void
  private readonly handleMouseDown: (e: MouseEvent) => void
  private readonly handleMouseUp: (e: MouseEvent) => void
  private readonly handleContextMenu: (e: MouseEvent) => void
  private readonly handlePointerLockChange: () => void
  private readonly handleBlur: () => void

  constructor() {
    this.handleMouseMove = (e: MouseEvent) => {
      if (!this.locked || !this.flightActive || this.mode === 'keyboard') return
      this.applyDelta(e.movementX, e.movementY)
    }
    this.handleMouseDown = (e: MouseEvent) => {
      if (!this.flightActive || this.mode === 'keyboard') return
      if (!this.locked) {
        if (e.button === 0) this.requestLock()
        return
      }
      if (e.button === 0) {
        this.fireHeld = true
        this.fireLatched = true
      } else if (e.button === 2) {
        this.missileLatched = true
      }
    }
    this.handleMouseUp = (e: MouseEvent) => {
      if (e.button === 0) {
        this.fireHeld = false
      }
    }
    this.handleContextMenu = (e: MouseEvent) => {
      if (this.flightActive && this.mode !== 'keyboard') {
        e.preventDefault()
      }
    }
    this.handlePointerLockChange = () => {
      const targetDoc = this.doc ?? (typeof document !== 'undefined' ? document : null)
      const nowLocked = this.canvas !== null && targetDoc?.pointerLockElement === this.canvas
      const wasLocked = this.locked
      const suppressed = this.suppressNextUnlockCallback
      this.suppressNextUnlockCallback = false
      this.locked = nowLocked
      if (!nowLocked) {
        this.fireHeld = false
        this.center()
      }
      this.onPointerLockChange?.(nowLocked)
      if (!suppressed && !nowLocked && wasLocked && this.flightActive && this.mode !== 'keyboard') {
        this.onPointerUnlockDuringFlight?.()
      }
    }
    this.handleBlur = () => {
      this.fireHeld = false
      this.center()
    }
  }

  attach(canvas: HTMLCanvasElement, doc: Document = document, win: Window = window): void {
    this.canvas = canvas
    this.doc = doc
    doc.addEventListener('mousemove', this.handleMouseMove)
    canvas.addEventListener('mousedown', this.handleMouseDown)
    canvas.addEventListener('contextmenu', this.handleContextMenu)
    win.addEventListener('mouseup', this.handleMouseUp)
    doc.addEventListener('pointerlockchange', this.handlePointerLockChange)
    win.addEventListener('blur', this.handleBlur)
  }

  detach(doc: Document = document, win: Window = window): void {
    const targetDoc = this.doc ?? doc
    targetDoc.removeEventListener('mousemove', this.handleMouseMove)
    this.canvas?.removeEventListener('mousedown', this.handleMouseDown)
    this.canvas?.removeEventListener('contextmenu', this.handleContextMenu)
    win.removeEventListener('mouseup', this.handleMouseUp)
    targetDoc.removeEventListener('pointerlockchange', this.handlePointerLockChange)
    win.removeEventListener('blur', this.handleBlur)
    this.exitLock()
    this.locked = false
    this.fireHeld = false
    this.canvas = null
    this.doc = null
  }

  setMode(mode: ControlMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.center()
    if (mode === 'keyboard') {
      this.exitLock()
    }
  }

  setSensitivity(sensitivity: number): void {
    this.sensitivity = Math.max(0.2, Math.min(3.0, sensitivity))
  }

  setFlightActive(active: boolean): void {
    if (this.flightActive === active) return
    this.flightActive = active
    this.center()
    this.fireHeld = false
    this.fireLatched = false
    this.missileLatched = false
    if (!active) {
      this.exitLock()
    }
  }

  requestLock(): void {
    if (!this.canvas || !this.flightActive || this.mode === 'keyboard') return
    try {
      const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined
      if (res && typeof res.catch === 'function') {
        res.catch(() => {})
      }
    } catch {
      // Ignore Pointer Lock rejection
    }
  }

  exitLock(): void {
    const targetDoc = this.doc ?? (typeof document !== 'undefined' ? document : null)
    if (targetDoc && targetDoc.pointerLockElement) {
      this.suppressNextUnlockCallback = true
      try {
        targetDoc.exitPointerLock()
      } catch {
        this.suppressNextUnlockCallback = false
      }
    }
  }

  center(): void {
    this.x = MOUSE_PARK_X
    this.y = MOUSE_PARK_Y
  }

  /** Apply relative mouse movement (exported for unit tests). */
  applyDelta(dx: number, dy: number): void {
    const signY = this.mode === 'mouse_reversed' ? -1 : 1
    const scale = MOUSE_BASE_SCALE * this.sensitivity
    this.x = clamp(this.x + dx * scale, MOUSE_BOX_MIN_X, MOUSE_BOX_MAX_X)
    this.y = clamp(this.y + dy * signY * scale, MOUSE_BOX_MIN_Y, MOUSE_BOX_MAX_Y)
  }

  getSteeringInput(): MouseSteeringInput {
    return {
      enabled: this.flightActive && this.mode !== 'keyboard' && this.locked,
      mouseX: Math.round(this.x),
      mouseY: Math.round(this.y)
    }
  }

  consumeFireLatch(): 'held' | 'tapped' | undefined {
    const result = this.fireHeld ? 'held' : this.fireLatched ? 'tapped' : undefined
    this.fireLatched = false
    return result
  }

  consumeMissileLatch(): 'tapped' | undefined {
    if (!this.missileLatched) return undefined
    this.missileLatched = false
    return 'tapped'
  }

  get isLocked(): boolean {
    return this.locked
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}
