/**
 * Deep flight input facade unifying Keyboard, Pointer-Lock Mouse, Gyroscope, and Multi-Touch.
 *
 * Owns input device lifecycle, settings application, flight-capture state, and per-step
 * steering/key arbitration (`Touch > Gyro > Mouse` steering; `Keyboard + Touch + Mouse` keys)
 * behind a single narrow interface for `AppSession` and `GameLoop`.
 */

import type { MouseSteeringInput } from '../core/player'
import type { FrameKeyMap } from '../core/types'
import { GyroInput, type GyroPermissionState } from './gyro'
import { KeyboardInput, type KeyBindings } from './keyboard'
import { MouseInput, type ControlMode } from './mouse'
import {
  mergeFrameKeys,
  TouchControls,
  type DeathConfirmPromptMode,
  type TouchFullscreenPort,
  type TouchHandedness,
  type TouchMicStatus,
  type TouchMicStopReason
} from './touch'

export interface FlightInputSettings {
  readonly keyBindings: KeyBindings
  readonly voiceKeyCodes: readonly string[]
  readonly controlMode: ControlMode
  readonly mouseSensitivity: number
  readonly touchHandedness: TouchHandedness
  readonly touchSensitivity: number
  readonly touchDeadzone: number
  readonly gyroEnabled: boolean
  readonly gyroSensitivity: number
  readonly gyroInvertedPitch: boolean
  readonly gyroInvertedYaw: boolean
}

export interface FlightInputCallbacks {
  onMenuKey?: (code: string) => boolean
  onPauseKey?: () => boolean
  onEscapeKey?: () => void
  onConfirmKey?: () => boolean
  onVoiceToggleKey?: () => boolean
  onPointerLockChange?: (locked: boolean) => void
  onPointerUnlockDuringFlight?: () => void
  onGyroPermissionChange?: () => void
  onMicTap?: () => void
}

export interface FlightInputDevices {
  keyboard: KeyboardInput
  mouse: MouseInput
  gyro: GyroInput
  touch: TouchControls
}

export interface CreateFlightInputOptions {
  fullscreen?: TouchFullscreenPort
}

export class FlightInput {
  private readonly keyboard: KeyboardInput
  private readonly mouse: MouseInput
  private readonly gyro: GyroInput
  private readonly touch: TouchControls
  private readonly callbacksRef: FlightInputCallbacks
  private flightActive = false
  private touchEnabled = false

  constructor(devices: FlightInputDevices, callbacksRef: FlightInputCallbacks = {}) {
    this.keyboard = devices.keyboard
    this.mouse = devices.mouse
    this.gyro = devices.gyro
    this.touch = devices.touch
    this.callbacksRef = callbacksRef
  }

  static create(
    container: HTMLElement,
    initialBindings: KeyBindings,
    opts?: CreateFlightInputOptions
  ): FlightInput {
    const callbacksRef: FlightInputCallbacks = {}
    const keyboard = new KeyboardInput(initialBindings)
    const mouse = new MouseInput()
    const gyro = new GyroInput()
    const touch = new TouchControls(container, {
      onMenuTap() {
        callbacksRef.onEscapeKey?.()
      },
      onDeathConfirmTap() {
        callbacksRef.onConfirmKey?.()
      },
      onGyroActivateTap() {
        void gyro.requestPermission()
      },
      onGyroCalibrateTap() {
        gyro.calibrate()
      },
      onMicTap() {
        callbacksRef.onMicTap?.()
      },
      fullscreen: opts?.fullscreen
    })
    return new FlightInput({ keyboard, mouse, gyro, touch }, callbacksRef)
  }

  bindCallbacks(callbacks: FlightInputCallbacks): void {
    Object.assign(this.callbacksRef, callbacks)
    this.gyro.onPermissionChange = callbacks.onGyroPermissionChange ?? null
    this.keyboard.onMenuKey = callbacks.onMenuKey ?? null
    this.keyboard.onPauseKey = callbacks.onPauseKey ?? null
    this.keyboard.onEscapeKey = callbacks.onEscapeKey ?? null
    this.keyboard.onConfirmKey = callbacks.onConfirmKey ?? null
    this.keyboard.onVoiceToggleKey = callbacks.onVoiceToggleKey ?? null
    this.mouse.onPointerLockChange = callbacks.onPointerLockChange ?? null
    this.mouse.onPointerUnlockDuringFlight = callbacks.onPointerUnlockDuringFlight ?? null
  }

