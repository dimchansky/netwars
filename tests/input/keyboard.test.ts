import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_KEY_BINDINGS,
  DEFAULT_VOICE_KEY_CODES,
  KeyboardInput,
  remapAllBindings
} from '../../src/input/keyboard'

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

  it('keeps multi-bound continuous actions held until every bound physical key is released', () => {
    const kbd = new KeyboardInput()
    kbd.setFlightActive(true)
    const prevent = vi.fn()

    // Hold both ShiftLeft and ShiftRight (both bound to `shift`)
    kbd.onKeyDown({ code: 'ShiftLeft', preventDefault: prevent })
    kbd.onKeyDown({ code: 'ShiftRight', preventDefault: prevent })
    expect(kbd.consumeFrameKeys()).toEqual({ shift: 'held' })

    // Releasing ShiftRight while ShiftLeft is still down must keep `shift` held
    kbd.onKeyUp({ code: 'ShiftRight' })
    expect(kbd.consumeFrameKeys()).toEqual({ shift: 'held' })

    // Releasing ShiftLeft finally releases `shift`
    kbd.onKeyUp({ code: 'ShiftLeft' })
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

  it('deduplicates conflicting flight bindings in remapAllBindings() and reports becameUnbound accurately', () => {
    // Reassigning sole binding (Space from fire -> shift) leaves fire unbound
    const r1 = remapAllBindings(DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, 'shift', 'Space')
    expect(r1.keyBindings.shift).toEqual(['Space'])
    expect(r1.keyBindings.fire).toEqual([])
    expect(r1.clearedFrom).toEqual([{ action: 'fire', becameUnbound: true }])

    // Reassigning one key from a multi-key binding (ShiftLeft from shift -> fire) keeps ShiftRight + KeyE
    const r2 = remapAllBindings(DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, 'fire', 'ShiftLeft')
    expect(r2.keyBindings.fire).toEqual(['ShiftLeft'])
    expect(r2.keyBindings.shift).toEqual(['ShiftRight', 'KeyE'])
    expect(r2.clearedFrom).toEqual([{ action: 'shift', becameUnbound: false }])

    // Reassigning same key to same action reports no conflicts
    const r3 = remapAllBindings(DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, 'fire', 'Space')
    expect(r3.keyBindings.fire).toEqual(['Space'])
    expect(r3.clearedFrom).toEqual([])
  })

  it('deduplicates flight bindings and voiceKeyCodes in remapAllBindings() and routes voice toggle without double-firing menu keys', () => {
    // Reassigning Space from fire -> voice leaves fire unbound
    const r1 = remapAllBindings(DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, 'voice', 'Space')
    expect(r1.voiceKeyCodes).toEqual(['Space'])
    expect(r1.keyBindings.fire).toEqual([])
    expect(r1.clearedFrom).toEqual([{ action: 'fire', becameUnbound: true }])

    // Reassigning KeyC from voice -> fire leaves voice unbound
    const r2 = remapAllBindings(DEFAULT_KEY_BINDINGS, DEFAULT_VOICE_KEY_CODES, 'fire', 'KeyC')
    expect(r2.keyBindings.fire).toEqual(['KeyC'])
    expect(r2.voiceKeyCodes).toEqual([])
    expect(r2.clearedFrom).toEqual([{ action: 'voice', becameUnbound: true }])

    // KeyboardInput routes voice toggle cleanly and never double-fires with consumed menu keys
    const kbd = new KeyboardInput()
    let menuHits = 0
    let voiceHits = 0
    kbd.setFlightActive(false)
    kbd.setVoiceKeyCodes(['KeyC', 'KeyA'])
    kbd.onMenuKey = (code) => {
      if (code === 'KeyA') {
        menuHits += 1
        return true
      }
      return false
    }
    kbd.onVoiceToggleKey = () => {
      voiceHits += 1
      return true
    }

    const p1 = vi.fn()
    kbd.onKeyDown({ code: 'KeyA', preventDefault: p1 })
    expect(menuHits).toBe(1)
    expect(voiceHits).toBe(0)
    expect(p1).toHaveBeenCalledTimes(1)

    const p2 = vi.fn()
    kbd.onKeyDown({ code: 'KeyC', preventDefault: p2 })
    expect(voiceHits).toBe(1)
    expect(p2).toHaveBeenCalledTimes(1)

    // Ignored when typing in an input
    const p3 = vi.fn()
    kbd.onKeyDown({
      code: 'KeyC',
      target: { tagName: 'INPUT' } as unknown as EventTarget,
      preventDefault: p3
    })
    expect(voiceHits).toBe(1)
    expect(p3).not.toHaveBeenCalled()
  })
})
