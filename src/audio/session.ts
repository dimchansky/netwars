/**
 * Safe feature-detected wrapper for iOS Safari 16.4+/17+ `navigator.audioSession`.
 *
 * - Setting `'playback'` lets Web Audio API sound even when the iPhone Silent/Ring switch is on.
 * - Switching to `'play-and-record'` during active WebRTC mic capture prevents conflicts with
 *   getUserMedia, and restoring the prior type on mic end/error avoids earpiece telephony routing.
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
