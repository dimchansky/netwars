import { afterEach, describe, expect, it, vi } from 'vitest'
import { PIT_CLOCK_HZ, SOUND_TABLES, SOUND_TICK_HZ } from '../../src/assets/sounds'
import { RetroAudioBackend } from '../../src/audio/retro'

const TICK_SEC = 1 / SOUND_TICK_HZ

interface CreatedOscRecord {
  type: string
  frequencyValue: number
  freqEvents: { value: number; time: number }[]
  startedAt: number | null
  stoppedAt: number | null
  manuallyStopped: boolean
  disconnected: boolean
  onended: (() => void) | null
}

function installFakeWindowAudio(opts?: {
  initialState?: AudioContextState | 'interrupted'
  resumeMode?: 'immediate' | 'hangFirstThenResolve'
}) {
  let state: AudioContextState | 'interrupted' = opts?.initialState ?? 'suspended'
  const resumeMode = opts?.resumeMode ?? 'immediate'
  let resumeCalls = 0
  let closeCalls = 0
  let createdCount = 0
  let currentTime = 0
  const stateListeners = new Set<() => void>()
  const oscillators: CreatedOscRecord[] = []
  const pendingResolvers: Array<() => void> = []

  const fireStateChange = () => {
    for (const fn of [...stateListeners]) fn()
  }

  class FakeAudioContext {
    destination = {}
    constructor() {
      createdCount += 1
    }
    get currentTime() {
      return currentTime
    }
    get state() {
      return state
    }
    addEventListener(type: string, fn: () => void) {
      if (type === 'statechange') stateListeners.add(fn)
    }
    createOscillator() {
      const rec: CreatedOscRecord = {
        type: 'sine',
        frequencyValue: 440,
        freqEvents: [],
        startedAt: null,
        stoppedAt: null,
        manuallyStopped: false,
        disconnected: false,
        onended: null
      }
      oscillators.push(rec)
      return {
        get type() {
          return rec.type
        },
        set type(v: string) {
          rec.type = v
        },
        frequency: {
          get value() {
            return rec.frequencyValue
          },
          set value(v: number) {
            rec.frequencyValue = v
          },
          setValueAtTime: (value: number, time: number) => {
            rec.freqEvents.push({ value, time })
          }
        },
        set onended(fn: (() => void) | null) {
          rec.onended = fn
        },
        get onended() {
          return rec.onended
        },
        connect: () => {},
        start: (when = 0) => {
          rec.startedAt = when
        },
        stop: (when?: number) => {
          if (when === undefined) {
            rec.manuallyStopped = true
          } else {
            rec.stoppedAt = when
          }
        },
        disconnect: () => {
          rec.disconnected = true
        }
      }
    }
    createGain() {
      return {
        gain: { value: 0, setValueAtTime: () => {} },
        connect: () => {},
        disconnect: () => {}
      }
    }
    resume() {
      resumeCalls += 1
      if (resumeMode === 'hangFirstThenResolve' && resumeCalls === 1) {
        // Exact iOS Safari behavior on `pointerdown`: Promise stays pending until valid gesture
        return new Promise<void>((resolve) => {
          pendingResolvers.push(resolve)
        })
      }
      return Promise.resolve().then(() => {
        state = 'running'
        while (pendingResolvers.length > 0) {
          pendingResolvers.shift()!()
        }
        fireStateChange()
      })
    }
    async close() {
      closeCalls += 1
      state = 'closed'
    }
  }

  let audioSessionWrites = 0
  let audioSessionType = 'auto'
  const audioSession = {
    get type() {
      return audioSessionType
    },
    set type(v: string) {
      audioSessionWrites += 1
      audioSessionType = v
    }
  }

  vi.stubGlobal('window', {
    AudioContext: FakeAudioContext
  })
  vi.stubGlobal('navigator', { audioSession })

  return {
    audioSession,
    oscillators,
    audioSessionWrites: () => audioSessionWrites,
    setState: (s: AudioContextState | 'interrupted') => {
      state = s
      fireStateChange()
    },
    setCurrentTime: (t: number) => {
      currentTime = t
    },
    resumeCalls: () => resumeCalls,
    closeCalls: () => closeCalls,
    createdCount: () => createdCount
  }
}

