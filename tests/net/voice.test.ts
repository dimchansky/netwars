import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  VoiceController,
  type VoiceAudioContextLike,
  type VoiceAudioElementLike
} from '../../src/net/voice'

interface FakeTrack {
  enabled: boolean
  stopped: boolean
  stop: () => void
  addEventListener: (type: string, fn: () => void) => void
  removeEventListener: (type: string, fn: () => void) => void
  fireEnded: () => void
}

function makeFakeStream(id: string, audioTrackCount = 1): {
  stream: MediaStream
  tracks: FakeTrack[]
} {
  const tracks: FakeTrack[] = []
  for (let i = 0; i < audioTrackCount; i++) {
    const listeners = new Set<() => void>()
    const t: FakeTrack = {
      enabled: true,
      stopped: false,
      stop() {
        t.stopped = true
      },
      addEventListener(type, fn) {
        if (type === 'ended') listeners.add(fn)
      },
      removeEventListener(type, fn) {
        if (type === 'ended') listeners.delete(fn)
      },
      fireEnded() {
        for (const fn of [...listeners]) fn()
      }
    }
    tracks.push(t)
  }
  const stream = {
    id,
    getAudioTracks: () => tracks,
    getTracks: () => tracks
  } as unknown as MediaStream
  return { stream, tracks }
}

function makeFakeAudio(playBehavior: () => Promise<void> = () => Promise.resolve()): {
  el: VoiceAudioElementLike
  removed: () => boolean
  playCalls: () => number
  setPlayBehavior: (fn: () => Promise<void>) => void
} {
  let isRemoved = false
  let plays = 0
  let behavior = playBehavior
  const el: VoiceAudioElementLike = {
    autoplay: false,
    playsInline: false,
    hidden: false,
    volume: 1,
    muted: false,
    paused: true,
    srcObject: null,
    play() {
      plays += 1
      return behavior().then(() => {
        el.paused = false
      })
    },
    remove() {
      isRemoved = true
    }
  }
  return {
    el,
    removed: () => isRemoved,
    playCalls: () => plays,
    setPlayBehavior: (fn) => {
      behavior = fn
    }
  }
}

function makeFakeAudioCtx(
  initialState: AudioContextState | 'interrupted' = 'running',
  initiallyAllowResume = true
): {
  ctx: VoiceAudioContextLike
  closed: () => boolean
  resumeCalls: () => number
  setAllowResume: (allow: boolean) => void
  setState: (s: AudioContextState | 'interrupted') => void
} {
  let state: AudioContextState | 'interrupted' = initialState
  let isClosed = false
  let resumes = 0
  let allowResume = initiallyAllowResume
  const ctx: VoiceAudioContextLike = {
    get state() {
      return state
    },
    async resume() {
      resumes += 1
      if (allowResume) {
        state = 'running'
      }
    },
    async close() {
      isClosed = true
      state = 'closed'
    },
    createMediaStreamSource() {
      return {
        connect: () => {},
        disconnect: () => {}
      }
    },
    createAnalyser() {
      return {
        fftSize: 256,
        getByteTimeDomainData(arr) {
          arr.fill(128)
        }
      }
    }
  }
  return {
    ctx,
    closed: () => isClosed,
    resumeCalls: () => resumes,
    setAllowResume: (allow) => {
      allowResume = allow
    },
    setState: (s) => {
      state = s
    }
  }
}

