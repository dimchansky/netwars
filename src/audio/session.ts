/**
 * Safe feature-detected wrapper for iOS Safari 16.4+/17+ `navigator.audioSession`.
 *
 * Used by `RetroAudioBackend.unlock()` to set `'playback'` (without overwriting an active
 * `'play-and-record'` WebRTC voice session managed by `@dimchansky/meshpost`'s `createVoice`)
 * so PC-speaker game audio sounds even when the iPhone Silent/Ring switch is enabled.
 */

export type IosAudioSessionType =
  | 'auto'
  | 'playback'
  | 'transient'
  | 'transient-solo'
  | 'ambient'
  | 'play-and-record'

interface NavigatorWithAudioSession {
  audioSession?: {
    type: IosAudioSessionType
  }
}

function getAudioSession(): { type: IosAudioSessionType } | null {
  if (typeof navigator === 'undefined') return null
  const session = (navigator as unknown as NavigatorWithAudioSession).audioSession
  if (!session || typeof session !== 'object') return null
  return session
}

export function getIosAudioSessionType(): IosAudioSessionType | null {
  try {
    return getAudioSession()?.type ?? null
  } catch {
    return null
  }
}

export function setIosAudioSessionType(type: IosAudioSessionType): boolean {
  try {
    const session = getAudioSession()
    if (!session) return false
    session.type = type
    return true
  } catch {
    return false
  }
}
