import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileErgonomics } from '../../src/app/mobile'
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
})
