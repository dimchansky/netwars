/**
 * Abstract audio backend interface so the retro PC-speaker synthesizer
 * can later be swapped or extended with modern synthesized/sampled audio packs.
 */

export interface AudioBackend {
  /** Unlock / resume Web Audio context on a user gesture. */
  unlock(): void
  /** True when the underlying Web Audio context is created and running. */
  isRunning(): boolean
  /** Trigger sound effect 0..5. Uses pre-step shields so fatal hits still sound. */
  playEffect(effectId: number, shields: number): void
  /** Enable or disable audio cleanly (never leaves a stuck tone). */
  setEnabled(enabled: boolean): void
  /** Set master volume in [0, 1]. */
  setVolume(volume: number): void
  /** Pause / resume playback cleanly (e.g. pause menu or hidden tab). */
  setPaused(paused: boolean): void
  /** Release Web Audio resources. */
  dispose(): void
}
