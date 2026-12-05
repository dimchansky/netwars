import { beforeEach, describe, expect, it } from 'vitest'
import {
  formatShortUserId,
  getCachedPilotIdentity,
  loadOrCreatePilotIdentity,
  PILOT_IDENTITY_STORAGE_KEY,
  regeneratePilotIdentity,
  resetIdentityCacheForTests
} from '../../src/net/identity'
import {
  clearReloadState,
  consumeReloadState,
  RECLAIM_TTL_MS,
  RELOAD_STATE_STORAGE_KEY,
  saveReloadState
} from '../../src/net/reclaim'

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.get(key) ?? null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    }
  }
}

describe('net/identity & net/reclaim', () => {
  beforeEach(() => {
    resetIdentityCacheForTests()
  })

  it('persists, reloads, cryptographically verifies, and recovers from tampered storage', async () => {
    const storage = makeMemoryStorage()

    const first = await loadOrCreatePilotIdentity(storage)
    expect(first).not.toBeNull()
    expect(first!.userId).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(getCachedPilotIdentity()?.userId).toBe(first!.userId)
    expect(formatShortUserId(first!.userId)).toBe(
      `${first!.userId.slice(0, 8)}…${first!.userId.slice(-4)}`
    )

    // Reloading from intact storage returns the exact same ECDSA P-256 identity
    resetIdentityCacheForTests()
    const reloaded = await loadOrCreatePilotIdentity(storage)
    expect(reloaded?.userId).toBe(first!.userId)
    expect(reloaded?.publicKey).toBe(first!.publicKey)

    // Tamper private scalar `d` so cryptographic `(x, y)` vs `d` self-verification fails
    const raw = JSON.parse(storage.getItem(PILOT_IDENTITY_STORAGE_KEY)!) as Record<string, unknown>
    const badD = String(raw.d)
    raw.d = (badD.startsWith('A') ? 'B' : 'A') + badD.slice(1)
    storage.setItem(PILOT_IDENTITY_STORAGE_KEY, JSON.stringify(raw))

    resetIdentityCacheForTests()
    const recovered = await loadOrCreatePilotIdentity(storage)
    expect(recovered).not.toBeNull()
    expect(recovered!.userId).not.toBe(first!.userId)

    // Explicit rotation replaces persisted identity
    const rotated = await regeneratePilotIdentity(storage)
    expect(rotated).not.toBeNull()
    expect(rotated!.userId).not.toBe(recovered!.userId)
    expect(getCachedPilotIdentity()?.userId).toBe(rotated!.userId)

    resetIdentityCacheForTests()
    const afterRotateReload = await loadOrCreatePilotIdentity(storage)
    expect(afterRotateReload?.userId).toBe(rotated!.userId)
  })

  it('deduplicates concurrent default-storage loads and awaits in-flight regeneration in Node without localStorage', async () => {
    const [a, b] = await Promise.all([loadOrCreatePilotIdentity(), loadOrCreatePilotIdentity()])
    expect(a).not.toBeNull()
    expect(a?.userId).toBe(b?.userId)

    // Start fresh load + overlapping regeneration -> both resolve to the regenerated key
    resetIdentityCacheForTests()
    const loadPromise = loadOrCreatePilotIdentity()
    const regenPromise = regeneratePilotIdentity()
    const [loadedId, regenId] = await Promise.all([loadPromise, regenPromise])
    expect(regenId).not.toBeNull()
    expect(loadedId?.userId).toBe(regenId?.userId)
    expect(getCachedPilotIdentity()?.userId).toBe(regenId?.userId)
  })

  it('consumes F5 reload state at most once, enforces room/TTL/uint32 bounds, and clears cleanly', () => {
    const session = makeMemoryStorage()

    saveReloadState({ room: 'alpha-room', role: 'player', slot: 2, clock: 14 }, session)
    expect(session.getItem(RELOAD_STATE_STORAGE_KEY)).not.toBeNull()

    // Consuming once succeeds and immediately deletes sessionStorage entry (Duplicate Tab safety)
    const first = consumeReloadState('alpha-room', session)
    expect(first).not.toBeNull()
    expect(first?.role).toBe('player')
    expect(first?.slot).toBe(2)
    expect(first?.clock).toBe(14)
    expect(session.getItem(RELOAD_STATE_STORAGE_KEY)).toBeNull()
    expect(consumeReloadState('alpha-room', session)).toBeNull()

    // Mismatched room name rejects and still wipes entry
    saveReloadState({ room: 'alpha-room', role: 'spectator', slot: -1, clock: 3 }, session)
    expect(consumeReloadState('other-room', session)).toBeNull()
    expect(session.getItem(RELOAD_STATE_STORAGE_KEY)).toBeNull()

    // Expired TTL rejects
    session.setItem(
      RELOAD_STATE_STORAGE_KEY,
      JSON.stringify({
        room: 'alpha-room',
        role: 'player',
        slot: 0,
        clock: 5,
        ts: Date.now() - RECLAIM_TTL_MS - 5000
      })
    )
    expect(consumeReloadState('alpha-room', session)).toBeNull()

    // Invalid clock / slot bounds reject
    session.setItem(
      RELOAD_STATE_STORAGE_KEY,
      JSON.stringify({
        room: 'alpha-room',
        role: 'player',
        slot: 0,
        clock: 0x1_0000_0000,
        ts: Date.now()
      })
    )
    expect(consumeReloadState('alpha-room', session)).toBeNull()

    // clearReloadState removes pending state explicitly
    saveReloadState({ room: 'alpha-room', role: 'spectator', slot: -1, clock: 1 }, session)
    clearReloadState(session)
    expect(consumeReloadState('alpha-room', session)).toBeNull()
  })
})
