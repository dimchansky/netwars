/**
 * Fixed-step simulation loop with smooth 60-240 FPS interpolated rendering.
 * - Single-player: 18.2065 Hz (54.925 ms/step), pauses when hidden/paused.
 * - Multiplayer: 18.2065 Hz (54.925 ms/step) with full 60-240 FPS entity interpolation;
 *   never pauses simulation when the in-flight Esc menu is open (zeroes local input instead).
 * Enforces MAX_CATCHUP_STEPS = 5.
 */

import type { RetroAudioBackend } from '../audio/retro'
import { MAX_CATCHUP_STEPS, SINGLE_PLAYER_HZ } from '../core/constants'
import { stepMultiplayer, type MultiplayerWorldState } from '../core/multiplayer'
import type { MouseSteeringInput } from '../core/player'
import type { Rng } from '../core/rng'
import type { FlashKind, FrameKeyMap } from '../core/types'
import type { CockpitHud } from '../hud/hud'
import type { FlightInput } from '../input/flight-input'
import { MOUSE_PARK_X, MOUSE_PARK_Y } from '../input/mouse'
import type { NetWarsRoom } from '../net/room'
import type { RoomVoiceController } from '../net/room-voice'
import type { GameRenderer, MenuModelSlot } from '../render/renderer'
import type { CampaignPhase, SinglePlayerCampaign } from './campaign'
import type { UserSettings } from './settings'

export interface MenuRenderState {
  slots: MenuModelSlot[]
  showStars: boolean
}

export interface LoopClock {
  now(): number
  requestFrame(cb: (nowMs: number) => void): number
  cancelFrame(id: number): void
}

export type LoopCampaignPort = Pick<
  SinglePlayerCampaign,
  'phase' | 'world' | 'prevWorld' | 'lastFlash' | 'level' | 'activeMessage' | 'step'
>

export type LoopRendererPort = Pick<
  GameRenderer,
  'renderWorld' | 'renderMultiplayerWorld' | 'renderMenuSlots' | 'renderTitle' | 'getViewportRect'
>

export type LoopHudPort = Pick<CockpitHud, 'render' | 'renderMultiplayer' | 'clear'>

export type LoopAudioPort = Pick<RetroAudioBackend, 'playEffect'>

export type LoopInputPort = Pick<
  FlightInput,
  'consumeFrameKeys' | 'consumeSteering' | 'setDeathConfirmPrompt' | 'getHorizontalInsets'
>

function isMenuRenderPhase(phase: CampaignPhase): boolean {
  return (
    phase === 'title' ||
    phase === 'briefing' ||
    phase === 'level_select' ||
    phase === 'level_intro' ||
    phase === 'level_complete' ||
    phase === 'high_score_entry'
  )
}

function defaultLoopClock(): LoopClock {
  return {
    now: () => performance.now(),
    requestFrame: (cb) => window.requestAnimationFrame(cb),
    cancelFrame: (id) => window.cancelAnimationFrame(id)
  }
}

export const STEP_MS = 1000 / SINGLE_PLAYER_HZ // 54.925401 ms (authentic 18.2065 Hz)

const EMPTY_KEYS: FrameKeyMap = {}

const DISABLED_STEER: MouseSteeringInput = {
  enabled: false,
  mouseX: MOUSE_PARK_X,
  mouseY: MOUSE_PARK_Y
}

export type LoopRoom = Pick<
  NetWarsRoom,
  | 'invite'
  | 'advancePeerInterpolation'
  | 'syncWorld'
  | 'drainIncomingEvents'
  | 'sendOutgoingEvents'
  | 'broadcastState'
  | 'samplePeerRenderStates'
  | 'getSlotRttMs'
> & {
  readonly voice: Pick<RoomVoiceController, 'getView' | 'getExtraSpeakers'>
}

export interface MultiplayerLoopSession {
  room: LoopRoom
  world: MultiplayerWorldState
  rng: Rng
  prevWorld: MultiplayerWorldState | null
  lastFlash: FlashKind
  readonly menuOpen: boolean
}

const EMPTY_SPEAKERS: readonly string[] = Object.freeze([])

export class GameLoop {
  private readonly clock: LoopClock
  private rafId: number | null = null
  private running = false
  private lastTimestamp = 0
  private accumulator = 0
  private mpSession: MultiplayerLoopSession | null = null
  private lastSteer: MouseSteeringInput = DISABLED_STEER
  private onPhaseChange: () => void

  constructor(
    private readonly campaign: LoopCampaignPort,
    private readonly renderer: LoopRendererPort,
    private readonly hud: LoopHudPort,
    private readonly audio: LoopAudioPort,
    private readonly input: LoopInputPort,
    private getSettings: () => UserSettings,
    onPhaseChange: () => void,
    private readonly getMenuRenderState: () => MenuRenderState = () => ({
      slots: [],
      showStars: false
    }),
    clock?: Partial<LoopClock>
  ) {
    this.onPhaseChange = onPhaseChange
    this.clock = { ...defaultLoopClock(), ...clock }
    this.lastTimestamp = this.clock.now()
  }

  setMultiplayerSession(session: MultiplayerLoopSession | null): void {
    this.mpSession = session
    this.lastSteer = DISABLED_STEER
    this.resetAccumulator()
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.lastTimestamp = this.clock.now()
    this.accumulator = 0
    const tick = (now: number): void => {
      this.rafId = null
      try {
        this.stepFrame(now)
      } finally {
        if (this.running) {
          this.rafId = this.clock.requestFrame(tick)
        }
      }
    }
    this.rafId = this.clock.requestFrame(tick)
  }

