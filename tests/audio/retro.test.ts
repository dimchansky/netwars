import { afterEach, describe, expect, it, vi } from 'vitest'
import { RetroAudioBackend } from '../../src/audio/retro'

function installFakeWindowAudio(initialState: AudioContextState | 'interrupted' = 'suspended') {
  let state: AudioContextState | 'interrupted' = initialState
  let resumeCalls = 0
  let closeCalls = 0
  let createdCount = 0

  class FakeAudioContext {
    currentTime = 1.0
    destination = {}
    constructor() {
      createdCount += 1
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
        gain: { value: 0, cancelScheduledValues: () => {}, setValueAtTime: () => {} },
        connect: () => {},
        disconnect: () => {}
      }
    }
    async resume() {
      resumeCalls += 1
      state = 'running'
    }
    async close() {
      closeCalls += 1
      state = 'closed'
    }
  }

  const audioSession = { type: 'auto' as string }
  vi.stubGlobal('window', {
    AudioContext: FakeAudioContext,
    setInterval: () => 1,
    clearInterval: () => {}
  })
  vi.stubGlobal('navigator', { audioSession })

  return {
    audioSession,
    setState: (s: AudioContextState | 'interrupted') => {
      state = s
    },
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
})