describe('audio/retro RetroAudioBackend (self-stopping one-shot & iOS Safari unlock)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not create AudioContext or touch navigator.audioSession when disabled', () => {
    const env = installFakeWindowAudio()
    const backend = new RetroAudioBackend()
    backend.setEnabled(false)
    backend.unlock()

    expect(env.createdCount()).toBe(0)
    expect(env.audioSession.type).toBe('auto')
    expect(backend.isRunning()).toBe(false)
    backend.dispose()
  })

  it('unlocks and plays finite one-shot effect even when first pointerdown resume() hangs forever on iOS', async () => {
    const env = installFakeWindowAudio({
      initialState: 'suspended',
      resumeMode: 'hangFirstThenResolve'
    })
    const backend = new RetroAudioBackend()

    // 1. iOS `pointerdown` calls unlock() -> 1st resume() hangs pending forever!
    backend.unlock()
    expect(backend.isRunning()).toBe(false)
    expect(env.resumeCalls()).toBe(1)

    // 2. `click` calls playEffect(4, 32) while still suspended, then `touchend` calls unlock()
    backend.setEnabled(true)
    // Simulate queuing pendingEffect while suspended before touchend resolves it:
    // (Note: playEffect calls unlock() which is the 2nd resume() -> unlocks immediately!)
    backend.playEffect(4, 32)
    await Promise.resolve()
    await Promise.resolve()

    expect(backend.isRunning()).toBe(true)
    expect(env.resumeCalls()).toBeGreaterThanOrEqual(2)
    // Exactly ONE oscillator started (even though both statechange and multiple resume().then fired!)
    expect(env.oscillators).toHaveLength(1)

    const osc = env.oscillators[0]!
    const tbl = SOUND_TABLES[4]!
    expect(osc.type).toBe('square')
    expect(osc.frequencyValue).toBeCloseTo(PIT_CLOCK_HZ / tbl[0]!, 3)
    expect(osc.freqEvents).toHaveLength(tbl.length)
    expect(osc.startedAt).toBe(0)
    // Hardware-enforced finite stop time makes stuck infinite tone impossible
    expect(osc.stoppedAt).toBeCloseTo(tbl.length * TICK_SEC, 5)

    backend.dispose()
  })

  it('drops stale pendingEffectId older than 500ms TTL so old sounds never fire late', async () => {
    let nowMs = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs)

    const env = installFakeWindowAudio({
      initialState: 'suspended',
      resumeMode: 'hangFirstThenResolve'
    })
    const backend = new RetroAudioBackend()

    // First playEffect calls 1st resume() which hangs, storing pendingEffectId = 4 at t=1000ms
    backend.playEffect(4, 32)
    expect(backend.isRunning()).toBe(false)
    expect(env.oscillators).toHaveLength(0)

    // User taps 2 seconds later -> context unlocks, but stale 2000ms-old chime must NOT play
    nowMs = 3000
    backend.unlock()
    await Promise.resolve()

    expect(backend.isRunning()).toBe(true)
    expect(env.oscillators).toHaveLength(0)
    backend.dispose()
  })

  it('enforces cut-and-restart, preserves fatal hit sound when shields===0, and preserves play-and-record session', async () => {
    const env = installFakeWindowAudio({ initialState: 'running' })
    const backend = new RetroAudioBackend()

    // Cut-and-restart stops first oscillator immediately
    backend.playEffect(0, 32)
    expect(env.oscillators).toHaveLength(1)
    backend.playEffect(2, 1) // fatal hit (preStepShields = 1)
    expect(env.oscillators).toHaveLength(2)
    expect(env.oscillators[0]!.manuallyStopped).toBe(true)
    expect(env.oscillators[0]!.disconnected).toBe(true)

    // Subsequent shields === 0 calls do NOT cut off the fatal hit sound
    backend.playEffect(1, 0)
    expect(env.oscillators).toHaveLength(2)
    expect(env.oscillators[1]!.manuallyStopped).toBe(false)

    // Redundant unlock() while already 'playback' & 'running' performs zero extra audioSession writes
    const writesBefore = env.audioSessionWrites()
    backend.unlock()
    expect(env.audioSessionWrites()).toBe(writesBefore)

    // Preserves 'play-and-record' across iOS 'interrupted' recovery
    env.audioSession.type = 'play-and-record'
    env.setState('interrupted')
    expect(backend.isRunning()).toBe(false)
    backend.unlock()
    await Promise.resolve()
    expect(env.audioSession.type).toBe('play-and-record')
    expect(backend.isRunning()).toBe(true)

    // Pausing (e.g. backgrounding app) immediately stops active oscillator
    backend.setPaused(true)
    expect(env.oscillators[1]!.manuallyStopped).toBe(true)

    backend.dispose()
    expect(env.closeCalls()).toBe(1)
  })
})