  stop(): void {
    this.running = false
    if (this.rafId !== null) {
      this.clock.cancelFrame(this.rafId)
      this.rafId = null
    }
  }

  resetAccumulator(nowMs = this.clock.now()): void {
    this.accumulator = 0
    this.lastTimestamp = nowMs
  }

  /** Advance one render/simulation frame at `nowMs` (public deterministic test seam). */
  stepFrame(nowMs: number): void {
    const settings = this.getSettings()

    if (this.mpSession) {
      this.frameMultiplayer(nowMs, settings, this.mpSession)
      return
    }

    const dtMs = Math.min(Math.max(0, nowMs - this.lastTimestamp), STEP_MS * MAX_CATCHUP_STEPS)
    this.lastTimestamp = nowMs

    const phase = this.campaign.phase

    if (isMenuRenderPhase(phase)) {
      this.renderMenuFrame(nowMs)
      return
    }

    if (phase === 'playing') {
      this.accumulator += dtMs
      let steps = 0
      while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
        this.accumulator -= STEP_MS
        steps += 1

        const keys = this.input.consumeFrameKeys()
        const steer = this.input.consumeSteering()
        this.lastSteer = steer
        const prevPhase = this.campaign.phase
        const { sounds, preStepShields } = this.campaign.step(keys, steer)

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

    // Re-check phase after stepping so playing -> level_complete never flashes 1 frame of world+HUD
    if (isMenuRenderPhase(this.campaign.phase)) {
      this.renderMenuFrame(nowMs)
      return
    }

    if (this.campaign.world) {
      const canConfirmDeath =
        this.campaign.phase === 'playing' &&
        this.campaign.world.player.shields <= 0 &&
        this.campaign.world.player.deathCountdown <= 0
      this.input.setDeathConfirmPrompt(canConfirmDeath ? 'continue' : 'none')

      const alpha =
        this.campaign.phase === 'playing' ? Math.max(0, Math.min(1, this.accumulator / STEP_MS)) : 1
      this.renderer.renderWorld(
        this.campaign.prevWorld,
        this.campaign.world,
        alpha,
        this.campaign.lastFlash
      )
      const viewport = this.renderer.getViewportRect()
      const { insetLeft, insetRight } = this.input.getHorizontalInsets(
        viewport.width,
        viewport.height
      )
      const steer = this.campaign.phase === 'playing' ? this.lastSteer : DISABLED_STEER
      this.hud.render(this.campaign.world, {
        level: this.campaign.level,
        activeMessage: this.campaign.activeMessage,
        graphicsMode: settings.graphicsMode,
        mouseEnabled: steer.enabled,
        mouseX: steer.mouseX,
        mouseY: steer.mouseY,
        insetLeft,
        insetRight,
        viewport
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

    // Advance per-peer snapshot interpolation clock once per frame using the frame timestamp
    session.room.advancePeerInterpolation(now)

    this.accumulator += dtMs
    let steps = 0
    while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
      this.accumulator -= STEP_MS
      steps += 1

      session.prevWorld = structuredClone(session.world)
      session.room.syncWorld(session.world)
      const keys = session.menuOpen ? EMPTY_KEYS : this.input.consumeFrameKeys()
      const steer = session.menuOpen ? DISABLED_STEER : this.input.consumeSteering()
      this.lastSteer = steer
      const { hits, sats } = session.room.drainIncomingEvents()
      const result = stepMultiplayer(session.world, keys, session.rng, hits, sats, steer)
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

    const canRespawn =
      !session.menuOpen &&
      !session.world.spectator &&
      session.world.player.shields <= 0 &&
      session.world.player.deathCountdown <= 0
    this.input.setDeathConfirmPrompt(canRespawn ? 'respawn' : 'none')

    const alpha = Math.max(0, Math.min(1, this.accumulator / STEP_MS))
    const peerRender = session.room.samplePeerRenderStates()
    this.renderer.renderMultiplayerWorld(
      session.prevWorld,
      session.world,
      alpha,
      session.lastFlash,
      peerRender
    )

    const viewport = this.renderer.getViewportRect()
    const { insetLeft, insetRight } = this.input.getHorizontalInsets(
      viewport.width,
      viewport.height
    )
    const steer = session.menuOpen ? DISABLED_STEER : this.lastSteer
    const voice = session.room.voice.getView()
    let extraSpeakers: readonly string[] = EMPTY_SPEAKERS
    if (voice.audibleSpeakingSet.size > 0) {
      const slotPeerIds = new Set<string>()
      for (const p of session.world.peers) {
        if (p) slotPeerIds.add(p.peerId)
      }
      extraSpeakers = session.room.voice.getExtraSpeakers(slotPeerIds)
    }
    this.hud.renderMultiplayer(session.world, {
      graphicsMode: settings.graphicsMode,
      mouseEnabled: steer.enabled,
      mouseX: steer.mouseX,
      mouseY: steer.mouseY,
      roomName: session.room.invite.room,
      peerRttMs: session.room.getSlotRttMs(),
      voice,
      extraSpeakers,
      insetLeft,
      insetRight,
      viewport
    })
  }

  private renderMenuFrame(now: number): void {
    this.input.setDeathConfirmPrompt('none')
    this.hud.clear()
    const { slots, showStars } = this.getMenuRenderState()
    if (slots.length > 0) {
      this.renderer.renderMenuSlots(slots, now / 1000, showStars)
    } else {
      this.renderer.renderTitle(now / 1000)
    }
  }
}
