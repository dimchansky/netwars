/**
 * Fixed-step simulation loop with smooth 60-240 FPS interpolated rendering.
 * - Single-player: 18.2065 Hz (54.925 ms/step), pauses when hidden/paused.
 * - Multiplayer: 18.2065 Hz (54.925 ms/step) with full 60-240 FPS entity interpolation;
 *   never pauses simulation when the in-flight Esc menu is open (zeroes local input instead).
 * Enforces MAX_CATCHUP_STEPS = 5.
 */

import type { VoiceSnapshot } from '@dimchansky/meshpost/voice'
import type { AudioBackend } from '../audio/backend'
import { MAX_CATCHUP_STEPS, SINGLE_PLAYER_HZ } from '../core/constants'
import { stepMultiplayer, type MultiplayerWorldState } from '../core/multiplayer'
import type { MouseSteeringInput } from '../core/player'
import type { Rng } from '../core/rng'
import type { FlashKind, FrameKeyMap } from '../core/types'
import type { CockpitHud } from '../hud/hud'
import type { GyroInput } from '../input/gyro'
import type { KeyboardInput } from '../input/keyboard'
import type { MouseInput } from '../input/mouse'
import { mergeFrameKeys, TOUCH_PARK_X, TOUCH_PARK_Y, type TouchControls } from '../input/touch'
import type { NetWarsRoom } from '../net/room'
import type { GameRenderer, MenuModelSlot } from '../render/renderer'
import type { CampaignPhase, SinglePlayerCampaign } from './campaign'
import type { UserSettings } from './settings'

export interface MenuRenderState {
  slots: MenuModelSlot[]
  showStars: boolean
}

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

const STEP_MS = 1000 / SINGLE_PLAYER_HZ // 54.925401 ms (authentic 18.2065 Hz)

const EMPTY_KEYS: FrameKeyMap = {}

const DISABLED_STEER: MouseSteeringInput = {
  enabled: false,
  mouseX: TOUCH_PARK_X,
  mouseY: TOUCH_PARK_Y
}

export interface MultiplayerLoopSession {
  room: NetWarsRoom
  world: MultiplayerWorldState
  rng: Rng
  prevWorld: MultiplayerWorldState | null
  lastFlash: FlashKind
  menuOpen: boolean
}

/**
 * Select non-slot (lobby/spectator) speaking pilot names for the cockpit HUD,
 * suppressing indicators when local incoming audio is deafened or a peer is muted.
 */
export function selectExtraSpeakers(
  voice: VoiceSnapshot,
  slotPeerIds: ReadonlySet<string>,
  peers: readonly { peerId: string; name: string }[]
): string[] {
  if (voice.deafened || voice.speakingPeers.length === 0) return []
  const mutedSet = new Set(voice.mutedPeers)
  const out: string[] = []
  for (const peerId of voice.speakingPeers) {
    if (slotPeerIds.has(peerId) || mutedSet.has(peerId)) continue
    const peer = peers.find((p) => p.peerId === peerId)
    out.push(peer?.name || peerId.slice(0, 6))
  }
  return out
}

export class GameLoop {
  private rafId: number | null = null
  private lastTimestamp = 0
  private accumulator = 0
  private mpSession: MultiplayerLoopSession | null = null
  private lastSteer: MouseSteeringInput = DISABLED_STEER
  private onPhaseChange: () => void

  constructor(
    private readonly campaign: SinglePlayerCampaign,
    private readonly renderer: GameRenderer,
    private readonly hud: CockpitHud,
    private readonly audio: AudioBackend,
    private readonly keyboard: KeyboardInput,
    private readonly mouse: MouseInput,
    private readonly touch: TouchControls,
    private readonly gyro: GyroInput,
    private getSettings: () => UserSettings,
    onPhaseChange: () => void,
    private readonly getMenuRenderState: () => MenuRenderState = () => ({
      slots: [],
      showStars: false
    })
  ) {
    this.onPhaseChange = onPhaseChange
  }