  attach(canvas: HTMLCanvasElement, doc: Document = document, win: Window = window): void {
    this.keyboard.attach(win, doc)
    this.mouse.attach(canvas, doc, win)
  }

  dispose(doc: Document = document, win: Window = window): void {
    this.keyboard.detach(win, doc)
    this.mouse.detach(doc, win)
    this.gyro.dispose()
    this.touch.dispose()
  }

  applySettings(settings: FlightInputSettings, touchEnabled: boolean): void {
    this.keyboard.setBindings(settings.keyBindings)
    this.keyboard.setVoiceKeyCodes(settings.voiceKeyCodes)
    this.mouse.setMode(settings.controlMode)
    this.mouse.setSensitivity(settings.mouseSensitivity)
    this.gyro.setConfig(
      settings.gyroEnabled,
      settings.gyroSensitivity,
      settings.gyroInvertedPitch,
      settings.gyroInvertedYaw
    )
    this.syncTouchConfig(settings, touchEnabled)
  }

  syncTouchConfig(settings: FlightInputSettings, touchEnabled: boolean): void {
    this.touchEnabled = touchEnabled
    this.mouse.setFlightActive(this.flightActive && !touchEnabled)
    this.touch.setConfig({
      enabled: touchEnabled,
      handedness: settings.touchHandedness,
      sensitivity: settings.touchSensitivity,
      deadzone: settings.touchDeadzone,
      gyroEnabled: settings.gyroEnabled,
      gyroPermission: this.gyro.permissionState
    })
  }

  setFlightState(active: boolean, isMultiplayer: boolean, isSpectator: boolean): void {
    this.flightActive = active
    this.keyboard.setFlightActive(active)
    this.mouse.setFlightActive(active && !this.touchEnabled)
    this.touch.setFlightState(active, isMultiplayer, isSpectator)
  }

  setVoiceState(status: TouchMicStatus, stopReason: TouchMicStopReason = null): void {
    this.touch.setVoiceState(status, stopReason)
  }

  setDeathConfirmPrompt(mode: DeathConfirmPromptMode): void {
    this.touch.setDeathConfirmPrompt(mode)
  }

  requestPointerLock(): void {
    this.mouse.requestLock()
  }

  exitPointerLock(): void {
    this.mouse.exitLock()
  }

  get isPointerLocked(): boolean {
    return this.mouse.isLocked
  }

  requestGyroPermission(): Promise<GyroPermissionState> {
    return this.gyro.requestPermission()
  }

  calibrateGyro(): void {
    this.gyro.calibrate()
  }

  get gyroPermissionState(): GyroPermissionState {
    return this.gyro.permissionState
  }

  getHorizontalInsets(vw: number, vh: number): { insetLeft: number; insetRight: number } {
    return this.touch.getHorizontalInsets(vw, vh)
  }

  /**
   * Steering arbitration priority:
   * 1. Touch virtual stick (active or 1-step release neutral pulse)
   * 2. Gyroscope (when enabled & granted)
   * 3. Desktop Pointer Lock mouse
   */
  consumeSteering(): MouseSteeringInput {
    const touchSteer = this.touch.consumeSteeringInput()
    if (touchSteer.enabled) return touchSteer

    const gyroSteer = this.gyro.getSteeringInput()
    if (gyroSteer.enabled) return gyroSteer

    return this.mouse.getSteeringInput()
  }

  /** Consume and merge one step of keyboard, touch, and mouse fire/missile latches. */
  consumeFrameKeys(): FrameKeyMap {
    let keys = this.keyboard.consumeFrameKeys()
    keys = mergeFrameKeys(keys, this.touch.consumeFrameKeys())

    const mouseKeys: FrameKeyMap = {}
    const mouseFire = this.mouse.consumeFireLatch()
    if (mouseFire) mouseKeys.fire = mouseFire
    const mouseMissile = this.mouse.consumeMissileLatch()
    if (mouseMissile) mouseKeys.missile = mouseMissile
    return mergeFrameKeys(keys, mouseKeys)
  }
}
