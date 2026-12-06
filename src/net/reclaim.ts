/**
 * Duplicate-Tab-safe, Lamport-safe per-tab F5 reload reclaim state (`sessionStorage`).
 *
 * Written strictly on `pagehide` when `!event.persisted` (so browser "Duplicate Tab"
 * never clones an active pilot's slot claim into a second live tab) and consumed
 * synchronously once when `NetWarsRoom` is constructed.
 */

export const RELOAD_STATE_STORAGE_KEY = 'netwars.mp.reclaim.v1'
export const RECLAIM_TTL_MS = 60_000

export interface SavedReloadState {
  room: string
  role: 'player' | 'spectator'
  slot: number
  clock: number
  ts: number
}

export function resolveSessionStorage(explicitStorage?: Storage | null): Storage | null {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    const s = globalThis.sessionStorage
    return typeof s?.getItem === 'function' ? s : null
  } catch {
    return null
  }
}

export function saveReloadState(
  state: Omit<SavedReloadState, 'ts'>,
  storage?: Storage | null
): void {
  const s = resolveSessionStorage(storage)
  if (!s || !state.room) return
  if (state.role !== 'player' && state.role !== 'spectator') return
  if (
    state.role === 'player' &&
    (!Number.isInteger(state.slot) || state.slot < 0 || state.slot > 3)
  ) {
    return
  }
  const clock = Number.isFinite(state.clock)
    ? Math.max(0, Math.min(0xffff_ffff, Math.floor(state.clock)))
    : 0
  const payload: SavedReloadState = {
    room: state.room,
    role: state.role,
    slot: state.role === 'player' ? state.slot : -1,
    clock,
    ts: Date.now()
  }
  try {
    s.setItem(RELOAD_STATE_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage quota or security errors.
  }
}

export function consumeReloadState(
  roomName: string,
  storage?: Storage | null
): SavedReloadState | null {
  const s = resolveSessionStorage(storage)
  if (!s) return null

  let raw: string | null = null
  try {
    raw = s.getItem(RELOAD_STATE_STORAGE_KEY)
    s.removeItem(RELOAD_STATE_STORAGE_KEY)
  } catch {
    return null
  }
  if (!raw) return null

  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const rec = parsed as Record<string, unknown>
    if (rec.room !== roomName) return null
    if (rec.role !== 'player' && rec.role !== 'spectator') return null
    if (typeof rec.slot !== 'number' || !Number.isInteger(rec.slot)) return null
    if (rec.role === 'player' ? rec.slot < 0 || rec.slot > 3 : rec.slot !== -1) return null
    if (
      typeof rec.clock !== 'number' ||
      !Number.isInteger(rec.clock) ||
      rec.clock < 0 ||
      rec.clock > 0xffff_ffff
    ) {
      return null
    }
    if (
      typeof rec.ts !== 'number' ||
      !Number.isFinite(rec.ts) ||
      Math.abs(Date.now() - rec.ts) > RECLAIM_TTL_MS
    ) {
      return null
    }
    return {
      room: rec.room,
      role: rec.role,
      slot: rec.slot,
      clock: rec.clock,
      ts: rec.ts
    }
  } catch {
    return null
  }
}

export function clearReloadState(storage?: Storage | null): void {
  const s = resolveSessionStorage(storage)
  if (!s) return
  try {
    s.removeItem(RELOAD_STATE_STORAGE_KEY)
  } catch {
    // Ignore storage security errors.
  }
}
