import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeMouseTurnRates } from '../../src/core/player'
import {
  MOUSE_BOX_MAX_X,
  MOUSE_BOX_MAX_Y,
  MOUSE_BOX_MIN_X,
  MOUSE_BOX_MIN_Y
} from '../../src/input/mouse'
import {
  computeStickSteering,
  mergeFrameKeys,
  TOUCH_PARK_X,
  TOUCH_PARK_Y,
  TouchControls
} from '../../src/input/touch'

describe('input/touch virtual stick & key merge', () => {
  it('centers deadzone and neutral output at (316, 171) producing exact { pitchRate: 0, yawRate: 0 }', () => {
    const center = computeStickSteering(0, 0, 56, 0.12, 1.0)
    expect(center).toEqual({ enabled: true, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y })
    expect(computeMouseTurnRates(center.mouseX, center.mouseY)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })

    // Inside deadzone (5 / 56 = 0.089 < 0.12)
    const inside = computeStickSteering(3, 4, 56, 0.12, 1.0)
    expect(inside).toEqual({ enabled: true, mouseX: TOUCH_PARK_X, mouseY: TOUCH_PARK_Y })
    expect(computeMouseTurnRates(inside.mouseX, inside.mouseY)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })
  })

  it('scales deflection smoothly with sensitivity and clamps to authentic mouse box bounds', () => {
    const rightHalf = computeStickSteering(28, 0, 56, 0.12, 1.0)
    expect(rightHalf.mouseX).toBeGreaterThan(TOUCH_PARK_X)
    expect(rightHalf.mouseY).toBe(TOUCH_PARK_Y)

    const extremePos = computeStickSteering(200, 200, 56, 0.12, 2.0)
    expect(extremePos.mouseX).toBeLessThanOrEqual(MOUSE_BOX_MAX_X)
    expect(extremePos.mouseY).toBeLessThanOrEqual(MOUSE_BOX_MAX_Y)

    const extremeNeg = computeStickSteering(-200, -200, 56, 0.12, 2.0)
    expect(extremeNeg.mouseX).toBeGreaterThanOrEqual(MOUSE_BOX_MIN_X)
    expect(extremeNeg.mouseY).toBeGreaterThanOrEqual(MOUSE_BOX_MIN_Y)
  })

  it('merges FrameKeyMaps with strict held > tapped > undefined precedence', () => {
    expect(
      mergeFrameKeys({ fire: 'tapped', shift: 'held' }, { fire: 'held', missile: 'tapped' })
    ).toEqual({
      fire: 'held',
      shift: 'held',
      missile: 'tapped'
    })

    expect(mergeFrameKeys({ fire: 'held' }, { fire: 'tapped' })).toEqual({ fire: 'held' })
  })
})

interface MockEl {
  tagName: string
  className: string
  textContent: string
  dataset: Record<string, string>
  style: Record<string, string>
  children: MockEl[]
  listeners: Map<string, Array<(e: unknown) => void>>
  classList: {
    add(c: string): void
    remove(c: string): void
    toggle(c: string, force?: boolean): void
    contains(c: string): boolean
  }
  appendChild(child: MockEl): MockEl
  remove(): void
  addEventListener(type: string, fn: (e: unknown) => void): void
  dispatch(type: string, event: Record<string, unknown>): void
  setPointerCapture(id: number): void
  getBoundingClientRect(): {
    left: number
    top: number
    width: number
    height: number
    right: number
    bottom: number
  }
  findByTestId(id: string): MockEl | null
}

function createMockEl(tag: string): MockEl {
  const classes = new Set<string>()
  const el: MockEl = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    dataset: {},
    style: {},
    children: [],
    listeners: new Map(),
    classList: {
      add(c) {
        classes.add(c)
      },
      remove(c) {
        classes.delete(c)
      },
      toggle(c, force) {
        if (force === undefined ? !classes.has(c) : force) classes.add(c)
        else classes.delete(c)
      },
      contains(c) {
        return classes.has(c)
      }
    },
    appendChild(child) {
      el.children.push(child)
      return child
    },
    remove() {},
    addEventListener(type, fn) {
      const list = el.listeners.get(type) ?? []
      list.push(fn)
      el.listeners.set(type, list)
    },
    dispatch(type, event) {
      for (const fn of el.listeners.get(type) ?? []) {
        fn({ preventDefault() {}, stopPropagation() {}, ...event })
      }
    },
    setPointerCapture() {},
    getBoundingClientRect() {
      return { left: 10, top: 200, width: 112, height: 112, right: 122, bottom: 312 }
    },
    findByTestId(id) {
      if (el.dataset.testid === id) return el
      for (const child of el.children) {
        const found = child.findByTestId(id)
        if (found) return found
      }
      return null
    }
  }
  return el
}

