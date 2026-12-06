/**
 * Invite link URL fragment codec (#c=<base64url JSON>), matching @dimchansky/meshpost playground.
 * Encodes `{ r, p?, pt?, m?, ws?, tu?, tk? }` in a single `#c=...` parameter and keeps backwards
 * compatibility with legacy `#room=...&p=...&m=tab` fragments.
 */

export const ROOM_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/
export const HOSTED_ORIGIN = 'https://dimchansky.github.io'
export const HOSTED_WS_RELAYS = ['wss://meshpost-ws-relay.dimchansky.workers.dev/ws'] as const

export type SignalingMode = 'mqtt' | 'tab'

export interface InviteParams {
  room: string
  password?: string
  privateTopic?: boolean
  mode: SignalingMode
  wsUrl?: string
  turnUrl?: string
  turnKey?: string
}

export interface InviteSettingsContext {
  readonly turnBrokerUrl: string
  readonly turnAccessKey: string
  readonly wsRelayUrl: string
}

export interface NormalizedRoomInvite {
  readonly normalizedInvite: InviteParams
  readonly effectiveTurnUrl: string | undefined
  readonly effectiveTurnKey: string | undefined
  readonly rawWsUrl: string | undefined
  readonly effectivePrivateTopic: boolean
}

export interface RoomDraftSettingsContext {
  readonly lastRoomName: string
  readonly lastRoomPassword: string
  readonly lastPrivateTopic: boolean
}

export interface RoomDraftState {
  readonly draftRoom: string
  readonly draftPassword: string
  readonly draftPrivateTopic: boolean
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export function canUseWebCrypto(): boolean {
  return Boolean(globalThis.crypto?.subtle)
}

export function isValidRoomName(name: string): boolean {
  return ROOM_NAME_PATTERN.test(name)
}

/**
 * Validate and normalize an optional WebSocket signaling relay URL.
 * - Allows `wss://` (or `ws://` strictly on loopback `localhost` / `127.0.0.1` / `[::1]`).
 * - Rejects embedded credentials, `#` fragments (forbidden by WHATWG WebSocket spec), and `>256` chars.
 * - Strips any stale `?room=` query param while preserving `?token=...` access tokens.
 */
export function validateWsRelayUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 256 || trimmed.includes('#')) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.hash) return null
  const isLocalWs =
    parsed.protocol === 'ws:' &&
    (parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]')
  if (parsed.protocol !== 'wss:' && !isLocalWs) return null
  parsed.searchParams.delete('room')
  const normalized = parsed.toString()
  if (normalized.length > 256) return null
  return normalized
}

/**
 * Validate an optional TURN credential broker URL.
 * - Allows `https://` (or `http://` strictly on loopback `localhost` / `127.0.0.1` / `[::1]`).
 * - Rejects embedded credentials, `#` fragments, and `>256` chars.
 */
export function validateTurnBrokerUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 256 || trimmed.includes('#')) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.hash) return null
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]')
  if (parsed.protocol !== 'https:' && !isLocalHttp) return null
  return trimmed
}

export function generateRoomName(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `arena-${hex}`
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!)
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generateRoomPassword(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return bytesToBase64Url(bytes)
}

function toBase64Url(text: string): string {
  return bytesToBase64Url(textEncoder.encode(text))
}

function fromBase64Url(encoded: string): string {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const bin = atob(padded)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return textDecoder.decode(bytes)
}

export function encodeInviteHash(invite: InviteParams): string {
  const payload: Record<string, string | number> = { r: invite.room }
  const cleanPass = invite.password?.trim() || undefined
  if (cleanPass) {
    payload.p = cleanPass
    if (invite.privateTopic && invite.mode !== 'tab') {
      payload.pt = 1
    }
  }
  if (invite.mode === 'tab') payload.m = 'tab'
  if (invite.wsUrl && invite.mode !== 'tab') {
    const validWs = validateWsRelayUrl(invite.wsUrl)
    if (validWs && !(HOSTED_WS_RELAYS as readonly string[]).includes(validWs)) {
      payload.ws = validWs
    }
  }
  if (invite.turnUrl && invite.mode !== 'tab') {
    const validTurn = validateTurnBrokerUrl(invite.turnUrl)
    if (validTurn) {
      payload.tu = validTurn
      if (invite.turnKey) payload.tk = invite.turnKey
    }
  }
  return '#c=' + toBase64Url(JSON.stringify(payload))
}

