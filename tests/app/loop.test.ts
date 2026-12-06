import { describe, expect, it, vi } from 'vitest'
import { SinglePlayerCampaign } from '../../src/app/campaign'
import {
  GameLoop,
  STEP_MS,
  type LoopClock,
  type LoopInputPort,
  type LoopRoom,
  type MultiplayerLoopSession
} from '../../src/app/loop'
import { defaultSettings } from '../../src/app/settings'
import { MAX_CATCHUP_STEPS } from '../../src/core/constants'
import { createMultiplayerWorld } from '../../src/core/multiplayer'
import { BorlandLcgRng } from '../../src/core/rng'
import { MOUSE_PARK_X, MOUSE_PARK_Y } from '../../src/input/mouse'
import { projectVoiceView } from '../../src/net/room-voice'

function createFakeClock(initialNow = 0) {
  let nowMs = initialNow
  let nextId = 1
  const callbacks = new Map<number, (nowMs: number) => void>()

  const clock: LoopClock = {
    now: () => nowMs,
    requestFrame(cb) {
      const id = nextId++
      callbacks.set(id, cb)
      return id
    },
    cancelFrame(id) {
      callbacks.delete(id)
    }
  }

  return {
    clock,
    get pendingCount() {
      return callbacks.size
    },
    fireNext(ts: number) {
      nowMs = ts
      const first = callbacks.entries().next()
      if (first.done) throw new Error('No pending rAF callback')
      const [id, cb] = first.value
      callbacks.delete(id)
      cb(ts)
    }
  }
}

function createLoopHarness(initialNow = 0) {
  const fakeClock = createFakeClock(initialNow)
  const campaign = new SinglePlayerCampaign(undefined, [])
  const settings = defaultSettings()
  const onPhaseChange = vi.fn()

  const renderer = {
    renderWorld: vi.fn(),
    renderMultiplayerWorld: vi.fn(),
    renderMenuSlots: vi.fn(),
    renderTitle: vi.fn(),
    getViewportRect: vi.fn(() => ({ x: 0, y: 0, width: 640, height: 350 }))
  }
  const hud = {
    render: vi.fn(),
    renderMultiplayer: vi.fn(),
    clear: vi.fn()
  }
  const audio = {
    playEffect: vi.fn()
  }
  const input: LoopInputPort = {
    consumeFrameKeys: vi.fn(() => ({})),
    consumeSteering: vi.fn(() => ({ enabled: false, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y })),
    setDeathConfirmPrompt: vi.fn(),
    getHorizontalInsets: vi.fn(() => ({ insetLeft: 0, insetRight: 0 }))
  }
  const getMenuRenderState = vi.fn(() => ({ slots: [], showStars: false }))

  const loop = new GameLoop(
    campaign,
    renderer,
    hud,
    audio,
    input,
    () => settings,
    onPhaseChange,
    getMenuRenderState,
    fakeClock.clock
  )

  return { loop, campaign, renderer, hud, audio, input, onPhaseChange, fakeClock }
}

