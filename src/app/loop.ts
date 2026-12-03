/**
 * Fixed-step simulation loop with smooth 60-240 FPS interpolated rendering.
 * - Single-player: 18.2065 Hz (54.925 ms/step), pauses when hidden/paused.
 * - Multiplayer: 18.2065 Hz (54.925 ms/step) with full 60-240 FPS entity interpolation;
 *   never pauses simulation when the in-flight Esc menu is open (zeroes local input instead).
 * Enforces MAX_CATCHUP_STEPS = 5.
 */

import type { AudioBackend } from '../audio/backend'
import { MAX_CATCHUP_STEPS, SINGLE_PLAYER_HZ } from '../core/constants'
import { stepMultiplayer, type MultiplayerWorldState } from '../core/multiplayer'
import type { Rng } from '../core/rng'
import type { FlashKind, FrameKeyMap } from '../core/types'
import type { CockpitHud } from '../hud/hud'
import type { KeyboardInput } from '../input/keyboard'
import type { MouseInput } from '../input/mouse'
import type { NetWarsRoom } from '../net/room'
import type { GameRenderer } from '../render/renderer'
import type { SinglePlayerCampaign } from './campaign'
import type { UserSettings } from './settings'

const STEP_MS = 1000 / SINGLE_PLAYER_HZ // 54.925401 ms (authentic 18.2065 Hz)

const EMPTY_KEYS: FrameKeyMap = {}

const DISABLED_MOUSE: ReturnType<MouseInput['getSteeringInput']> = {
  enabled: false,
  mouseX: 0,
  mouseY: 0
}

export interface MultiplayerLoopSession {
  room: NetWarsRoom
  world: MultiplayerWorldState
  rng: Rng
  prevWorld: MultiplayerWorldState | null
  lastFlash: FlashKind
  menuOpen: boolean
}

export class GameLoop {
  private rafId: number | null = null
  private lastTimestamp = 0
  private accumulator = 0
  private mpSession: MultiplayerLoopSession | null = null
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

  setMultiplayerSession(session: MultiplayerLoopSession | null): void {
    this.mpSession = session
    this.resetAccumulator()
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
    const settings = this.getSettings()

    if (this.mpSession) {
      this.frameMultiplayer(now, settings, this.mpSession)
      return
    }

    const dtMs = Math.min(Math.max(0, now - this.lastTimestamp), STEP_MS * MAX_CATCHUP_STEPS)
    this.lastTimestamp = now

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

        const keys = this.readKeys()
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
        this.campaign.phase === 'playing'
          ? Math.max(0, Math.min(1, this.accumulator / STEP_MS))
          : 1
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

  private frameMultiplayer(
    now: number,
    settings: UserSettings,
    session: MultiplayerLoopSession
  ): void {
    const dtMs = Math.min(Math.max(0, now - this.lastTimestamp), STEP_MS * MAX_CATCHUP_STEPS)
    this.lastTimestamp = now

    this.accumulator += dtMs
    let steps = 0
    while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
      this.accumulator -= STEP_MS
      steps += 1

      session.prevWorld = structuredClone(session.world)
      const keys = session.menuOpen ? EMPTY_KEYS : this.readKeys()
      const mouseSteer = session.menuOpen ? DISABLED_MOUSE : this.mouse.getSteeringInput()
      const { hits, sats } = session.room.drainIncomingEvents()
      const result = stepMultiplayer(session.world, keys, session.rng, hits, sats, mouseSteer)
      session.lastFlash = result.flash

      for (const effectId of result.sounds) {
        this.audio.playEffect(effectId, result.preStepShields)
      }

      session.room.sendOutgoingEvents(result.outgoingHits, result.outgoingSats)
      session.room.broadcastState(session.world)
    }

    if (steps === MAX_CATCHUP_STEPS && this.accumulator > STEP_MS) {
      this.accumulator = 0
    }

    const alpha = Math.max(0, Math.min(1, this.accumulator / STEP_MS))
    this.renderer.renderMultiplayerWorld(session.prevWorld, session.world, alpha, session.lastFlash)

    const steer = session.menuOpen ? DISABLED_MOUSE : this.mouse.getSteeringInput()
    this.hud.renderMultiplayer(session.world, {
      graphicsMode: settings.graphicsMode,
      mouseEnabled: steer.enabled,
      mouseX: steer.mouseX,
      mouseY: steer.mouseY,
      roomName: session.room.invite.room,
      viewport: this.renderer.getViewportRect()
    })
  }

  private readKeys(): FrameKeyMap {
    const keys = this.keyboard.consumeFrameKeys()
    const mouseFire = this.mouse.consumeFireLatch()
    if (mouseFire && !keys.fire) {
      keys.fire = mouseFire
    }
    const mouseMissile = this.mouse.consumeMissileLatch()
    if (mouseMissile && !keys.missile) {
      keys.missile = mouseMissile
    }
    return keys
  }
}
