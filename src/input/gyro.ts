/**
 * Singularity-free gyroscope steering built on DeviceOrientationEvent.
 *
 * Uses the continuous device-space gravity/up vector `(ux, uy, uz)` derived from
 * `(beta, gamma)` (ignoring noisy compass `alpha`) rotated into screen coordinates by
 * `screenAngle` (`0° / 90° / 180° / 270°`), eliminating the `gamma = ±90°` Euler flip
 * when holding a phone upright in landscape.
 *
 * Outputs `MouseSteeringInput` centered at `MOUSE_PARK_X = 316, MOUSE_PARK_Y = 171`
 * (which produces exact `{ pitchRate: 0, yawRate: 0 }` in `computeMouseTurnRates`).
 */

import type { MouseSteeringInput } from '../core/player'
import { MOUSE_PARK_X, MOUSE_PARK_Y, normalizedStickToMouseInput } from './mouse'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const GYRO_DEADZONE_DEG = 2.5
const GYRO_MAX_TILT_DEG = 35

export type GyroPermissionState = 'unknown' | 'granted' | 'denied' | 'needs_gesture' | 'unsupported'

export interface GyroSample {
  beta: number
  gamma: number
}

export interface GyroVector {
  sx: number
  sy: number
  sz: number
}

export interface GyroSteeringOptions {
  sensitivity: number
  invertedPitch: boolean
  invertedYaw?: boolean
}

interface DeviceOrientationEventWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>
}

export function isGyroSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.DeviceOrientationEvent !== 'undefined'
}

export function needsGyroPermission(): boolean {
  if (!isGyroSupported()) return false
  const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission
  return typeof ctor.requestPermission === 'function'
}

/**
 * Convert `(beta, gamma)` in degrees into a singularity-free unit vector in screen
 * coordinates for `screenAngle` (`0`, `90`, `180`, `270` / `-90`).
 */
export function sampleToScreenVector(sample: GyroSample, screenAngle: number): GyroVector {
  const b = sample.beta * DEG_TO_RAD
  const g = sample.gamma * DEG_TO_RAD

  // Continuous device-space up/gravity vector (independent of alpha, no flip at gamma=±90°)
  const ux = -Math.cos(b) * Math.sin(g)
  const uy = Math.sin(b)
  const uz = Math.cos(b) * Math.cos(g)

  const normAngle = (((Math.round(screenAngle / 90) * 90) % 360) + 360) % 360
  switch (normAngle) {
    case 90:
      return { sx: -uy, sy: ux, sz: uz }
    case 180:
      return { sx: -ux, sy: -uy, sz: uz }
    case 270:
      return { sx: uy, sy: -ux, sz: uz }
    default:
      return { sx: ux, sy: uy, sz: uz }
  }
}

function wrapDeg(deg: number): number {
  let d = ((((deg + 180) % 360) + 360) % 360) - 180
  if (d < -180) d += 360
  return d
}

function applyAngularDeadzone(deg: number, deadzone: number, maxDeg: number): number {
  const abs = Math.abs(deg)
  if (abs <= deadzone) return 0
  const scaled = Math.min(1, (abs - deadzone) / (maxDeg - deadzone))
  return Math.sign(deg) * scaled
}

/**
 * Pure steering solver for unit testing and runtime use.
 * Maps relative pitch & roll/yaw tilt into `MouseSteeringInput` centered at `(316, 171)`.
 */
export function computeGyroSteering(
  sample: GyroSample,
  neutral: GyroVector,
  screenAngle: number,
  opts: GyroSteeringOptions
): MouseSteeringInput {
  const cur = sampleToScreenVector(sample, screenAngle)

  const pitchDeg = wrapDeg(
    (Math.atan2(cur.sy, cur.sz) - Math.atan2(neutral.sy, neutral.sz)) * RAD_TO_DEG
  )
  const rollDeg = wrapDeg(
    (Math.atan2(cur.sx, Math.hypot(cur.sy, cur.sz)) -
      Math.atan2(neutral.sx, Math.hypot(neutral.sy, neutral.sz))) *
      RAD_TO_DEG
  )

  // Screen-space up vector has sx < 0 when banking right, so negate rollDeg so banking right turns right
  let nx = -applyAngularDeadzone(rollDeg, GYRO_DEADZONE_DEG, GYRO_MAX_TILT_DEG)
  if (opts.invertedYaw) nx = -nx
  let ny = applyAngularDeadzone(pitchDeg, GYRO_DEADZONE_DEG, GYRO_MAX_TILT_DEG)
  if (opts.invertedPitch) ny = -ny

  return normalizedStickToMouseInput(nx, ny, opts.sensitivity)
}

export interface GyroPlatform {
  isSupported(): boolean
  needsPermission(): boolean
  requestPermission?: () => Promise<'granted' | 'denied'>
  getScreenAngle(): number
  addOrientationListener(fn: (e: DeviceOrientationEvent) => void): void
  removeOrientationListener(fn: (e: DeviceOrientationEvent) => void): void
}

