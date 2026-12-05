/**
 * Web Audio API retro PC-speaker synthesizer (ch10-sound.html).
 *
 * Uses one monophonic square-wave OscillatorNode -> GainNode, stepping at the
 * exact DOS PIT rate (18.2065 Hz, 54.925401 ms per table entry) via setValueAtTime.
 * Implements cut-and-restart param cancellation and drift clamping after pause/tab hide.
 */

import { PIT_CLOCK_HZ, SOUND_TICK_HZ } from '../assets/sounds'
import type { AudioBackend } from './backend'
import { SoundSequencer } from './sequencer'
import { getIosAudioSessionType, setIosAudioSessionType } from './session'

const TICK_SEC = 1 / SOUND_TICK_HZ // ~0.0549254 s
const LOOKAHEAD_SEC = 0.08
const POLL_MS = 20
const MAX_DRIFT_SEC = 0.25
const BASE_GAIN = 0.16

export class RetroAudioBackend implements AudioBackend {
  private ctx: AudioContext | null = null
  private osc: OscillatorNode | null = null
  private gain: GainNode | null = null
  private readonly seq = new SoundSequencer()
  private enabled = true
  private paused = false
  private volume = 0.8
  private nextTickTime = 0
  private timerId: number | null = null
  private isAudible = false
  private resuming = false

  isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running'
  }

  unlock(): void {
    if (typeof window === 'undefined' || !this.enabled) return
    if (getIosAudioSessionType() !== 'play-and-record') {
      setIosAudioSessionType('playback')
    }
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      const osc = ctx.createOscillator()
      osc.type = 'square'
      osc.frequency.value = 440

      const gain = ctx.createGain()
      gain.gain.value = 0

      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()

      this.ctx = ctx
      this.osc = osc
      this.gain = gain
      this.nextTickTime = ctx.currentTime
      this.startScheduler()
    }
    const ctx = this.ctx
    const state = ctx.state as AudioContextState | 'interrupted'
    if (state !== 'running' && state !== 'closed' && !this.resuming) {
      this.resuming = true
      void ctx
        .resume()
        .then(
          () => {
            if (this.ctx === ctx) {
              this.resuming = false
              if (ctx.state === 'running') {
                if (this.nextTickTime < ctx.currentTime) {
                  this.nextTickTime = ctx.currentTime
                }
                this.scheduleAhead()
              }
            }
          },
          () => {
            if (this.ctx === ctx) {
              this.resuming = false
            }
          }
        )
    }
  }

  playEffect(effectId: number, shields: number): void {
    if (!this.enabled || this.paused || shields === 0) return
    this.unlock()
    this.seq.start(effectId, shields, true)

    // Cut-and-restart: cancel any previously scheduled future tones and start immediately
    if (this.ctx && this.osc && this.gain) {
      const now = this.ctx.currentTime
      this.osc.frequency.cancelScheduledValues(now)
      this.gain.gain.cancelScheduledValues(now)
      this.nextTickTime = now
      this.scheduleAhead()
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.silenceNow()
      this.seq.reset()
    } else if (this.ctx) {
      this.nextTickTime = this.ctx.currentTime
    }
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume))
    if (this.ctx && this.gain && this.enabled && !this.paused && this.seq.isPlaying) {
      this.gain.gain.setValueAtTime(BASE_GAIN * this.volume, this.ctx.currentTime)
    }
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.silenceNow()
    } else if (this.ctx) {
      this.nextTickTime = this.ctx.currentTime
    }
  }

  dispose(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId)
      this.timerId = null
    }
    this.silenceNow()
    this.seq.reset()
    try {
      this.osc?.stop()
      this.osc?.disconnect()
      this.gain?.disconnect()
      void this.ctx?.close()
    } catch {
      // Ignore already-closed audio context errors
    }
    this.osc = null
    this.gain = null
    this.ctx = null
    this.resuming = false
  }

  private silenceNow(): void {
    if (!this.ctx || !this.osc || !this.gain) return
    const now = this.ctx.currentTime
    this.osc.frequency.cancelScheduledValues(now)
    this.gain.gain.cancelScheduledValues(now)
    this.gain.gain.setValueAtTime(0, now)
    this.isAudible = false
  }

  private startScheduler(): void {
    if (this.timerId !== null) return
    this.timerId = window.setInterval(() => this.scheduleAhead(), POLL_MS)
  }

  private scheduleAhead(): void {
    if (!this.ctx || !this.osc || !this.gain) return
    if (!this.enabled || this.paused || this.ctx.state !== 'running') return

    const now = this.ctx.currentTime
    if (now - this.nextTickTime > MAX_DRIFT_SEC) {
      this.nextTickTime = now
    }

    while (this.nextTickTime < now + LOOKAHEAD_SEC) {
      const div = this.seq.tick(true)
      if (div !== null && div > 0) {
        const freq = PIT_CLOCK_HZ / div
        this.osc.frequency.setValueAtTime(freq, this.nextTickTime)
        this.gain.gain.setValueAtTime(BASE_GAIN * this.volume, this.nextTickTime)
        this.isAudible = true
      } else if (this.isAudible) {
        this.gain.gain.cancelScheduledValues(this.nextTickTime)
        this.gain.gain.setValueAtTime(0, this.nextTickTime)
        this.isAudible = false
      }
      this.nextTickTime += TICK_SEC
    }
  }
}
