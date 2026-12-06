import { afterEach, describe, expect, it, vi } from 'vitest'
import { hasDesktopPointerLock, MobileErgonomics } from '../../src/app/mobile'
import {
  defaultControlMode,
  defaultSettings,
  loadSettings,
  saveSettings
} from '../../src/app/settings'
import { computeViewportSize } from '../../src/render/renderer'

describe('app/mobile iOS pinch-zoom guards & viewport sizing', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('blocks WebKit gesture* and multi-touch touchstart/touchmove while preserving single-finger .nw-card scroll and cleaning up on dispose()', () => {
    const docListeners = new Map<string, Set<(e: unknown) => void>>()
    const winListeners = new Map<string, Set<(e: unknown) => void>>()

    const makeMockEl = () => ({
      className: '',
      type: '',
      textContent: '',
      style: {} as Record<string, string>,
      setAttribute: () => {},
      addEventListener: () => {},
      appendChild: () => {},
      remove: () => {}
    })

    vi.stubGlobal('document', {
      hidden: false,
      documentElement: {},
      createElement: () => makeMockEl(),
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        if (!docListeners.has(t)) docListeners.set(t, new Set())
        docListeners.get(t)!.add(fn)
      },
      removeEventListener: (t: string, fn: (e: unknown) => void) => {
        docListeners.get(t)?.delete(fn)
      }
    })
    vi.stubGlobal('window', {
      innerWidth: 844,
      innerHeight: 390,
      matchMedia: () => ({ matches: false }),
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        if (!winListeners.has(t)) winListeners.set(t, new Set())
        winListeners.get(t)!.add(fn)
      },
      removeEventListener: (t: string, fn: (e: unknown) => void) => {
        winListeners.get(t)?.delete(fn)
      }
    })
    vi.stubGlobal('navigator', { maxTouchPoints: 5 })

    const fireDoc = (type: string, extra: Record<string, unknown> = {}): boolean => {
      let prevented = false
      const ev = {
        preventDefault: () => {
          prevented = true
        },
        ...extra
      }
      for (const fn of docListeners.get(type) ?? []) fn(ev)
      return prevented
    }

    const mobile = new MobileErgonomics(makeMockEl() as unknown as HTMLElement)
    mobile.setFlightActive(true)

    // WebKit gesture events are always prevented
    expect(fireDoc('gesturestart')).toBe(true)
    expect(fireDoc('gesturechange')).toBe(true)
    expect(fireDoc('gestureend')).toBe(true)

    // 2-finger touchstart & touchmove are prevented (blocks pinch-zoom)
    expect(fireDoc('touchstart', { touches: [{}, {}] })).toBe(true)
    expect(fireDoc('touchmove', { touches: [{}, {}], target: { closest: () => null } })).toBe(true)

    // Single-finger touchstart is NOT prevented (keeps clicks & inputs working)
    expect(fireDoc('touchstart', { touches: [{}] })).toBe(false)

    // Single-finger touchmove inside .nw-card (settings/lobby scroll & range sliders) is NOT prevented
    expect(fireDoc('touchmove', { touches: [{}], target: { closest: () => ({}) } })).toBe(false)

    // Single-finger touchmove on flight canvas IS prevented (stops rubber-band bounce)
    expect(fireDoc('touchmove', { touches: [{}], target: { closest: () => null } })).toBe(true)

    // Dispose removes all document listeners cleanly
    mobile.dispose()
    for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'touchstart', 'touchmove']) {
      expect(docListeners.get(type)?.size ?? 0).toBe(0)
    }
  })

  it('computeViewportSize uses visualViewport only when scale ≈ 1 and falls back to innerWidth/innerHeight when zoomed', () => {
    expect(computeViewportSize(844, 390, { width: 844, height: 340, scale: 1 })).toEqual({
      width: 844,
      height: 340
    })
    expect(computeViewportSize(844, 390, { width: 422, height: 195, scale: 2 })).toEqual({
      width: 844,
      height: 390
    })
    expect(computeViewportSize(844, 390, null)).toEqual({
      width: 844,
      height: 390
    })
  })

  it('detects desktop Pointer Lock cleanly across Node, phone, hybrid laptop, and preserves explicit keyboard setting', () => {
    // 1. Headless Node (no window/document) -> false -> keyboard default
    expect(hasDesktopPointerLock()).toBe(false)
    expect(defaultControlMode()).toBe('keyboard')

    const FakeHTMLElementWithPL = function () {} as unknown as typeof HTMLElement
    ;(FakeHTMLElementWithPL as unknown as { prototype: Record<string, unknown> }).prototype = {
      requestPointerLock: () => {}
    }

    // 2. Coarse-pointer phone -> false
    vi.stubGlobal('document', {})
    vi.stubGlobal('HTMLElement', FakeHTMLElementWithPL)
    vi.stubGlobal('window', {
      matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' })
    })
    vi.stubGlobal('navigator', { maxTouchPoints: 5 })
    expect(hasDesktopPointerLock()).toBe(false)
    expect(defaultControlMode()).toBe('keyboard')

    // 3. Hybrid touchscreen laptop (maxTouchPoints > 0 + pointer: fine + Pointer Lock) -> true -> mouse_normal
    vi.stubGlobal('window', {
      matchMedia: (q: string) => ({ matches: q === '(pointer: fine)' })
    })
    vi.stubGlobal('navigator', { maxTouchPoints: 10 })
    expect(hasDesktopPointerLock()).toBe(true)
    expect(defaultControlMode()).toBe('mouse_normal')

    // Explicit saved 'keyboard' in localStorage is preserved even when desktop default is 'mouse_normal'
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ controlMode: 'keyboard' }),
      setItem: () => {}
    })
    expect(loadSettings().controlMode).toBe('keyboard')

    // Missing controlMode falls back to desktop default ('mouse_normal')
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({}),
      setItem: () => {}
    })
    expect(loadSettings().controlMode).toBe('mouse_normal')

    // 4. Desktop browser lacking requestPointerLock -> false
    const FakeHTMLElementNoPL = function () {} as unknown as typeof HTMLElement
    ;(FakeHTMLElementNoPL as unknown as { prototype: Record<string, unknown> }).prototype = {}
    vi.stubGlobal('HTMLElement', FakeHTMLElementNoPL)
    expect(hasDesktopPointerLock()).toBe(false)
    expect(defaultControlMode()).toBe('keyboard')
  })

  it('cancels in-flight Screen Wake Lock acquisition on flight exit/hide and re-acquires cleanly on visibility return', async () => {
    const docListeners = new Map<string, Set<(e: unknown) => void>>()
    const doc = {
      hidden: false,
      documentElement: {},
      createElement: () => ({
        className: '',
        type: '',
        textContent: '',
        style: {} as Record<string, string>,
        setAttribute: () => {},
        addEventListener: () => {},
        appendChild: () => {},
        remove: () => {}
      }),
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        if (!docListeners.has(t)) docListeners.set(t, new Set())
        docListeners.get(t)!.add(fn)
      },
      removeEventListener: (t: string, fn: (e: unknown) => void) => {
        docListeners.get(t)?.delete(fn)
      }
    }

    const pendingRequests: Array<(sentinel: WakeLockSentinel) => void> = []
    const makeSentinel = () => {
      let released = false
      const release = vi.fn(() => {
        released = true
        return Promise.resolve()
      })
      const sentinel = {
        get released() {
          return released
        },
        type: 'screen',
        release,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        onrelease: null
      } as unknown as WakeLockSentinel
      return { sentinel, release }
    }

    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', {
      innerWidth: 844,
      innerHeight: 390,
      matchMedia: () => ({ matches: false }),
      addEventListener: () => {},
      removeEventListener: () => {}
    })
    vi.stubGlobal('navigator', {
      maxTouchPoints: 5,
      wakeLock: {
        request: vi.fn(
          () =>
            new Promise<WakeLockSentinel>((resolve) => {
              pendingRequests.push(resolve)
            })
        )
      }
    })

    const mobile = new MobileErgonomics(doc.createElement() as unknown as HTMLElement)

    // 1. Acquire starts while flying, then flight ends BEFORE promise resolves -> must release immediately
    mobile.setFlightActive(true)
    expect(pendingRequests).toHaveLength(1)
    mobile.setFlightActive(false)
    const first = makeSentinel()
    pendingRequests.shift()!(first.sentinel)
    await Promise.resolve()
    await Promise.resolve()
    expect(first.release).toHaveBeenCalledTimes(1)

    // 2. Acquire starts while flying, tab hides BEFORE promise resolves -> must release immediately
    mobile.setFlightActive(true)
    expect(pendingRequests).toHaveLength(1)
    doc.hidden = true
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({})
    const second = makeSentinel()
    pendingRequests.shift()!(second.sentinel)
    await Promise.resolve()
    await Promise.resolve()
    expect(second.release).toHaveBeenCalledTimes(1)

    // 3. Tab becomes visible again while flightActive -> re-acquires and keeps sentinel until dispose
    doc.hidden = false
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({})
    expect(pendingRequests).toHaveLength(1)
    const third = makeSentinel()
    pendingRequests.shift()!(third.sentinel)
    await Promise.resolve()
    await Promise.resolve()
    expect(third.release).not.toHaveBeenCalled()

    mobile.dispose()
    expect(third.release).toHaveBeenCalledTimes(1)
  })

  it('caps turnBrokerUrl and turnAccessKey lengths in loadSettings() and supports injected Storage', () => {
    const store = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      }
    } as unknown as Storage

    const s = defaultSettings()
    s.turnBrokerUrl = 'https://turn.example/' + 'x'.repeat(400)
    s.turnAccessKey = 'k'.repeat(300)
    saveSettings(s, fakeStorage)

    const loaded = loadSettings(fakeStorage)
    expect(loaded.turnBrokerUrl).toHaveLength(256)
    expect(loaded.turnAccessKey).toHaveLength(128)
  })
})