function getScreenAngle(): number {
  if (typeof window === 'undefined') return 0
  if (
    typeof screen !== 'undefined' &&
    screen.orientation &&
    typeof screen.orientation.angle === 'number'
  ) {
    return screen.orientation.angle
  }
  const legacy = (window as unknown as { orientation?: number }).orientation
  return typeof legacy === 'number' ? legacy : 0
}

function defaultGyroPlatform(): GyroPlatform {
  return {
    isSupported: isGyroSupported,
    needsPermission: needsGyroPermission,
    requestPermission: () => {
      const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission
      return ctor.requestPermission!()
    },
    getScreenAngle,
    addOrientationListener(fn) {
      window.addEventListener('deviceorientation', fn)
    },
    removeOrientationListener(fn) {
      window.removeEventListener('deviceorientation', fn)
    }
  }
}

export class GyroInput {
  private readonly platform: GyroPlatform
  private enabled = false
  private sensitivity = 1.0
  private invertedPitch = false
  private invertedYaw = false
  private permission: GyroPermissionState = 'unknown'
  private neutral: GyroVector | null = null
  private latestSample: GyroSample | null = null
  private listening = false

  onPermissionChange: (() => void) | null = null

  private readonly handleOrientation = (e: DeviceOrientationEvent): void => {
    if (e.beta === null || e.gamma === null) return
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return
    const sample: GyroSample = { beta: e.beta, gamma: e.gamma }
    this.latestSample = sample
    if (!this.neutral) {
      this.neutral = sampleToScreenVector(sample, this.platform.getScreenAngle())
    }
  }

  constructor(platform?: Partial<GyroPlatform>) {
    this.platform = { ...defaultGyroPlatform(), ...platform }
    if (!this.platform.isSupported()) {
      this.permission = 'unsupported'
    } else if (this.platform.needsPermission()) {
      this.permission = 'needs_gesture'
    } else {
      this.permission = 'granted'
    }
  }

  get permissionState(): GyroPermissionState {
    return this.permission
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  setConfig(
    enabled: boolean,
    sensitivity: number,
    invertedPitch: boolean,
    invertedYaw = false
  ): void {
    this.enabled = enabled
    this.sensitivity = sensitivity
    this.invertedPitch = invertedPitch
    this.invertedYaw = invertedYaw

    if (!this.platform.isSupported()) {
      this.permission = 'unsupported'
      this.stopListening()
      return
    }

    if (enabled && this.permission === 'granted') {
      this.startListening()
    } else if (!enabled) {
      this.stopListening()
      this.neutral = null
    }
  }

  /**
   * Must be invoked synchronously inside a user gesture click handler on iOS Safari 13+.
   */
  requestPermission(): Promise<GyroPermissionState> {
    if (!this.platform.isSupported()) {
      this.permission = 'unsupported'
      this.onPermissionChange?.()
      return Promise.resolve(this.permission)
    }
    if (!this.platform.needsPermission() || typeof this.platform.requestPermission !== 'function') {
      this.permission = 'granted'
      if (this.enabled) this.startListening()
      this.onPermissionChange?.()
      return Promise.resolve(this.permission)
    }
    // Call synchronously before any await to satisfy iOS Safari gesture requirement
    return this.platform
      .requestPermission()
      .then((res) => {
        this.permission = res === 'granted' ? 'granted' : 'denied'
        if (this.permission === 'granted' && this.enabled) {
          this.neutral = null
          this.startListening()
        }
        this.onPermissionChange?.()
        return this.permission
      })
      .catch((err: unknown) => {
        // Keep 'needs_gesture' on transient activation errors so the user can still tap the button
        const isNotAllowed = err instanceof Error && err.name === 'NotAllowedError'
        this.permission = isNotAllowed ? 'needs_gesture' : 'denied'
        this.onPermissionChange?.()
        return this.permission
      })
  }

  calibrate(): void {
    if (this.latestSample) {
      this.neutral = sampleToScreenVector(this.latestSample, this.platform.getScreenAngle())
    } else {
      this.neutral = null
    }
  }

  getSteeringInput(): MouseSteeringInput {
    if (!this.enabled || this.permission !== 'granted' || !this.latestSample || !this.neutral) {
      return { enabled: false, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y }
    }
    return computeGyroSteering(this.latestSample, this.neutral, this.platform.getScreenAngle(), {
      sensitivity: this.sensitivity,
      invertedPitch: this.invertedPitch,
      invertedYaw: this.invertedYaw
    })
  }

  dispose(): void {
    this.stopListening()
  }

  private startListening(): void {
    if (this.listening) return
    this.listening = true
    this.platform.addOrientationListener(this.handleOrientation)
  }

  private stopListening(): void {
    if (!this.listening) return
    this.listening = false
    this.platform.removeOrientationListener(this.handleOrientation)
  }
}