export function parseInviteHash(hash: string): {
  invite: InviteParams | null
  error: string | null
} {
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash
  if (!trimmed) return { invite: null, error: null }

  const params = new URLSearchParams(trimmed)

  // Compact single-parameter format: #c=<base64url JSON>
  if (params.has('c')) {
    const raw = params.get('c') ?? ''
    if (!raw || raw.length > 2048) {
      return { invite: null, error: 'Invalid invite link payload.' }
    }
    try {
      const parsed = JSON.parse(fromBase64Url(raw)) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { invite: null, error: 'Invalid invite link format.' }
      }
      if (typeof parsed.r !== 'string' || !isValidRoomName(parsed.r)) {
        return {
          invite: null,
          error: 'Invalid room name in invite link (must be 1–64 letters, digits, _ or -).'
        }
      }
      if (parsed.p !== undefined && (typeof parsed.p !== 'string' || parsed.p.length > 64)) {
        return { invite: null, error: 'Invalid invite password.' }
      }
      if (
        parsed.pt !== undefined &&
        parsed.pt !== 0 &&
        parsed.pt !== 1 &&
        typeof parsed.pt !== 'boolean'
      ) {
        return { invite: null, error: 'Invalid private topic flag in invite link.' }
      }
      if (parsed.m !== undefined && parsed.m !== 'tab' && parsed.m !== 'mqtt') {
        return { invite: null, error: 'Invalid signaling mode in invite link.' }
      }
      let wsUrl: string | undefined
      if (parsed.ws !== undefined) {
        if (typeof parsed.ws !== 'string') {
          return { invite: null, error: 'Invalid Signaling WS URL in invite link.' }
        }
        if (parsed.ws.trim().length > 0) {
          const validWs = validateWsRelayUrl(parsed.ws)
          if (!validWs) {
            return { invite: null, error: 'Invalid Signaling WS URL in invite link.' }
          }
          wsUrl = validWs
        }
      }
      let turnUrl: string | undefined
      if (parsed.tu !== undefined) {
        if (typeof parsed.tu !== 'string') {
          return { invite: null, error: 'Invalid TURN URL in invite link.' }
        }
        if (parsed.tu.trim().length > 0) {
          const validTurn = validateTurnBrokerUrl(parsed.tu)
          if (!validTurn) {
            return { invite: null, error: 'Invalid TURN URL in invite link.' }
          }
          turnUrl = validTurn
        }
      }
      if (parsed.tk !== undefined && (typeof parsed.tk !== 'string' || parsed.tk.length > 128)) {
        return { invite: null, error: 'Invalid TURN API key in invite link.' }
      }
      const mode: SignalingMode = parsed.m === 'tab' ? 'tab' : 'mqtt'
      const password =
        typeof parsed.p === 'string' && parsed.p.trim().length > 0 ? parsed.p.trim() : undefined
      const privateTopic = Boolean(
        (parsed.pt === 1 || parsed.pt === true) && password && mode !== 'tab'
      )
      const turnKey =
        turnUrl && typeof parsed.tk === 'string' && parsed.tk.length > 0 ? parsed.tk : undefined
      return {
        invite: {
          room: parsed.r,
          password,
          ...(privateTopic ? { privateTopic: true } : {}),
          mode,
          ...(wsUrl && mode !== 'tab' ? { wsUrl } : {}),
          ...(turnUrl ? { turnUrl } : {}),
          ...(turnKey ? { turnKey } : {})
        },
        error: null
      }
    } catch {
      return { invite: null, error: 'Malformed invite link.' }
    }
  }

  // Legacy query-style fragment fallback: #room=...&p=...&m=tab
  const room = params.get('room')?.trim()
  if (!room) return { invite: null, error: null }

  if (!isValidRoomName(room)) {
    return {
      invite: null,
      error: 'Invalid room name in invite link (must be 1–64 letters, digits, _ or -).'
    }
  }

  const password = params.get('p')?.trim() || undefined
  const mode: SignalingMode = params.get('m') === 'tab' ? 'tab' : 'mqtt'
  return {
    invite: { room, password, mode },
    error: null
  }
}

