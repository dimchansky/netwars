import { describe, expect, it } from 'vitest'
import {
  MOUSE_BASE_SCALE,
  MOUSE_BOX_MAX_X,
  MOUSE_BOX_MAX_Y,
  MOUSE_BOX_MIN_X,
  MOUSE_BOX_MIN_Y,
  MOUSE_PARK_X,
  MOUSE_PARK_Y,
  MouseInput,
  normalizedStickToMouseInput
} from '../../src/input/mouse'

function createMockPointerLockHarness() {
  const docListeners = new Map<string, Set<() => void>>()
  const canvas = {
    addEventListener: () => {},
    removeEventListener: () => {},
    requestPointerLock: () => {}
  } as unknown as HTMLCanvasElement
  const doc = {
    pointerLockElement: null as Element | null,
    addEventListener: (type: string, fn: () => void) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type)!.add(fn)
    },
    removeEventListener: (type: string, fn: () => void) => {
      docListeners.get(type)?.delete(fn)
    },
    exitPointerLock: () => {
      doc.pointerLockElement = null
      fireLockChange()
    }
  }
  const win = {
    addEventListener: () => {},
    removeEventListener: () => {}
  } as unknown as Window

  const fireLockChange = (): void => {
    for (const fn of docListeners.get('pointerlockchange') ?? []) fn()
  }

  return {
    canvas,
    doc: doc as unknown as Document,
    win,
    setLocked(locked: boolean) {
      doc.pointerLockElement = locked ? (canvas as unknown as Element) : null
      fireLockChange()
    }
  }
}

describe('MouseInput flight-box, scaling, Pointer Lock fallback & Reversed Mouse', () => {
  it('stays disabled while unlocked (allowing keyboard fallback) and clamps inside flight box once locked', () => {
    const h = createMockPointerLockHarness()
    const m = new MouseInput()
    m.attach(h.canvas, h.doc, h.win)
    m.setMode('mouse_normal')

    // Disabled when not in active flight
    expect(m.getSteeringInput().enabled).toBe(false)

    // Still disabled in flight before Pointer Lock is acquired (seamless keyboard fallback)
    m.setFlightActive(true)
    expect(m.getSteeringInput().enabled).toBe(false)

    // Once Pointer Lock is acquired, authentic mouse flight-box steering activates
    h.setLocked(true)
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

    // Unlocking re-centers and yields back to keyboard fallback
    h.setLocked(false)
    expect(m.getSteeringInput()).toEqual({
      enabled: false,
      mouseX: MOUSE_PARK_X,
      mouseY: MOUSE_PARK_Y
    })
    m.detach(h.doc, h.win)
  })

  it('scales delta by MOUSE_BASE_SCALE * sensitivity and inverts Y in mouse_reversed mode', () => {
    const h = createMockPointerLockHarness()
    const m = new MouseInput()
    m.attach(h.canvas, h.doc, h.win)
    m.setMode('mouse_reversed')
    m.setFlightActive(true)
    h.setLocked(true)
    m.setSensitivity(2.0)
    m.applyDelta(100, 100)
    const expectedDelta = Math.round(100 * MOUSE_BASE_SCALE * 2.0)
    expect(m.getSteeringInput()).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X + expectedDelta,
      mouseY: MOUSE_PARK_Y - expectedDelta
    })
    m.detach(h.doc, h.win)
  })

  it('keeps setFlightActive idempotent so cursor is not re-centered mid-flight', () => {
    const h = createMockPointerLockHarness()
    const m = new MouseInput()
    m.attach(h.canvas, h.doc, h.win)
    m.setMode('mouse_normal')
    m.setFlightActive(true)
    h.setLocked(true)
    m.applyDelta(100, 50)
    const before = m.getSteeringInput()
    m.setFlightActive(true) // redundant call should not snap back to center
    expect(m.getSteeringInput()).toEqual(before)
    m.detach(h.doc, h.win)
  })

  it('suppresses onPointerUnlockDuringFlight on programmatic exitLock() while still firing onPointerLockChange(false) and user ESC unlocks', () => {
    const h = createMockPointerLockHarness()
    const m = new MouseInput()
    const lockChanges: boolean[] = []
    let unlockDuringFlightCalls = 0
    m.onPointerLockChange = (locked) => lockChanges.push(locked)
    m.onPointerUnlockDuringFlight = () => {
      unlockDuringFlightCalls += 1
    }

    m.attach(h.canvas, h.doc, h.win)
    m.setMode('mouse_normal')
    m.setFlightActive(true)
    h.setLocked(true)
    expect(lockChanges).toEqual([true])

    // Programmatic exitLock() (e.g. voice mic toggle) must NOT open flight menu, but must update banner
    m.exitLock()
    expect(lockChanges).toEqual([true, false])
    expect(unlockDuringFlightCalls).toBe(0)

    // Subsequent user-initiated unlock (ESC) MUST fire onPointerUnlockDuringFlight
    h.setLocked(true)
    h.setLocked(false)
    expect(lockChanges).toEqual([true, false, true, false])
    expect(unlockDuringFlightCalls).toBe(1)

    m.detach(h.doc, h.win)
  })

  it('maps normalized stick axes into clamped flight-box MouseSteeringInput', () => {
    expect(normalizedStickToMouseInput(0, 0, 1.0)).toEqual({
      enabled: true,
      mouseX: MOUSE_PARK_X,
      mouseY: MOUSE_PARK_Y
    })
    expect(normalizedStickToMouseInput(5, 5, 2.0)).toEqual({
      enabled: true,
      mouseX: MOUSE_BOX_MAX_X,
      mouseY: MOUSE_BOX_MAX_Y
    })
    expect(normalizedStickToMouseInput(-5, -5, 2.0)).toEqual({
      enabled: true,
      mouseX: MOUSE_BOX_MIN_X,
      mouseY: MOUSE_BOX_MIN_Y
    })
  })
})
