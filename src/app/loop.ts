/**
 * Fixed-step 18.2065 Hz simulation loop with smooth 60-240 FPS interpolated rendering.
 * Enforces MAX_CATCHUP_STEPS = 5 and automatic pause on hidden tabs.
 */

import type { AudioBackend } from '../audio/backend'
import { MAX_CATCHUP_STEPS, SINGLE_PLAYER_HZ } from '../core/constants'
import type { CockpitHud } from '../hud/hud'
import type { KeyboardInput } from '../input/keyboard'
import type { MouseInput } from '../input/mouse'
import type { GameRenderer } from '../render/renderer'
import type { SinglePlayerCampaign } from './campaign'
import type { UserSettings } from './settings'

const STEP_MS = 1000 / SINGLE_PLAYER_HZ // 54.925401 ms

export class GameLoop {
  private rafId: number | null = null
  private lastTimestamp = 0
  private accumulator = 0
  private onPhaseChange: () => void

  constructor(
    private readonly campaign: SinglePlayerCampaign,
    private readonly renderer: GameRenderer,
    private readonly hud: CockpitHud,
    private readonly audio: AudioBackend,
    private readonly keyboard: KeyboardInput,
    private readonly mouse: MouseInput,
    private getSettings: () => UserSettings,
    onPhaseChange: () => void
  ) {
    this.onPhaseChange = onPhaseChange
  }

  start(): void {
    if (this.rafId !== null) return
    this.lastTimestamp = performance.now()
    this.accumulator = 0
    const tick = (now: number): void => {
      this.frame(now)
      this.rafId = window.requestAnimationFrame(tick)
    }
    this.rafId = window.requestAnimationFrame(tick)
  }

  stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  resetAccumulator(): void {
    this.accumulator = 0
    this.lastTimestamp = performance.now()
  }

  private frame(now: number): void {
    const dtMs = Math.min(Math.max(0, now - this.lastTimestamp), STEP_MS * MAX_CATCHUP_STEPS)
    this.lastTimestamp = now

    const settings = this.getSettings()
    const phase = this.campaign.phase

    if (phase === 'title' || phase === 'level_intro' || phase === 'high_score_entry') {
      this.hud.clear()
      this.renderer.renderTitle(now / 1000)
      return
    }

    if (phase === 'playing') {
      this.accumulator += dtMs
      let steps = 0
      while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
        this.accumulator -= STEP_MS
        steps += 1

        const keys = this.keyboard.consumeFrameKeys()
        const mouseFire = this.mouse.consumeFireLatch()
        if (mouseFire && !keys.fire) {
          keys.fire = mouseFire
        }
        const mouseMissile = this.mouse.consumeMissileLatch()
        if (mouseMissile && !keys.missile) {
          keys.missile = mouseMissile
        }
        const mouseSteer = this.mouse.getSteeringInput()
        const prevPhase = this.campaign.phase
        const { sounds, preStepShields } = this.campaign.step(keys, mouseSteer)

        // Dispatch sounds with pre-step shields so fatal hit sound 1 always plays
        for (const effectId of sounds) {
          this.audio.playEffect(effectId, preStepShields)
        }

        if (this.campaign.phase !== prevPhase) {
          this.accumulator = 0
          this.onPhaseChange()
          break
        }
      }
      if (steps === MAX_CATCHUP_STEPS && this.accumulator > STEP_MS) {
        this.accumulator = 0
      }
    }

    if (this.campaign.world) {
      const alpha =
        this.campaign.phase === 'playing' ? Math.max(0, Math.min(1, this.accumulator / STEP_MS)) : 1
      this.renderer.renderWorld(
        this.campaign.prevWorld,
        this.campaign.world,
        alpha,
        this.campaign.lastFlash
      )
      const steer = this.mouse.getSteeringInput()
      this.hud.render(this.campaign.world, {
        level: this.campaign.level,
        activeMessage: this.campaign.activeMessage,
        graphicsMode: settings.graphicsMode,
        mouseEnabled: steer.enabled,
        mouseX: steer.mouseX,
        mouseY: steer.mouseY,
        viewport: this.renderer.getViewportRect()
      })
    }
  }
}