describe('net/voice VoiceController (offline)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('acquires mic on first toggleMic() with AEC/NS/AGC and uses instant soft mute on subsequent toggles', async () => {
    const { stream, tracks } = makeFakeStream('local-1')
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    const attachStream = vi.fn()
    const detachStream = vi.fn()
    const onChange = vi.fn()
    const fakeCtx = makeFakeAudioCtx('running')

    const vc = new VoiceController({
      attachStream,
      detachStream,
      onChange,
      deps: {
        getUserMedia,
        createAudioContext: () => fakeCtx.ctx,
        setIntervalFn: () => 1,
        clearIntervalFn: () => {}
      }
    })

    expect(vc.getSnapshot().micStatus).toBe('off')

    // First toggle: acquires mic and attaches to room
    await vc.toggleMic()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    })
    expect(attachStream).toHaveBeenCalledWith(stream)
    expect(vc.getSnapshot().micStatus).toBe('live')
    expect(tracks[0]!.enabled).toBe(true)

    // Second toggle: soft mute (track.enabled = false, no getUserMedia or detachStream)
    await vc.toggleMic()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(detachStream).not.toHaveBeenCalled()
    expect(tracks[0]!.enabled).toBe(false)
    expect(vc.getSnapshot().micStatus).toBe('muted')
    expect(vc.getSnapshot().selfSpeaking).toBe(false)

    // Third toggle: instant unmute
    await vc.toggleMic()
    expect(tracks[0]!.enabled).toBe(true)
    expect(vc.getSnapshot().micStatus).toBe('live')

    // dispose() stops local tracks without calling detachStream (room.leave closes links)
    vc.dispose()
    expect(tracks[0]!.stopped).toBe(true)
    expect(detachStream).not.toHaveBeenCalled()
    expect(fakeCtx.closed()).toBe(true)
  })

  it('detaches stream and resets to off when local track ends unexpectedly', async () => {
    const { stream, tracks } = makeFakeStream('local-2')
    const attachStream = vi.fn()
    const detachStream = vi.fn()
    const vc = new VoiceController({
      attachStream,
      detachStream,
      onChange: () => {},
      deps: {
        getUserMedia: async () => stream,
        createAudioContext: () => makeFakeAudioCtx().ctx,
        setIntervalFn: () => 1,
        clearIntervalFn: () => {}
      }
    })

    await vc.toggleMic()
    expect(vc.getSnapshot().micStatus).toBe('live')

    tracks[0]!.fireEnded()
    expect(detachStream).toHaveBeenCalledWith(stream)
    expect(tracks[0]!.stopped).toBe(true)
    expect(vc.getSnapshot().micStatus).toBe('off')
  })

  it('stops local tracks and reports error if attachStream throws', async () => {
    const { stream, tracks } = makeFakeStream('local-3')
    const vc = new VoiceController({
      attachStream: () => {
        throw new Error('Room stopped')
      },
      detachStream: () => {},
      onChange: () => {},
      deps: {
        getUserMedia: async () => stream
      }
    })

    await vc.toggleMic()
    expect(tracks[0]!.stopped).toBe(true)
    expect(vc.getSnapshot().micStatus).toBe('error')
    expect(vc.getSnapshot().micError).toMatch(/no longer active/i)
  })

  it('tracks autoplay rejection, recovers on unlockPlayback(), and ignores AbortError from removed audio', async () => {
    let rejectPlay: ((err: Error) => void) | null = null
    const audios: ReturnType<typeof makeFakeAudio>[] = []
    const fakeCtx = makeFakeAudioCtx('suspended', false)

    const vc = new VoiceController({
      attachStream: () => {},
      detachStream: () => {},
      onChange: () => {},
      deps: {
        createAudioElement: () => {
          const a = makeFakeAudio(
            () =>
              new Promise<void>((_res, rej) => {
                rejectPlay = rej
              })
          )
          audios.push(a)
          return a.el
        },
        createAudioContext: () => fakeCtx.ctx,
        setIntervalFn: () => 1,
        clearIntervalFn: () => {}
      }
    })

    // 1. Remote stream arrives before user gesture -> NotAllowedError -> autoplayBlocked = true
    const remote1 = makeFakeStream('rem-1')
    vc.addRemoteStream('peer-A', remote1.stream)
    expect(vc.needsPlaybackUnlock()).toBe(true) // suspended AudioContext
    rejectPlay!(Object.assign(new Error('NotAllowed'), { name: 'NotAllowedError' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(vc.getSnapshot().autoplayBlocked).toBe(true)

    // 2. First user gesture unlocks both AudioContext and blocked <audio>
    fakeCtx.setAllowResume(true)
    audios[0]!.setPlayBehavior(() => Promise.resolve())
    await vc.unlockPlayback()
    expect(vc.getSnapshot().autoplayBlocked).toBe(false)
    expect(vc.needsPlaybackUnlock()).toBe(false)
    expect(fakeCtx.resumeCalls()).toBeGreaterThan(0)

    // 3. Volume & deafen propagate immediately to remote <audio>
    vc.setVolume(0.4)
    expect(audios[0]!.el.volume).toBe(0.4)
    vc.setDeafened(true)
    expect(audios[0]!.el.muted).toBe(true)
    vc.setDeafened(false)
    expect(audios[0]!.el.muted).toBe(false)

    // 4. Removing a stream whose play() later rejects with AbortError must NOT lock autoplayBlocked
    const remote2 = makeFakeStream('rem-2')
    vc.addRemoteStream('peer-B', remote2.stream)
    const pendingReject = rejectPlay!
    vc.removeRemoteStream('peer-B', remote2.stream)
    pendingReject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(vc.getSnapshot().autoplayBlocked).toBe(false)
    expect(audios[1]!.removed()).toBe(true)

    vc.dispose()
    expect(audios[0]!.removed()).toBe(true)
  })

  it('recovers iOS interrupted AudioContext and restores audioSession on error, track.ended, and dispose', async () => {
    const audioSession = { type: 'playback' as string }
    vi.stubGlobal('navigator', { audioSession })

    // 1. Permission denial restores 'playback' instead of leaking 'play-and-record'
    const vcErr = new VoiceController({
      attachStream: () => {},
      detachStream: () => {},
      onChange: () => {},
      deps: {
        getUserMedia: async () => {
          expect(audioSession.type).toBe('play-and-record')
          throw Object.assign(new Error('Denied'), { name: 'NotAllowedError' })
        }
      }
    })
    await vcErr.toggleMic()
    expect(vcErr.getSnapshot().micStatus).toBe('error')
    expect(audioSession.type).toBe('playback')
    vcErr.dispose()

    // 2. iOS 'interrupted' AudioContext detected by needsPlaybackUnlock() and resumed by unlockPlayback()
    const { stream, tracks } = makeFakeStream('local-ios')
    const fakeCtx = makeFakeAudioCtx('running', true)
    const vc = new VoiceController({
      attachStream: () => {},
      detachStream: () => {},
      onChange: () => {},
      deps: {
        getUserMedia: async () => stream,
        createAudioContext: () => fakeCtx.ctx,
        setIntervalFn: () => 1,
        clearIntervalFn: () => {}
      }
    })
    await vc.toggleMic()
    expect(audioSession.type).toBe('play-and-record')

    fakeCtx.setState('interrupted')
    expect(vc.needsPlaybackUnlock()).toBe(true)
    await vc.unlockPlayback()
    expect(vc.needsPlaybackUnlock()).toBe(false)

    // 3. Unexpected track end restores 'playback'
    tracks[0]!.fireEnded()
    expect(audioSession.type).toBe('playback')
    vc.dispose()
  })
})
