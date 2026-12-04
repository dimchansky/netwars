import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildInviteUrl,
  isValidRoomName,
  parseInviteHash
} from '../../src/net/invite'
import { fetchTurnConfig } from '../../src/net/turn'
import { formatRoomError } from '../../src/net/room'

describe('net/invite URL fragment codec', () => {
  it('validates room names against meshpost pattern', () => {
    expect(isValidRoomName('arena-1234_ok')).toBe(true)
    expect(isValidRoomName('')).toBe(false)
    expect(isValidRoomName('bad room!')).toBe(false)
    expect(isValidRoomName('a'.repeat(65))).toBe(false)
  })

  it('round-trips compact #c=... invite URL with room, password, mode, and TURN broker credentials', () => {
    const url = buildInviteUrl('https://example.com/netwars/', {
      room: 'dogfight-01',
      password: 'secret-token',
      mode: 'mqtt',
      turnUrl: 'https://turn.example.workers.dev',
      turnKey: 'api-key-123'
    })
    const hash = new URL(url).hash
    expect(hash.startsWith('#c=')).toBe(true)
    expect(hash).not.toContain('&')

    const parsed = parseInviteHash(hash)
    expect(parsed.error).toBeNull()
    expect(parsed.invite).toEqual({
      room: 'dogfight-01',
      password: 'secret-token',
      mode: 'mqtt',
      turnUrl: 'https://turn.example.workers.dev',
      turnKey: 'api-key-123'
    })

    // Omit TURN credentials in local tab mode
    const tabUrl = buildInviteUrl('https://example.com/netwars/', {
      room: 'local-01',
      mode: 'tab',
      turnUrl: 'https://turn.example.workers.dev',
      turnKey: 'api-key-123'
    })
    expect(parseInviteHash(new URL(tabUrl).hash).invite).toEqual({
      room: 'local-01',
      password: undefined,
      mode: 'tab'
    })

    // Legacy #room=... fallback remains supported
    expect(parseInviteHash('#room=legacy-room&m=tab').invite).toEqual({
      room: 'legacy-room',
      password: undefined,
      mode: 'tab'
    })
  })

  it('returns descriptive error for invalid room name in hash', () => {
    const parsed = parseInviteHash('#room=invalid%20room!')
    expect(parsed.invite).toBeNull()
    expect(parsed.error).toMatch(/Invalid room name/i)
  })
})

describe('net/turn credential broker client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('POSTs with optional Bearer token and returns iceServers', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        iceServers: [
          { urls: ['turn:turn.example.com:3478'], username: 'u', credential: 'p' }
        ]
      })
    })
    vi.stubGlobal('fetch', mockFetch)

    const servers = await fetchTurnConfig('https://turn.example.workers.dev', 'my-key')
    expect(servers).toHaveLength(1)
    expect(servers[0]!.urls).toBe('turn:turn.example.com:3478')

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [url, init] = mockFetch.mock.calls[0]!
    expect(url).toBe('https://turn.example.workers.dev/')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer my-key')
  })

  it('throws on non-OK HTTP status or missing iceServers array', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized' })
    )
    await expect(fetchTurnConfig('https://turn.example.workers.dev')).rejects.toThrow(/401/)

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ bad: true }) })
    )
    await expect(fetchTurnConfig('https://turn.example.workers.dev')).rejects.toThrow(
      /no valid ICE servers/i
    )
  })
})

describe('net/room formatRoomError', () => {
  it('formats all 5 Meshpost 0.2.0 RoomErrorCode variants into actionable notices', () => {
    expect(
      formatRoomError({ code: 'decrypt-failed', message: 'bad tag', peerId: 'peer-1' })
    ).toMatch(/password/i)
    expect(formatRoomError({ code: 'room-full', message: 'max peers' })).toMatch(/full/i)
    expect(
      formatRoomError({ code: 'ice-failed', message: 'ice failed', peerId: 'peer-2' })
    ).toMatch(/TURN/i)
    expect(
      formatRoomError({ code: 'signaling-error', message: 'all brokers failed' })
    ).toBe('Signaling error: all brokers failed')
    expect(formatRoomError({ code: 'signaling-error', message: '' })).toMatch(/unavailable/i)
    expect(formatRoomError({ code: 'media-error', message: 'track ended' })).toBe(
      'Media error: track ended'
    )
    expect(formatRoomError({ code: 'media-error', message: '' })).toMatch(/media/i)
  })
})