describe('TouchControls multi-touch lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('handles 1-step neutral release pulse, simultaneous stick+fire, pointercancel, multi-step catch-up, and death prompt reset', () => {
    const winListeners = new Map<string, Array<() => void>>()
    vi.stubGlobal('document', {
      documentElement: {},
      createElement: (t: string) => createMockEl(t),
      addEventListener: () => {},
      removeEventListener: () => {}
    })
    vi.stubGlobal('window', {
      addEventListener: (t: string, fn: () => void) => {
        const list = winListeners.get(t) ?? []
        list.push(fn)
        winListeners.set(t, list)
      },
      removeEventListener: () => {}
    })

    const container = createMockEl('div')
    let menuTaps = 0
    let fsToggles = 0
    const tc = new TouchControls(container as unknown as HTMLElement, {
      onMenuTap: () => {
        menuTaps += 1
      },
      onDeathConfirmTap: () => {},
      onGyroActivateTap: () => {},
      onGyroCalibrateTap: () => {},
      onMicTap: () => {},
      fullscreen: {
        isSupported: () => true,
        isFullscreen: () => false,
        toggle: () => {
          fsToggles += 1
        }
      }
    })
    tc.setConfig({
      enabled: true,
      handedness: 'left_stick',
      sensitivity: 1.0,
      deadzone: 0.12,
      gyroEnabled: false,
      gyroPermission: 'unsupported'
    })
    tc.setFlightState(true, false, false)

    const stickZone = container.findByTestId('touch-stick-zone')!
    const fireBtn = container.findByTestId('touch-fire-btn')!
    const missileBtn = container.findByTestId('touch-missile-btn')!
    const deathBtn = container.findByTestId('touch-death-prompt')!

    // Stick pointerId=1 dragged right + Fire pointerId=2 + Missile pointerId=3 simultaneously
    stickZone.dispatch('pointerdown', { pointerId: 1, clientX: 110, clientY: 256 })
    fireBtn.dispatch('pointerdown', { pointerId: 2 })
    missileBtn.dispatch('pointerdown', { pointerId: 3 })

    // Step 1: stick deflected right, fire held, missile tapped
    const steer1 = tc.consumeSteeringInput()
    expect(steer1.enabled).toBe(true)
    expect(steer1.mouseX).toBeGreaterThan(TOUCH_PARK_X)
    expect(tc.consumeFrameKeys()).toEqual({ fire: 'held', missile: 'tapped' })

    // Step 2 (catch-up): fire still held, missile NOT double-fired
    expect(tc.consumeFrameKeys()).toEqual({ fire: 'held' })

    // Release fire (pointerId=2) -> stick (pointerId=1) remains active!
    fireBtn.dispatch('pointerup', { pointerId: 2 })
    expect(tc.consumeSteeringInput().mouseX).toBeGreaterThan(TOUCH_PARK_X)
    expect(tc.consumeFrameKeys()).toEqual({})

    // Cancel stick (pointerId=1) -> emits 1-step neutral pulse, then enabled: false
    stickZone.dispatch('pointercancel', { pointerId: 1 })
    expect(tc.consumeSteeringInput()).toEqual({
      enabled: true,
      mouseX: TOUCH_PARK_X,
      mouseY: TOUCH_PARK_Y
    })
    expect(tc.consumeSteeringInput()).toEqual({
      enabled: false,
      mouseX: TOUCH_PARK_X,
      mouseY: TOUCH_PARK_Y
    })

    // Show death prompt, hold fire button, then leave flight -> must hide prompt AND clear 'pressed' class
    tc.setDeathConfirmPrompt('continue')
    expect(deathBtn.style.display).toBe('block')
    fireBtn.dispatch('pointerdown', { pointerId: 77 })
    expect(fireBtn.classList.contains('pressed')).toBe(true)
    tc.setFlightState(false, false, false)
    expect(deathBtn.style.display).toBe('none')
    expect(fireBtn.classList.contains('pressed')).toBe(false)

    // Window blur while holding fire button clears 'pressed' class too
    tc.setFlightState(true, false, false)
    fireBtn.dispatch('pointerdown', { pointerId: 78 })
    expect(fireBtn.classList.contains('pressed')).toBe(true)
    for (const fn of winListeners.get('blur') ?? []) fn()
    expect(fireBtn.classList.contains('pressed')).toBe(false)

    // Fullscreen button wired via TouchFullscreenPort
    const fsBtn = container.findByTestId('touch-fs-btn')!
    expect(fsBtn.textContent).toBe('FS')
    fsBtn.dispatch('click', {})
    expect(fsToggles).toBe(1)

    // Simple button drag-off cancellation & pointerup/click deduplication
    const menuBtn = container.findByTestId('touch-menu-btn')!
    // Drag off outside button rect (rect is left:10..122, top:200..312) -> must NOT fire
    menuBtn.dispatch('pointerdown', { pointerId: 9, clientX: 50, clientY: 250 })
    menuBtn.dispatch('pointerup', { pointerId: 9, clientX: 400, clientY: 50 })
    expect(menuTaps).toBe(0)

    // Release inside button rect + immediate synthetic click -> must fire exactly ONCE
    menuBtn.dispatch('pointerdown', { pointerId: 10, clientX: 50, clientY: 250 })
    menuBtn.dispatch('pointerup', { pointerId: 10, clientX: 55, clientY: 255 })
    menuBtn.dispatch('click', {})
    expect(menuTaps).toBe(1)

    // Voice mic button reflects hardware disconnect ('ended') as MIC: LOST in multiplayer flight
    tc.setFlightState(true, true, false)
    const micBtn = container.findByTestId('touch-mic-btn')!
    tc.setVoiceState('off', 'ended')
    expect(micBtn.textContent).toBe('MIC: LOST')
    tc.setVoiceState('off', 'stopped')
    expect(micBtn.textContent).toBe('MIC')

    tc.dispose()
  })
})
