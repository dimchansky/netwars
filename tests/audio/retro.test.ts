import { afterEach, describe, expect, it, vi } from 'vitest'
import { RetroAudioBackend } from '../../src/audio/retro'

function installFakeWindowAudio(initialState: AudioContextState | 'interrupted' = 'suspended') {
  let state: AudioContextState | 'interrupted' = initialState
  let resumeCalls = 0
  let closeCalls = 0
  let createdCount = 0
  let currentTime = 0
  let deferredResume: (() => void) | null = null
  const gainEvents: { value: number; time: number }[] = []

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
    createOscillator() {
      return {
        type: 'square',
        frequency: { value: 440, cancelScheduledValues: () => {}, setValueAtTime: () => {} },
        connect: () => {},
        start: () => {},
        stop: () => {},
        disconnect: () => {}
      }
    }
    createGain() {
      return {
        gain: {
          value: 0,
          cancelScheduledValues: (t: number) => {
            for (let i = gainEvents.length - 1; i >= 0; i--) {
              if (gainEvents[i]!.time >= t) gainEvents.splice(i, 1)
            }
          },
          setValueAtTime: (value: number, time: number) => {
            gainEvents.push({ value, time })
          }
        },
        connect: () => {},
        disconnect: () => {}
      }
    }
    resume() {
      resumeCalls += 1
      if (deferredResume) {
        return new Promise<void>((resolve) => {
          const prev = deferredResume!
          deferredResume = () => {
            state = 'running'
            prev()
            resolve()
          }
        })
      }
      state = 'running'
      return Promise.resolve()
    }
    async close() {
      closeCalls += 1
      state = 'closed'
    }
  }

  let intervalCb: (() => void) | null = null
  const audioSession = { type: 'auto' as string }
  vi.stubGlobal('window', {
    AudioContext: FakeAudioContext,
    setInterval: (fn: () => void) => {
      intervalCb = fn
      return 1
    },
    clearInterval: () => {
      intervalCb = null
    }
  })
  vi.stubGlobal('navigator', { audioSession })

  return {
    audioSession,
    gainEvents,
    setState: (s: AudioContextState | 'interrupted') => {
      state = s
    },
    setCurrentTime: (t: number) => {
      currentTime = t
    },
    enableDeferredResume: () => {
      deferredResume = () => {}
    },
    resolveResume: () => {
      const fn = deferredResume
      deferredResume = null
      fn?.()
    },
    tickScheduler: () => intervalCb?.(),
    resumeCalls: () => resumeCalls,
    closeCalls: () => closeCalls,
    createdCount: () => createdCount
  }
}

describe('audio/retro RetroAudioBackend (iOS Safari unlock & audioSession)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not create AudioContext or touch navigator.audioSession when disabled', () => {
    const env = installFakeWindowAudio('suspended')
    const backend = new RetroAudioBackend()
    backend.setEnabled(false)
    backend.unlock()

    expect(env.createdCount()).toBe(0)
    expect(env.audioSession.type).toBe('auto')
    expect(backend.isRunning()).toBe(false)
    backend.dispose()
  })

  it('sets audioSession to playback (without overwriting play-and-record) and resumes suspended & iOS interrupted states', async () => {
    const env = installFakeWindowAudio('suspended')
    const backend = new RetroAudioBackend()

    // 1. Initial unlock from suspended -> sets playback and resumes
    backend.unlock()
    await Promise.resolve()
    expect(env.audioSession.type).toBe('playback')
    expect(backend.isRunning()).toBe(true)
    expect(env.resumeCalls()).toBe(1)

    // 2. iOS 'interrupted' state -> isRunning() becomes false, next unlock() resumes it
    env.setState('interrupted')
    expect(backend.isRunning()).toBe(false)
    backend.unlock()
    await Promise.resolve()
    expect(backend.isRunning()).toBe(true)
    expect(env.resumeCalls()).toBe(2)

    // 3. Never overwrites active 'play-and-record' session (WebRTC voice mic active)
    env.audioSession.type = 'play-and-record'
    env.setState('interrupted')
    backend.unlock()
    await Promise.resolve()
    expect(env.audioSession.type).toBe('play-and-record')
    expect(backend.isRunning()).toBe(true)

    backend.dispose()
    expect(backend.isRunning()).toBe(false)
    expect(env.closeCalls()).toBe(1)
  })

  it('deduplicates concurrent resume() calls on first tap and never leaves a stuck non-zero gain after short chime', async () => {
    const env = installFakeWindowAudio('suspended')
    env.enableDeferredResume()
    const backend = new RetroAudioBackend()

    // Simulate iOS first tap on Single Player: pointerdown + touchend + click + playEffect(4, 32)
    backend.unlock()
    backend.unlock()
    backend.unlock()
    backend.playEffect(4, 32)
    expect(env.resumeCalls()).toBe(1)

    // Resume resolves at currentTime = 0, then clock advances through the 6-note chime (~330ms)
    env.resolveResume()
    await Promise.resolve()
    await Promise.resolve()

    for (let t = 0.02; t <= 0.5; t += 0.02) {
      env.setCurrentTime(t)
      env.tickScheduler()
    }

    // Final scheduled gain event must be 0 (silence), with no stale future non-zero gain
    expect(env.gainEvents.length).toBeGreaterThan(0)
    const maxTime = Math.max(...env.gainEvents.map((e) => e.time))
    const lastEvents = env.gainEvents.filter((e) => Math.abs(e.time - maxTime) < 1e-6)
    expect(lastEvents[lastEvents.length - 1]!.value).toBe(0)

    backend.dispose()
  })
})
