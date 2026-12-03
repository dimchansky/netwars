/**
 * Mobile browser ergonomics: hybrid-laptop-safe touch detection, Screen Wake Lock
 * (with async cancellation & visibility re-acquire), optional Fullscreen toggle,
 * and a non-blocking dismissible landscape orientation hint on portrait phones.
 */

import type { TouchControlsMode } from './settings'

interface DocumentWithWebkitFullscreen extends Document {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

interface ElementWithWebkitFullscreen extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void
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
    if (this.landscapeDismissed) {
      this.hintBanner.style.display = 'none'
      return
    }
    const isPortraitPhone = isTouchDeviceDefault() && window.innerHeight > window.innerWidth
    this.hintBanner.style.display = isPortraitPhone ? 'flex' : 'none'
  }

  dispose(): void {
    this.releaseWakeLock()
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('resize', this.onResize)
    window.removeEventListener('orientationchange', this.onResize)
    this.hintBanner.remove()
  }
}
