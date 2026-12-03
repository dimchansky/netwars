/**
 * Pure 18.2065 Hz PC-speaker tone sequencer (src/sound.asm, ch10-sound.html).
 * Verified against doccheck `sound_sequence` (60 golden cases).
 */

import { SOUND_TABLES } from '../assets/sounds'

export interface SoundSequenceStep {
  start: number | null
  shields: number
  sound_on: boolean
}

export class SoundSequencer {
  private table: readonly number[] | null = null
  private index = 0
  private remaining = 0
  private currentDivisor: number | null = null

  /**
   * Request starting effect 0..5.
   * Exact rules (ch10-sound.html):
   * - Ignored if shields === 0 or soundOn is false.
   * - Otherwise replaces any running effect immediately (cut-and-restart).
   */
  start(effectId: number, shields: number, soundOn: boolean): void {
    if (shields === 0 || !soundOn) {
      return
    }
    const tbl = SOUND_TABLES[effectId]
    if (!tbl) {
      return
    }
    this.table = tbl
    this.index = 0
    this.remaining = tbl.length
  }

  /**
   * Advance one 18.2065 Hz timer tick (snd_tick).
   * Exact rules:
   * - When soundOn is false, timer_isr skips snd_tick entirely (state and speaker unchanged).
   * - When remaining === 0, speaker switches off (returns null).
   * - Otherwise loads next divisor, advances pointer, decrements remaining.
   */
  tick(soundOn: boolean): number | null {
    if (!soundOn) {
      return this.currentDivisor
    }
    if (this.remaining <= 0 || !this.table) {
      this.currentDivisor = null
      return null
    }
    const div = this.table[this.index] ?? null
    this.index += 1
    this.remaining -= 1
    this.currentDivisor = div
    return div
  }

  /** Clear playback state cleanly (used by Web Audio driver on mute/pause). */
  reset(): void {
    this.table = null
    this.index = 0
    this.remaining = 0
    this.currentDivisor = null
  }

  get isPlaying(): boolean {
    return this.remaining > 0 || this.currentDivisor !== null
  }
}

/**
 * Run a sequence of steps (API #18 `sound_sequence`) for oracle verification.
 */
export function runSoundSequence(steps: readonly SoundSequenceStep[]): (number | null)[] {
  const seq = new SoundSequencer()
  const out: (number | null)[] = []
  for (const step of steps) {
    if (step.start !== null) {
      seq.start(step.start, step.shields, step.sound_on)
    }
    out.push(seq.tick(step.sound_on))
  }
  return out
}