  setMultiplayerSession(session: MultiplayerLoopSession | null): void {
    this.mpSession = session
    this.lastSteer = DISABLED_STEER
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

    if (isMenuRenderPhase(phase)) {
      this.renderMenuFrame(now)
      return
    }

    if (phase === 'playing') {
      this.accumulator += dtMs
      let steps = 0
      while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
        this.accumulator -= STEP_MS
        steps += 1

        const keys = this.readKeys()
        const steer = this.readSteering()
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
      this.renderMenuFrame(now)
      return
    }

    if (this.campaign.world) {
      const canConfirmDeath =
        this.campaign.phase === 'playing' &&
        this.campaign.world.player.shields <= 0 &&
        this.campaign.world.player.deathCountdown <= 0
      this.touch.setDeathConfirmPrompt(canConfirmDeath ? 'continue' : 'none')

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
      const viewport = this.renderer.getViewportRect()
      const { insetLeft, insetRight } = this.computeHudInsets(viewport.width, viewport.height)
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

    // Advance per-peer snapshot interpolation clock once per rAF frame using performance.now()
    session.room.advancePeerInterpolation(performance.now())

    this.accumulator += dtMs
    let steps = 0
    while (this.accumulator >= STEP_MS && steps < MAX_CATCHUP_STEPS) {
      this.accumulator -= STEP_MS
      steps += 1

      session.prevWorld = structuredClone(session.world)
      session.room.syncInterpolatedPeersToWorld(session.world)
      const keys = session.menuOpen ? EMPTY_KEYS : this.readKeys()
      const steer = session.menuOpen ? DISABLED_STEER : this.readSteering()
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
    this.touch.setDeathConfirmPrompt(canRespawn ? 'respawn' : 'none')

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
    const { insetLeft, insetRight } = this.computeHudInsets(viewport.width, viewport.height)
    const steer = session.menuOpen ? DISABLED_STEER : this.lastSteer
    const voice = session.room.getVoiceSnapshot()
    let extraSpeakers: string[] = []
    if (!voice.deafened && voice.speakingPeers.length > 0) {
      const slotPeerIds = new Set<string>()
      for (const p of session.world.peers) {
        if (p) slotPeerIds.add(p.peerId)
      }
      const snap = session.room.getUiSnapshot()
      extraSpeakers = selectExtraSpeakers(voice, slotPeerIds, snap.peers)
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
    this.touch.setDeathConfirmPrompt('none')
    this.hud.clear()
    const { slots, showStars } = this.getMenuRenderState()
    if (slots.length > 0) {
      this.renderer.renderMenuSlots(slots, now / 1000, showStars)
    } else {
      this.renderer.renderTitle(now / 1000)
    }
  }

  private computeHudInsets(vw: number, vh: number): { insetLeft: number; insetRight: number } {
    return this.touch.getHorizontalInsets(vw, vh)
  }

  /**
   * Steering arbitration priority:
   * 1. Touch virtual stick (active or 1-step release neutral pulse)
   * 2. Gyroscope (when enabled & granted)
   * 3. Desktop Pointer Lock mouse
   */
  private readSteering(): MouseSteeringInput {
    const touchSteer = this.touch.consumeSteeringInput()
    if (touchSteer.enabled) return touchSteer

    const gyroSteer = this.gyro.getSteeringInput()
    if (gyroSteer.enabled) return gyroSteer

    return this.mouse.getSteeringInput()
  }

  private readKeys(): FrameKeyMap {
    let keys = this.keyboard.consumeFrameKeys()
    const touchKeys = this.touch.consumeFrameKeys()
    keys = mergeFrameKeys(keys, touchKeys)

    const mouseKeys: FrameKeyMap = {}
    const mouseFire = this.mouse.consumeFireLatch()
    if (mouseFire) mouseKeys.fire = mouseFire
    const mouseMissile = this.mouse.consumeMissileLatch()
    if (mouseMissile) mouseKeys.missile = mouseMissile

    return mergeFrameKeys(keys, mouseKeys)
  }
}
