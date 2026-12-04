/**
 * Mobile browser ergonomics: hybrid-laptop-safe touch detection, iOS Safari pinch-zoom
 * prevention (gesture* + multi-touch touchstart/touchmove), Screen Wake Lock
 * (with async cancellation & visibility re-acquire), optional Fullscreen toggle,
 * standalone PWA detection, and a non-blocking dismissible landscape hint.
 */

import type { TouchControlsMode } from './settings'

interface DocumentWithWebkitFullscreen extends Document {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

interface ElementWithWebkitFullscreen extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean
}

/**
 * Returns true on phones & tablets while avoiding false positives on
 * touchscreen Windows laptops (which expose both `maxTouchPoints > 0` and `(pointer: fine)`).
 */
export function isTouchDeviceDefault(): boolean {
  if (typeof window === 'undefined') return false
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  if (coarse) return true
  const fine =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches
  return (navigator.maxTouchPoints ?? 0) > 0 && !fine
}

export function shouldShowTouchControls(mode: TouchControlsMode): boolean {
  if (mode === 'on') return true
  if (mode === 'off') return false
  return isTouchDeviceDefault()
}

/**
 * Returns true on desktop browsers (including hybrid touchscreen laptops with a fine pointer)
 * that support Pointer Lock, and false on touch-primary devices or headless/Node environments.
 */
export function hasDesktopPointerLock(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof HTMLElement === 'undefined' || !('requestPointerLock' in HTMLElement.prototype)) {
    return false
  }
  return !isTouchDeviceDefault()
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  const nav = navigator as NavigatorWithStandalone
  if (nav.standalone === true) return true
  if (typeof window.matchMedia === 'function') {
    if (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches
    ) {
      return true
    }
  }
  return false
}

export function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false
  const el = document.documentElement as ElementWithWebkitFullscreen
  return Boolean(el.requestFullscreen || el.webkitRequestFullscreen)
}

export function isFullscreen(): boolean {
  if (typeof document === 'undefined') return false
  const doc = document as DocumentWithWebkitFullscreen
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement)
}

export async function toggleFullscreen(): Promise<void> {
  if (!isFullscreenSupported()) return
  const doc = document as DocumentWithWebkitFullscreen
  const el = document.documentElement as ElementWithWebkitFullscreen
  try {
    if (isFullscreen()) {
      if (doc.exitFullscreen) await doc.exitFullscreen()
      else doc.webkitExitFullscreen?.()
    } else {
      if (el.requestFullscreen) await el.requestFullscreen()
      else el.webkitRequestFullscreen?.()
    }
  } catch {
    // Fullscreen can be rejected by browser policy; ignore cleanly
  }
}

function isInsideScrollableCard(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  return (target as Element).closest('.nw-card') !== null
}

export class MobileErgonomics {
  private readonly hintBanner: HTMLDivElement
  private wakeLock: WakeLockSentinel | null = null
  private flightActive = false
  private wakeRequestSeq = 0
  private landscapeDismissed = false

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.releaseWakeLock()
    } else if (this.flightActive) {
      void this.acquireWakeLock()
    }
  }

  private readonly onResize = (): void => {
    this.updateLandscapeHint()
  }

  private readonly onGesture = (e: Event): void => {
    e.preventDefault()
  }

  private readonly onTouchStart = (e: TouchEvent): void => {
    // Block multi-touch pinch-zoom (2+ fingers) while keeping single-finger clicks & card scroll intact
    if (e.touches.length > 1) {
      e.preventDefault()
    }
  }

  private readonly onTouchMove = (e: TouchEvent): void => {
    if (e.touches.length > 1) {
      e.preventDefault()
      return
    }
    if (this.flightActive && !isInsideScrollableCard(e.target)) {
      e.preventDefault()
    }
  }

  constructor(container: HTMLElement) {
    this.hintBanner = document.createElement('div')
    this.hintBanner.className = 'nw-landscape-hint'
    this.hintBanner.style.display = 'none'

    const text = document.createElement('span')
    text.textContent = 'Rotate to landscape for best cockpit view'
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'nw-landscape-close'
    closeBtn.textContent = '×'
    closeBtn.setAttribute('aria-label', 'Dismiss orientation hint')
    closeBtn.addEventListener('click', () => {
      this.landscapeDismissed = true
      this.hintBanner.style.display = 'none'
    })

    this.hintBanner.appendChild(text)
    this.hintBanner.appendChild(closeBtn)
    container.appendChild(this.hintBanner)

    document.addEventListener('visibilitychange', this.onVisibilityChange)
    document.addEventListener('gesturestart', this.onGesture, { passive: false })
    document.addEventListener('gesturechange', this.onGesture, { passive: false })
    document.addEventListener('gestureend', this.onGesture, { passive: false })
    document.addEventListener('touchstart', this.onTouchStart, { passive: false })
    document.addEventListener('touchmove', this.onTouchMove, { passive: false })
    window.addEventListener('resize', this.onResize)
    window.addEventListener('orientationchange', this.onResize)
    this.updateLandscapeHint()
  }

  setFlightActive(active: boolean): void {
    if (this.flightActive === active) return
    this.flightActive = active
    if (active && !document.hidden) {
      void this.acquireWakeLock()
    } else {
      this.releaseWakeLock()
    }
    this.updateLandscapeHint()
  }

  private async acquireWakeLock(): Promise<void> {
    if (!('wakeLock' in navigator) || !navigator.wakeLock || this.wakeLock) return
    const seq = ++this.wakeRequestSeq
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      if (!this.flightActive || document.hidden || seq !== this.wakeRequestSeq) {
        await sentinel.release().catch(() => undefined)
        return
      }
      this.wakeLock = sentinel
      sentinel.addEventListener('release', () => {
        if (this.wakeLock === sentinel) {
          this.wakeLock = null
        }
      })
    } catch {
      // Wake lock unavailable or denied (e.g. low battery mode)
    }
  }

  private releaseWakeLock(): void {
    this.wakeRequestSeq += 1
    const current = this.wakeLock
    this.wakeLock = null
    if (current && !current.released) {
      void current.release().catch(() => undefined)
    }
  }

  private updateLandscapeHint(): void {
    if (this.landscapeDismissed || !this.flightActive) {
      this.hintBanner.style.display = 'none'
      return
    }
    const isPortraitPhone = isTouchDeviceDefault() && window.innerHeight > window.innerWidth
    this.hintBanner.style.display = isPortraitPhone ? 'flex' : 'none'
  }

  dispose(): void {
    this.releaseWakeLock()
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    document.removeEventListener('gesturestart', this.onGesture)
    document.removeEventListener('gesturechange', this.onGesture)
    document.removeEventListener('gestureend', this.onGesture)
    document.removeEventListener('touchstart', this.onTouchStart)
    document.removeEventListener('touchmove', this.onTouchMove)
    window.removeEventListener('resize', this.onResize)
    window.removeEventListener('orientationchange', this.onResize)
    this.hintBanner.remove()
  }
}
