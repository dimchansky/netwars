/**
 * Web Audio API retro PC-speaker synthesizer (ch10-sound.html).
 *
 * Plays each NetWars 2.06 sound effect (SOUND_TABLES[0..5]) on a self-stopping one-shot
 * square-wave OscillatorNode -> GainNode with hardware-enforced `osc.stop(tEnd)` at the
 * exact DOS PIT tick rate (18.2065 Hz, 54.925401 ms per table entry).
 *
 * Why one-shot oscillators instead of a permanent always-on oscillator:
 * - Makes stuck/endless tones physically impossible on iOS Safari / WebKit.
 * - Eliminates the 20 ms background polling timer when idle.
 * - Avoids `this.resuming` locks so a forever-pending `pointerdown` `ctx.resume()` on iOS
 *   never blocks `touchend` / `click` from unlocking the AudioContext.
 */

import { PIT_CLOCK_HZ, SOUND_TABLES, SOUND_TICK_HZ } from '../assets/sounds'

const TICK_SEC = 1 / SOUND_TICK_HZ // ~0.0549254 s
const BASE_GAIN = 0.16
const PENDING_TTL_MS = 500

type IosAudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record'

interface NavigatorWithAudioSession {
  audioSession?: {
    type: IosAudioSessionType
  }
}

function getIosAudioSession(): { type: IosAudioSessionType } | null {
  if (typeof navigator === 'undefined') return null
  const session = (navigator as unknown as NavigatorWithAudioSession).audioSession
  return session && typeof session === 'object' ? session : null
}

function ensurePlaybackAudioSession(): void {
  try {
    const session = getIosAudioSession()
    if (session && session.type !== 'playback' && session.type !== 'play-and-record') {
      session.type = 'playback'
    }
  } catch {
    // Ignore restricted navigator.audioSession access
  }
}

export class RetroAudioBackend {
  private ctx: AudioContext | null = null
  private activeOsc: OscillatorNode | null = null
  private activeGain: GainNode | null = null
  private pendingEffectId: number | null = null
  private pendingSinceMs = 0
  private enabled = true
  private paused = false
  private volume = 0.8

  isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running'
  }

  unlock(): void {
    if (typeof window === 'undefined' || !this.enabled) return
    ensurePlaybackAudioSession()
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      this.ctx = ctx
      ctx.addEventListener?.('statechange', () => {
        this.flushPendingEffect(ctx)
      })
    }
    const ctx = this.ctx
    const state = ctx.state as AudioContextState | 'interrupted'
    if (state !== 'running' && state !== 'closed') {
      // Never gate on a `resuming` flag: on iOS Safari, `pointerdown`'s resume() stays pending
      // until a subsequent `touchend`/`click` calls resume() inside a valid user activation.
      void ctx.resume().then(
        () => {
          this.flushPendingEffect(ctx)
        },
        () => {}
      )
    }
  }

  playEffect(effectId: number, shields: number): void {
    // Check shields === 0 BEFORE stopActiveVoice so fatal hits keep playing (ch10-sound.html L33-36)
    if (!this.enabled || this.paused || shields === 0) return
    const tbl = SOUND_TABLES[effectId]
    if (!tbl || tbl.length === 0) return

    if (!this.isRunning()) {
      this.unlock()
    }
    if (!this.ctx) return

    // Cut-and-restart: stop any currently playing effect immediately
    this.stopActiveVoice()

    if (this.ctx.state !== 'running') {
      this.pendingEffectId = effectId
      this.pendingSinceMs = performance.now()
      return
    }

    this.startOneShot(effectId)
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.stopActiveVoice()
    }
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume))
    if (this.ctx && this.activeGain && this.enabled && !this.paused) {
      this.activeGain.gain.setValueAtTime(BASE_GAIN * this.volume, this.ctx.currentTime)
    }
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.stopActiveVoice()
    }
  }

  dispose(): void {
    this.stopActiveVoice()
    const ctx = this.ctx
    this.ctx = null
    if (ctx) {
      try {
        void ctx.close()
      } catch {
        // Ignore already-closed audio context errors
      }
    }
  }

  private flushPendingEffect(ctx: AudioContext): void {
    if (this.ctx !== ctx || ctx.state !== 'running') return
    const effectId = this.pendingEffectId
    const sinceMs = this.pendingSinceMs
    this.pendingEffectId = null
    if (effectId === null || !this.enabled || this.paused) return
    if (performance.now() - sinceMs > PENDING_TTL_MS) return
    this.startOneShot(effectId)
  }

  private startOneShot(effectId: number): void {
    const ctx = this.ctx
    const tbl = SOUND_TABLES[effectId]
    if (!ctx || !tbl || tbl.length === 0) return

    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const t0 = ctx.currentTime
    const tEnd = t0 + tbl.length * TICK_SEC

    osc.type = 'square'
    osc.frequency.value = PIT_CLOCK_HZ / tbl[0]!
    for (let i = 0; i < tbl.length; i++) {
      osc.frequency.setValueAtTime(PIT_CLOCK_HZ / tbl[i]!, t0 + i * TICK_SEC)
    }

    gain.gain.value = 0
    gain.gain.setValueAtTime(BASE_GAIN * this.volume, t0)
    gain.gain.setValueAtTime(0, tEnd)

    osc.connect(gain)
    gain.connect(ctx.destination)

    osc.onended = () => {
      if (this.activeOsc === osc) {
        this.activeOsc = null
        this.activeGain = null
      }
      try {
        osc.disconnect()
        gain.disconnect()
      } catch {
        // Ignore disconnect errors on disposed nodes
      }
    }

    osc.start(t0)
    osc.stop(tEnd)

    this.activeOsc = osc
    this.activeGain = gain
  }

  private stopActiveVoice(): void {
    this.pendingEffectId = null
    const osc = this.activeOsc
    const gain = this.activeGain
    this.activeOsc = null
    this.activeGain = null
    if (osc) {
      osc.onended = null
      try {
        osc.stop()
      } catch {
        // Ignore already-stopped oscillator errors
      }
      try {
        osc.disconnect()
      } catch {
        // Ignore disconnect errors
      }
    }
    if (gain) {
      try {
        gain.disconnect()
      } catch {
        // Ignore disconnect errors
      }
    }
  }
}
