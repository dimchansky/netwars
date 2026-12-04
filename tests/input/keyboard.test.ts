import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_KEY_BINDINGS, KeyboardInput, remapKeyBinding } from '../../src/input/keyboard'

describe('KeyboardInput latch semantics & safety', () => {
  it('captures held vs tapped latches and consumes taps once', () => {
    const kbd = new KeyboardInput()
    kbd.setFlightActive(true)
    const prevent = vi.fn()

    kbd.onKeyDown({ code: 'Space', preventDefault: prevent })
    kbd.onKeyUp({ code: 'Space' })
    kbd.onKeyDown({ code: 'ArrowUp', preventDefault: prevent })

    expect(prevent).toHaveBeenCalledTimes(2)
    expect(kbd.consumeFrameKeys()).toEqual({ fire: 'tapped', up: 'held' })
    // Next frame: tap was consumed, held key persists
    expect(kbd.consumeFrameKeys()).toEqual({ up: 'held' })

    // Blur clears held keys
    kbd.clearHeld()
    expect(kbd.consumeFrameKeys()).toEqual({})
  })

  it('fires edge-triggered actions (missile, zoom) only once per physical key press', () => {
    const kbd = new KeyboardInput()
    kbd.setFlightActive(true)
    const prevent = vi.fn()

    // Initial press latches missile once as tapped
    kbd.onKeyDown({ code: 'KeyF', repeat: false, preventDefault: prevent })
    expect(kbd.consumeFrameKeys()).toEqual({ missile: 'tapped' })

    // Holding key (and OS key-repeat) must NOT fire a second missile
    kbd.onKeyDown({ code: 'KeyF', repeat: true, preventDefault: prevent })
    expect(kbd.consumeFrameKeys()).toEqual({})

    // Release and press again fires the next single missile
    kbd.onKeyUp({ code: 'KeyF' })
    kbd.onKeyDown({ code: 'KeyF', repeat: false, preventDefault: prevent })
    expect(kbd.consumeFrameKeys()).toEqual({ missile: 'tapped' })
  })

  it('does not leak Enter into flight missile when onConfirmKey transitions into flight', () => {
    const kbd = new KeyboardInput()
    kbd.setFlightActive(false)
    kbd.onConfirmKey = () => {
      kbd.setFlightActive(true)
      return true
    }
    const prevent = vi.fn()
    kbd.onKeyDown({ code: 'Enter', repeat: false, preventDefault: prevent })
    expect(prevent).toHaveBeenCalledTimes(1)
    expect(kbd.consumeFrameKeys()).toEqual({})
  })

  it('allows F2 / KeyP to pause AND resume while ignoring editable inputs', () => {
    const kbd = new KeyboardInput()
    let paused = false
    kbd.setFlightActive(true)
    kbd.onPauseKey = () => {
      paused = !paused
      kbd.setFlightActive(!paused)
      return true
    }
    const prevent = vi.fn()

    // Pause from flight
    kbd.onKeyDown({ code: 'KeyP', repeat: false, preventDefault: prevent })
    expect(paused).toBe(true)

    // Resume while paused (flightActive is false)
    kbd.onKeyDown({ code: 'KeyP', repeat: false, preventDefault: prevent })
    expect(paused).toBe(false)

    // Typing P in an <input> does not trigger pause
    kbd.onKeyDown({
      code: 'KeyP',
      repeat: false,
      target: { tagName: 'INPUT' } as unknown as EventTarget,
      preventDefault: prevent
    })
    expect(paused).toBe(false)
  })

  it('does not call preventDefault on bound keys outside active flight', () => {
    const kbd = new KeyboardInput()
    kbd.setFlightActive(false)
    const prevent = vi.fn()

    kbd.onKeyDown({ code: 'Space', preventDefault: prevent })
    kbd.onKeyDown({ code: 'KeyA', preventDefault: prevent })
    expect(prevent).not.toHaveBeenCalled()
    expect(kbd.consumeFrameKeys()).toEqual({})
  })

  it('deduplicates conflicting bindings in remapKeyBinding() and reports becameUnbound accurately', () => {
    // Reassigning sole binding (Space from fire -> shift) leaves fire unbound
    const r1 = remapKeyBinding(DEFAULT_KEY_BINDINGS, 'shift', 'Space')
    expect(r1.bindings.shift).toEqual(['Space'])
    expect(r1.bindings.fire).toEqual([])
    expect(r1.clearedFrom).toEqual([{ action: 'fire', becameUnbound: true }])

    // Reassigning one key from a multi-key binding (ShiftLeft from shift -> fire) keeps ShiftRight + KeyE
    const r2 = remapKeyBinding(DEFAULT_KEY_BINDINGS, 'fire', 'ShiftLeft')
    expect(r2.bindings.fire).toEqual(['ShiftLeft'])
    expect(r2.bindings.shift).toEqual(['ShiftRight', 'KeyE'])
    expect(r2.clearedFrom).toEqual([{ action: 'shift', becameUnbound: false }])

    // Reassigning same key to same action reports no conflicts
    const r3 = remapKeyBinding(DEFAULT_KEY_BINDINGS, 'fire', 'Space')
    expect(r3.bindings.fire).toEqual(['Space'])
    expect(r3.clearedFrom).toEqual([])
  })
})