export function buildInviteUrl(baseHref: string, invite: InviteParams): string {
  const url = new URL(baseHref)
  url.hash = encodeInviteHash(invite)
  return url.toString()
}

/**
 * Single source of truth for normalizing an invite + user settings before connecting:
 * - Strips network params (`turnUrl`, `turnKey`, `wsUrl`, `privateTopic`) in `'tab'` mode.
 * - Isolates saved `turnAccessKey` so it is never sent to a foreign invite `turnUrl`.
 * - Enforces `privateTopic` eligibility (`password && mode !== 'tab' && canCrypto`).
 * - Validates `wsUrl` for the outgoing invite while preserving `rawWsUrl` for connect-time warnings.
 */
export function normalizeRoomInvite(
  invite: InviteParams,
  settings: InviteSettingsContext,
  canCrypto: boolean
): NormalizedRoomInvite {
  const isTab = invite.mode === 'tab'
  const hasInviteTurn = Boolean(invite.turnUrl)
  const effectiveTurnUrl = isTab ? undefined : invite.turnUrl || settings.turnBrokerUrl || undefined
  const effectiveTurnKey = !effectiveTurnUrl
    ? undefined
    : hasInviteTurn && invite.turnUrl !== settings.turnBrokerUrl
      ? invite.turnKey || undefined
      : invite.turnKey || settings.turnAccessKey || undefined

  const rawWsUrl = isTab ? undefined : invite.wsUrl || settings.wsRelayUrl || undefined
  const validWsUrl = rawWsUrl ? (validateWsRelayUrl(rawWsUrl) ?? undefined) : undefined
  const cleanPassword = invite.password?.trim().slice(0, 64) || undefined
  const effectivePrivateTopic = Boolean(invite.privateTopic && cleanPassword && !isTab && canCrypto)

  const normalizedInvite: InviteParams = {
    room: invite.room,
    mode: invite.mode,
    ...(cleanPassword ? { password: cleanPassword } : {}),
    ...(effectivePrivateTopic ? { privateTopic: true } : {}),
    ...(validWsUrl ? { wsUrl: validWsUrl } : {}),
    ...(effectiveTurnUrl ? { turnUrl: effectiveTurnUrl } : {}),
    ...(effectiveTurnKey ? { turnKey: effectiveTurnKey } : {})
  }

  return {
    normalizedInvite,
    effectiveTurnUrl,
    effectiveTurnKey,
    rawWsUrl,
    effectivePrivateTopic
  }
}

/** Resolve initial room setup draft fields from optional prefill, saved room settings, or fresh random defaults. */
export function resolveInitialRoomDraft(
  settings: RoomDraftSettingsContext,
  opts: {
    prefill?: InviteParams
    canCrypto: boolean
    generateRoomName: () => string
    generateRoomPassword: () => string
  }
): RoomDraftState {
  const hasSavedRoom = settings.lastRoomName.length > 0
  const draftRoom =
    opts.prefill?.room || (hasSavedRoom ? settings.lastRoomName : opts.generateRoomName())
  const draftPassword = opts.prefill
    ? (opts.prefill.password ?? '')
    : hasSavedRoom
      ? settings.lastRoomPassword
      : opts.canCrypto
        ? opts.generateRoomPassword()
        : ''
  const draftPrivateTopic = Boolean(
    opts.canCrypto &&
    draftPassword.trim().length > 0 &&
    (opts.prefill
      ? Boolean(opts.prefill.privateTopic)
      : hasSavedRoom
        ? settings.lastPrivateTopic
        : false)
  )
  return { draftRoom, draftPassword, draftPrivateTopic }
}
