/**
 * Persistent WebCrypto ECDSA P-256 pilot identity manager backed by localStorage.
 *
 * Uses @dimchansky/meshpost/identity so every peer's 22-char base64url `userId`
 * is cryptographically bound to the live WebRTC DTLS session fingerprint during
 * the Meshpost room handshake (`'meshpost/1/hello:'`).
 */

import {
  createIdentity,
  exportIdentity,
  importIdentity,
  isSerializedIdentity,
  type PeerIdentity
} from '@dimchansky/meshpost/identity'
import { canUseWebCrypto } from './invite'

export const PILOT_IDENTITY_STORAGE_KEY = 'netwars.identity.v1'

let cachedIdentity: PeerIdentity | null = null
let inFlightLoad: Promise<PeerIdentity | null> | null = null
let loadEpoch = 0

function resolveLocalStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    const s = globalThis.localStorage
    return typeof s?.getItem === 'function' ? s : null
  } catch {
    return null
  }
}

export function getCachedPilotIdentity(): PeerIdentity | null {
  return cachedIdentity
}

export function formatShortUserId(userId: string | null | undefined): string {
  if (!userId) return '—'
  if (userId.length <= 14) return userId
  return `${userId.slice(0, 8)}…${userId.slice(-4)}`
}

async function loadOrGenerateFromStorage(
  targetStorage: Storage | null,
  shouldPersist: () => boolean
): Promise<PeerIdentity> {
  let raw: string | null = null
  try {
    raw = targetStorage?.getItem(PILOT_IDENTITY_STORAGE_KEY) ?? null
  } catch {
    raw = null
  }

  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isSerializedIdentity(parsed)) {
        return await importIdentity(parsed)
      }
    } catch {
      // Corrupted or tampered entry — fall through to fresh P-256 generation.
    }
  }

  const fresh = await createIdentity()
  const serialized = await exportIdentity(fresh)
  if (shouldPersist()) {
    try {
      targetStorage?.setItem(PILOT_IDENTITY_STORAGE_KEY, JSON.stringify(serialized))
    } catch {
      // Ignore QuotaExceededError / private-mode storage restrictions.
    }
  }
  return fresh
}

export function loadOrCreatePilotIdentity(storage?: Storage | null): Promise<PeerIdentity | null> {
  if (!canUseWebCrypto()) return Promise.resolve(null)

  if (storage !== undefined) {
    return loadOrGenerateFromStorage(storage, () => true).then((identity) => {
      cachedIdentity = identity
      return identity
    })
  }

  if (cachedIdentity !== null) return Promise.resolve(cachedIdentity)
  if (inFlightLoad !== null) return inFlightLoad

  const myEpoch = ++loadEpoch
  const targetStorage = resolveLocalStorage()
  const task: Promise<PeerIdentity | null> = (async () => {
    const identity = await loadOrGenerateFromStorage(targetStorage, () => myEpoch === loadEpoch)
    if (myEpoch === loadEpoch) {
      cachedIdentity = identity
      return identity
    }
    if (inFlightLoad) {
      return await inFlightLoad
    }
    return cachedIdentity ?? identity
  })()

  inFlightLoad = task
  void task.finally(() => {
    if (inFlightLoad === task) {
      inFlightLoad = null
    }
  })
  return task
}

export function regeneratePilotIdentity(storage?: Storage | null): Promise<PeerIdentity | null> {
  if (!canUseWebCrypto()) return Promise.resolve(null)

  if (storage !== undefined) {
    return (async () => {
      const fresh = await createIdentity()
      const serialized = await exportIdentity(fresh)
      cachedIdentity = fresh
      try {
        storage?.setItem(PILOT_IDENTITY_STORAGE_KEY, JSON.stringify(serialized))
      } catch {
        // Ignore storage write errors.
      }
      return fresh
    })()
  }

  const myEpoch = ++loadEpoch
  const targetStorage = resolveLocalStorage()
  const task: Promise<PeerIdentity | null> = (async () => {
    const fresh = await createIdentity()
    const serialized = await exportIdentity(fresh)
    if (myEpoch === loadEpoch) {
      cachedIdentity = fresh
      try {
        targetStorage?.setItem(PILOT_IDENTITY_STORAGE_KEY, JSON.stringify(serialized))
      } catch {
        // Ignore storage write errors.
      }
      return fresh
    }
    if (inFlightLoad) {
      return await inFlightLoad
    }
    return cachedIdentity ?? fresh
  })()

  inFlightLoad = task
  void task.finally(() => {
    if (inFlightLoad === task) {
      inFlightLoad = null
    }
  })
  return task
}

export function resetIdentityCacheForTests(): void {
  loadEpoch += 1
  cachedIdentity = null
  inFlightLoad = null
}
