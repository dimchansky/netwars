import { describe, expect, it } from 'vitest'
import {
  MOUSE_BASE_SCALE,
  MOUSE_BOX_MAX_X,
  MOUSE_BOX_MAX_Y,
  MOUSE_BOX_MIN_X,
  MOUSE_BOX_MIN_Y,
  MOUSE_PARK_X,
  MOUSE_PARK_Y,
  MouseInput
} from '../../src/input/mouse'

describe('MouseInput flight-box, scaling & Reversed Mouse', () => {
  it('parks at (316, 171) and clamps inside flight box', () => {
    const m = new MouseInput()
    m.setMode('mouse_normal')
    // Disabled when not in active flight (e.g. when touch controls are active)
    expect(m.getSteeringInput().enabled).toBe(false)

    m.setFlightActive(true)
    expect(m.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X,
      mouseY: MOUSE_PARK_Y
    })

    m.applyDelta(50000, 50000)
    expect(m.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_BOX_MAX_X,
      mouseY: MOUSE_BOX_MAX_Y
    })

    m.applyDelta(-50000, -50000)
    expect(m.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_BOX_MIN_X,
      mouseY: MOUSE_BOX_MIN_Y
    })
  })

  it('scales delta by MOUSE_BASE_SCALE * sensitivity and inverts Y in mouse_reversed mode', () => {
    const m = new MouseInput()
    m.setMode('mouse_reversed')
    m.setFlightActive(true)
    m.setSensitivity(2.0)
    m.applyDelta(100, 100)
    const expectedDelta = Math.round(100 * MOUSE_BASE_SCALE * 2.0)
    expect(m.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X + expectedDelta,
      mouseY: MOUSE_PARK_Y - expectedDelta
    })
  })

  it('keeps setFlightActive idempotent so cursor is not re-centered mid-flight', () => {
    const m = new MouseInput()
    m.setMode('mouse_normal')
    m.setFlightActive(true)
    m.applyDelta(100, 50)
    const before = m.getSteeringInput()
    m.setFlightActive(true) // redundant call should not snap back to center
    expect(m.getSteeringInput()).toEqual(before)
  })
})
