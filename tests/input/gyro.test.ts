import { describe, expect, it, vi } from 'vitest'
import { computeMouseTurnRates } from '../../src/core/player'
import {
  computeGyroSteering,
  GyroInput,
  sampleToScreenVector,
  type GyroPlatform
} from '../../src/input/gyro'
import { MOUSE_PARK_X, MOUSE_PARK_Y } from '../../src/input/mouse'

describe('input/gyro singularity-free gravity vector steering', () => {
  it('produces exact { pitchRate: 0, yawRate: 0 } at neutral orientation and within angular deadzone', () => {
    const neutralSample = { beta: 35, gamma: 0 }
    const neutral = sampleToScreenVector(neutralSample, 0)

    const atNeutral = computeGyroSteering(neutralSample, neutral, 0, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(atNeutral).toEqual({ enabled: true, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y })
    expect(computeMouseTurnRates(atNeutral.mouseX, atNeutral.mouseY)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })

    // Within 2.5 deg deadzone
    const tinyTilt = computeGyroSteering({ beta: 36.5, gamma: 1.0 }, neutral, 0, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(tinyTilt).toEqual({ enabled: true, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y })
  })

  it('stays continuous with zero flip/inversion across landscape gamma = ±90° boundary', () => {
    // Phone held nearly upright in landscape (90 deg):
    // Tilting slightly past vertical flips W3C Euler angles from (beta=0, gamma=-85) to (beta=180, gamma=85)
    // Wait: both represent a 10-degree smooth tilt past vertical!
    const vBefore = sampleToScreenVector({ beta: 0, gamma: -85 }, 90)
    const vVertical = sampleToScreenVector({ beta: 0, gamma: -90 }, 90)
    const vAfter = sampleToScreenVector({ beta: 180, gamma: 85 }, 90)

    // Verify smooth unit-vector continuity (dot products close to 1, no sign flip!)
    const dot1 = vBefore.sx * vVertical.sx + vBefore.sy * vVertical.sy + vBefore.sz * vVertical.sz
    const dot2 = vVertical.sx * vAfter.sx + vVertical.sy * vAfter.sy + vVertical.sz * vAfter.sz
    expect(dot1).toBeGreaterThan(0.99)
    expect(dot2).toBeGreaterThan(0.99)

    // Calibrated at vertical (-90), tilting 5 deg either side produces opposite small pitch deflections
    const steerBefore = computeGyroSteering({ beta: 0, gamma: -85 }, vVertical, 90, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    const steerAfter = computeGyroSteering({ beta: 180, gamma: 85 }, vVertical, 90, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(Math.sign(steerBefore.mouseY - MOUSE_PARK_Y)).toBe(
      -Math.sign(steerAfter.mouseY - MOUSE_PARK_Y)
    )
    expect(Math.abs(steerBefore.mouseY - MOUSE_PARK_Y)).toBeLessThan(35)
    expect(Math.abs(steerAfter.mouseY - MOUSE_PARK_Y)).toBeLessThan(35)
  })

  it('respects pitch inversion and 90° vs 270° landscape screen orientations', () => {
    const neutral90 = sampleToScreenVector({ beta: 0, gamma: -45 }, 90)
    const normal = computeGyroSteering({ beta: 0, gamma: -65 }, neutral90, 90, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    const inverted = computeGyroSteering({ beta: 0, gamma: -65 }, neutral90, 90, {
      sensitivity: 1.0,
      invertedPitch: true
    })
    expect(normal.mouseY).not.toBe(MOUSE_PARK_Y)
    expect(normal.mouseY - MOUSE_PARK_Y).toBe(-(inverted.mouseY - MOUSE_PARK_Y))

    // Rotating screen by 180 deg (90 -> 270) reverses screen-local roll axis cleanly
    const v90 = sampleToScreenVector({ beta: 20, gamma: -45 }, 90)
    const v270 = sampleToScreenVector({ beta: 20, gamma: -45 }, 270)
    expect(v90.sx).toBeCloseTo(-v270.sx, 6)
    expect(v90.sy).toBeCloseTo(-v270.sy, 6)
  })

  it('turns RIGHT (mouseX > 316, yawRate > 0) when banking right in portrait 0°, landscape 90°, and landscape 270°', () => {
    // Portrait 0°: tilting right increases gamma (> 0)
    const n0 = sampleToScreenVector({ beta: 30, gamma: 0 }, 0)
    const right0 = computeGyroSteering({ beta: 30, gamma: 20 }, n0, 0, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(right0.mouseX).toBeGreaterThan(MOUSE_PARK_X)
    expect(computeMouseTurnRates(right0.mouseX, right0.mouseY).yawRate).toBeGreaterThan(0)

    // Landscape 90° (CCW, top of phone to the left): banking right raises top of phone => beta > 0
    const n90 = sampleToScreenVector({ beta: 0, gamma: -45 }, 90)
    const right90 = computeGyroSteering({ beta: 20, gamma: -45 }, n90, 90, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(right90.mouseX).toBeGreaterThan(MOUSE_PARK_X)
    expect(computeMouseTurnRates(right90.mouseX, right90.mouseY).yawRate).toBeGreaterThan(0)

    // Landscape 270° (CW, top of phone to the right): banking right lowers top of phone => beta < 0
    const n270 = sampleToScreenVector({ beta: 0, gamma: 45 }, 270)
    const right270 = computeGyroSteering({ beta: -20, gamma: 45 }, n270, 270, {
      sensitivity: 1.0,
      invertedPitch: false
    })
    expect(right270.mouseX).toBeGreaterThan(MOUSE_PARK_X)
    expect(computeMouseTurnRates(right270.mouseX, right270.mouseY).yawRate).toBeGreaterThan(0)

    // Horizontal (yaw) inversion flips right-bank to turn LEFT
    const invertedYaw90 = computeGyroSteering({ beta: 20, gamma: -45 }, n90, 90, {
      sensitivity: 1.0,
      invertedPitch: false,
      invertedYaw: true
    })
    expect(invertedYaw90.mouseX - MOUSE_PARK_X).toBe(-(right90.mouseX - MOUSE_PARK_X))
    expect(computeMouseTurnRates(invertedYaw90.mouseX, invertedYaw90.mouseY).yawRate).toBeLessThan(
      0
    )
  })
})

describe('GyroInput lifecycle via GyroPlatform seam', () => {
  it('handles iOS needs_gesture -> NotAllowedError retry -> granted -> steering -> calibrate -> dispose', async () => {
    let listener: ((e: DeviceOrientationEvent) => void) | null = null
    let screenAngle = 0
    const requestPermission = vi
      .fn<() => Promise<'granted' | 'denied'>>()
      .mockRejectedValueOnce(
        Object.assign(new Error('gesture required'), { name: 'NotAllowedError' })
      )
      .mockResolvedValueOnce('granted')

    const platform: GyroPlatform = {
      isSupported: () => true,
      needsPermission: () => true,
      requestPermission,
      getScreenAngle: () => screenAngle,
      addOrientationListener: vi.fn((fn) => {
        listener = fn
      }),
      removeOrientationListener: vi.fn((fn) => {
        if (listener === fn) listener = null
      })
    }

    const gyro = new GyroInput(platform)
    const permChanges = vi.fn()
    gyro.onPermissionChange = permChanges

    expect(gyro.permissionState).toBe('needs_gesture')
    gyro.setConfig(true, 1.0, false, false)
    expect(listener).toBeNull()

    // Transient NotAllowedError keeps 'needs_gesture' so user can tap again
    expect(await gyro.requestPermission()).toBe('needs_gesture')
    expect(permChanges).toHaveBeenCalledTimes(1)
    expect(listener).toBeNull()

    // Second gesture succeeds and starts listening immediately
    expect(await gyro.requestPermission()).toBe('granted')
    expect(permChanges).toHaveBeenCalledTimes(2)
    expect(listener).not.toBeNull()

    // First sample establishes neutral (zero deflection); second sample banks right
    listener!({ beta: 30, gamma: 0 } as DeviceOrientationEvent)
    expect(gyro.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X,
      mouseY: MOUSE_PARK_Y
    })
    listener!({ beta: 30, gamma: 20 } as DeviceOrientationEvent)
    expect(gyro.getSteeringInput().mouseX).toBeGreaterThan(MOUSE_PARK_X)

    // Calibrating re-centers neutral to current pose
    gyro.calibrate()
    expect(gyro.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X,
      mouseY: MOUSE_PARK_Y
    })

    // Disabling or disposing detaches listener cleanly
    screenAngle = 90
    gyro.dispose()
    expect(listener).toBeNull()
    expect(platform.removeOrientationListener).toHaveBeenCalledTimes(1)
  })
})
