import { afterEach, describe, expect, it, vi } from 'vitest'
import { withLocalTabs } from '@dimchansky/meshpost/combine'
import { joinRoom, type RTCPeerConnectionConstructor } from '@dimchansky/meshpost/room'
import type { Discovery, Signaling, SignalingState } from '@dimchansky/meshpost/signaling'
import { tabSignaling } from '@dimchansky/meshpost/tabs'
import { fetchTurnCredentials } from '@dimchansky/meshpost/turn'
import { createVoice } from '@dimchansky/meshpost/voice'
import {
  buildInviteUrl,
  isValidRoomName,
  parseInviteHash
} from '../../src/net/invite'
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

describe('@dimchansky/meshpost 0.4.1 subpath & constructor DI integration', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('fetchTurnCredentials POSTs with Bearer token and sanitizes iceServers', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          iceServers: [{ urls: ['turn:turn.example.com:3478'], username: 'u', credential: 'p' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    vi.stubGlobal('fetch', mockFetch)

    const servers = await fetchTurnCredentials('https://turn.example.workers.dev', {
      accessKey: 'my-key',
      timeoutMs: 5000
    })
    expect(servers).toHaveLength(1)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [url, init] = mockFetch.mock.calls[0]!
    expect(url).toBe('https://turn.example.workers.dev/')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer my-key')
  })

  it('fetchTurnCredentials rejects on HTTP 401 or missing iceServers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 401 })))
    await expect(fetchTurnCredentials('https://turn.example.workers.dev')).rejects.toThrow(/401/)

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ bad: true }), { status: 200 }))
    )
    await expect(fetchTurnCredentials('https://turn.example.workers.dev')).rejects.toThrow(
      /no valid ICE servers/i
    )
  })

  it('withLocalTabs exposes primary signaling status without latching online from BroadcastChannel', async () => {
    let primaryDiscovery: Discovery | null = null
    let primaryClosed = false
    const primary: Signaling = (discovery) => {
      primaryDiscovery = discovery
      return {
        trickle: true,
        send: () => true,
        close: () => {
          primaryClosed = true
        }
      }
    }

    const states: SignalingState[] = []
    const combined = withLocalTabs(primary)
    const session = combined({
      appId: 'netwars-206',
      room: 'unit-test-room',
      self: '00000000-0000-4000-8000-000000000001',
      status: (s) => states.push(s),
      roster: () => {},
      receive: () => {}
    })

    // Let BroadcastChannel microtask settle: status must NOT turn 'online' until primary does
    await Promise.resolve()
    await Promise.resolve()
    expect(states).toEqual([])

    primaryDiscovery!.status('offline', 'mqtt down')
    expect(states).toEqual(['offline'])
    primaryDiscovery!.status('online')
    expect(states).toEqual(['offline', 'online'])

    session.close()
    expect(primaryClosed).toBe(true)
  })

  it('createVoice binds cleanly via RTCPeerConnection constructor DI without globalThis stubbing', () => {
    const NoopPeerConnection = class {
      close(): void {}
    } as unknown as RTCPeerConnectionConstructor

    const room = joinRoom('voice-unit-room', {
      appId: 'netwars-206',
      signaling: tabSignaling(),
      RTCPeerConnection: NoopPeerConnection
    })
    const voice = createVoice(room, { volume: 0.75, deafened: false })

    expect(voice.micStatus).toBe('off')
    expect(voice.deviceId).toBeNull()
    expect(voice.mutedPeers).toEqual([])
    expect(voice.volume).toBe(0.75)
    expect(voice.deafened).toBe(false)

    let changes = 0
    voice.onChange(() => {
      changes += 1
    })
    voice.setVolume(0.5)
    voice.setDeafened(true)
    expect(voice.getSnapshot().volume).toBe(0.5)
    expect(voice.getSnapshot().deafened).toBe(true)
    expect(changes).toBe(2)

    room.leave()
    // After room.leave(), voice is auto-closed so further mutations are no-ops
    voice.setVolume(0.2)
    expect(voice.volume).toBe(0.5)
  })
})

describe('net/room formatRoomError', () => {
  it('formats all 7 Meshpost 0.4.1 RoomErrorCode variants into actionable notices', () => {
    expect(
      formatRoomError({ code: 'decrypt-failed', message: 'bad tag', peerId: 'peer-1' })
    ).toMatch(/password/i)
    expect(
      formatRoomError({ code: 'clock-skew', message: 'skew > 60s' })
    ).toMatch(/clock is out of sync/i)
    expect(
      formatRoomError({ code: 'auth-failed', message: 'bad sig', peerId: 'peer-3' })
    ).toMatch(/verification/i)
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
