/**
 * Bounded per-pilot (`userId`-keyed) session voice preferences backed by sessionStorage.
 *
 * Live voice mute/volume state inside @dimchansky/meshpost/voice stays strictly `peerId`-keyed
 * so two tabs in the same browser sharing a single `localStorage` `userId` can still be adjusted
 * independently. Persisting preferences by verified `userId` in `sessionStorage` allows a pilot's
 * mute/volume choice to survive peer `F5` reloads or room reconnects within the same tab.
 */

export const VOICE_PREFS_STORAGE_KEY = 'netwars.mp.voice-prefs.v1'
export const MAX_SAVED_VOICE_PREFS = 64

export interface PeerVoicePref {
  muted: boolean
  volume: number
}

function resolveSessionStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    const s = globalThis.sessionStorage
    return typeof s?.getItem === 'function' ? s : null
  } catch {
    return null
  }
}

function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

function readAllPrefs(storage: Storage | null): Map<string, PeerVoicePref> {
  const map = new Map<string, PeerVoicePref>()
  if (!storage) return map
  let raw: string | null = null
  try {
    raw = storage.getItem(VOICE_PREFS_STORAGE_KEY)
  } catch {
    return map
  }
  if (!raw) return map
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return map
    for (const [userId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!userId || typeof val !== 'object' || val === null || Array.isArray(val)) continue
      const rec = val as Record<string, unknown>
      if (typeof rec.muted !== 'boolean') continue
      if (typeof rec.volume !== 'number' || !Number.isFinite(rec.volume)) continue
      map.set(userId, { muted: rec.muted, volume: clampVolume(rec.volume) })
    }
  } catch {
    return map
  }
  return map
}

function writeAllPrefs(map: Map<string, PeerVoicePref>, storage: Storage | null): void {
  if (!storage) return
  try {
    if (map.size === 0) {
      storage.removeItem(VOICE_PREFS_STORAGE_KEY)
      return
    }
    const obj = Object.create(null) as Record<string, PeerVoicePref>
    for (const [k, v] of map) {
      obj[k] = v
    }
    storage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore storage quota or security errors.
  }
}

export function loadPeerVoicePref(
  userId: string,
  storage?: Storage | null
): PeerVoicePref | null {
  if (!userId) return null
  const s = resolveSessionStorage(storage)
  const map = readAllPrefs(s)
  return map.get(userId) ?? null
}

export function savePeerVoicePref(
  userId: string,
  pref: PeerVoicePref,
  storage?: Storage | null
): void {
  if (!userId) return
  const s = resolveSessionStorage(storage)
  if (!s) return
  const map = readAllPrefs(s)
  const normalized: PeerVoicePref = {
    muted: Boolean(pref.muted),
    volume: clampVolume(pref.volume)
  }

  map.delete(userId)
  if (normalized.muted || normalized.volume !== 1) {
    map.set(userId, normalized)
    while (map.size > MAX_SAVED_VOICE_PREFS) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  writeAllPrefs(map, s)
}

export function clearPeerVoicePrefs(storage?: Storage | null): void {
  const s = resolveSessionStorage(storage)
  if (!s) return
  try {
    s.removeItem(VOICE_PREFS_STORAGE_KEY)
  } catch {
    // Ignore storage security errors.
  }
}