describe('GameLoop deterministic stepping & resilience', () => {
  it('advances fixed 18.2065 Hz steps, clamps MAX_CATCHUP_STEPS, and shows death continue prompt', () => {
    const h = createLoopHarness(0)
    h.campaign.startNewGame(1, false)
    h.campaign.beginFlight()
    h.loop.resetAccumulator(0)

    const stepSpy = vi.spyOn(h.campaign, 'step')

    // Sub-step dt (< STEP_MS) renders interpolated world without advancing simulation
    h.loop.stepFrame(STEP_MS * 0.5)
    expect(stepSpy).toHaveBeenCalledTimes(0)
    expect(h.renderer.renderWorld).toHaveBeenCalledTimes(1)
    expect(h.hud.render).toHaveBeenCalledTimes(1)

    // Huge 10-second spike clamps strictly to MAX_CATCHUP_STEPS (5)
    h.loop.stepFrame(10_000)
    expect(stepSpy).toHaveBeenCalledTimes(MAX_CATCHUP_STEPS)

    // Dead player with elapsed countdown triggers touch 'continue' prompt
    h.campaign.world!.player.shields = 0
    h.campaign.world!.player.deathCountdown = 0
    h.loop.stepFrame(10_000 + STEP_MS * 0.2)
    expect(h.input.setDeathConfirmPrompt).toHaveBeenLastCalledWith('continue')
  })

  it('switches immediately to menu rendering without flashing 1 frame of world on playing -> level_complete', () => {
    const h = createLoopHarness(0)
    h.campaign.startNewGame(1, false)
    h.campaign.beginFlight()
    h.loop.resetAccumulator(0)

    vi.spyOn(h.campaign, 'step').mockImplementation(() => {
      h.campaign.phase = 'level_complete'
      return { sounds: [4], preStepShields: 32, flash: null }
    })

    h.loop.stepFrame(STEP_MS + 1)
    expect(h.onPhaseChange).toHaveBeenCalledTimes(1)
    expect(h.audio.playEffect).toHaveBeenCalledWith(4, 32)
    expect(h.renderer.renderWorld).not.toHaveBeenCalled()
    expect(h.renderer.renderTitle).toHaveBeenCalledTimes(1)
    expect(h.hud.clear).toHaveBeenCalledTimes(1)
  })

  it('keeps multiplayer simulation ticking when menuOpen=true with zeroed input and single frame clock', () => {
    const h = createLoopHarness(100)
    const world = createMultiplayerWorld('peer-a', 0, false, 'Alpha')
    let menuOpen = true

    const room: LoopRoom = {
      invite: { room: 'arena-1', mode: 'tab' },
      advancePeerInterpolation: vi.fn(),
      syncWorld: vi.fn(),
      drainIncomingEvents: vi.fn(() => ({ hits: [], sats: [] })),
      sendOutgoingEvents: vi.fn(),
      broadcastState: vi.fn(),
      samplePeerRenderStates: vi.fn(() => [null, null, null, null]),
      getSlotRttMs: vi.fn(() => [null, null, null, null]),
      voice: {
        getView: () =>
          projectVoiceView({
            micStatus: 'off',
            micError: null,
            micStopReason: null,
            autoplayBlocked: false,
            deafened: false,
            volume: 1,
            deviceId: null,
            selfSpeaking: false,
            remotePeers: [],
            speakingPeers: [],
            mutedPeers: [],
            peerVolumes: {}
          }),
        getExtraSpeakers: vi.fn(() => [])
      }
    }

    const session: MultiplayerLoopSession = {
      room,
      world,
      rng: new BorlandLcgRng(42),
      prevWorld: null,
      lastFlash: null,
      get menuOpen() {
        return menuOpen
      }
    }

    h.loop.setMultiplayerSession(session)
    const startStep = world.step

    // Menu open: simulation steps and broadcasts state, but never consumes player keys/steering
    const t1 = 100 + STEP_MS + 1
    h.loop.stepFrame(t1)
    expect(room.advancePeerInterpolation).toHaveBeenCalledWith(t1)
    expect(world.step).toBe(startStep + 1)
    expect(room.syncWorld).toHaveBeenCalledTimes(1)
    expect(room.broadcastState).toHaveBeenCalledTimes(1)
    expect(h.input.consumeFrameKeys).not.toHaveBeenCalled()
    expect(h.input.consumeSteering).not.toHaveBeenCalled()

    // Menu closed + dead with elapsed countdown: consumes input and shows 'respawn' prompt
    menuOpen = false
    world.player.shields = 0
    world.player.deathCountdown = 0
    h.loop.stepFrame(t1 + STEP_MS + 1)
    expect(h.input.consumeFrameKeys).toHaveBeenCalledTimes(1)
    expect(h.input.consumeSteering).toHaveBeenCalledTimes(1)
    expect(h.input.setDeathConfirmPrompt).toHaveBeenLastCalledWith('respawn')
  })

  it('keeps rAF loop alive via try/finally when a frame throws and stops cleanly on stop()', () => {
    const h = createLoopHarness(0)
    h.renderer.renderTitle.mockImplementationOnce(() => {
      throw new Error('transient WebGL error')
    })

    h.loop.start()
    expect(h.fakeClock.pendingCount).toBe(1)

    // First frame throws, but next rAF must still be scheduled
    expect(() => h.fakeClock.fireNext(16)).toThrow('transient WebGL error')
    expect(h.fakeClock.pendingCount).toBe(1)

    // Second frame recovers cleanly
    h.fakeClock.fireNext(32)
    expect(h.renderer.renderTitle).toHaveBeenCalledTimes(2)
    expect(h.fakeClock.pendingCount).toBe(1)

    // stop() cancels the scheduled frame
    h.loop.stop()
    expect(h.fakeClock.pendingCount).toBe(0)
  })
})
