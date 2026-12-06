/**
 * Persistent WebCrypto ECDSA P-256 pilot identity store backed by @dimchansky/meshpost/identity.
 */

import { createIdentityStore, type PeerIdentity } from '@dimchansky/meshpost/identity'
import { canUseWebCrypto } from './invite'

export const PILOT_IDENTITY_STORAGE_KEY = 'netwars.identity.v1'

export const pilotIdentityStore = createIdentityStore({ key: PILOT_IDENTITY_STORAGE_KEY })

export function formatShortUserId(userId: string | null | undefined): string {
  if (!userId) return '—'
  if (userId.length <= 14) return userId
  return `${userId.slice(0, 8)}…${userId.slice(-4)}`
}

export function loadOrCreatePilotIdentity(): Promise<PeerIdentity | null> {
  if (!canUseWebCrypto()) return Promise.resolve(null)
  return pilotIdentityStore.load().catch(() => null)
}

export function regeneratePilotIdentity(): Promise<PeerIdentity | null> {
  if (!canUseWebCrypto()) return Promise.resolve(null)
  return pilotIdentityStore.rotate().catch(() => null)
}
