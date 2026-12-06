import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCodecChannel, jsonCodec } from '@dimchansky/meshpost/channel'
import { withLocalTabs } from '@dimchansky/meshpost/combine'
import { joinRoom, type RTCPeerConnectionConstructor } from '@dimchansky/meshpost/room'
import type {
  Discovery,
  Signaling,
  SignalingErrorCode,
  SignalingState,
  WebSocketConstructor
} from '@dimchansky/meshpost/signaling'
import { tabSignaling } from '@dimchansky/meshpost/tabs'
import { fetchTurnCredentials } from '@dimchansky/meshpost/turn'
import { createVoice } from '@dimchansky/meshpost/voice'
import {
  buildInviteUrl,
  HOSTED_ORIGIN,
  HOSTED_WS_RELAYS,
  isValidRoomName,
  normalizeRoomInvite,
  parseInviteHash,
  resolveInitialRoomDraft,
  validateTurnBrokerUrl,
  validateWsRelayUrl
} from '../../src/net/invite'
import { formatRoomError } from '../../src/net/room'
import {
  createTransportTracker,
  resolveNetWarsSignaling,
  type PublicTransportEvent
} from '../../src/net/signaling'
import { formatSignalingBadge } from '../../src/ui/screens'

describe('net/invite URL fragment codec', () => {
  it('validates room names against meshpost pattern', () => {
    expect(isValidRoomName('arena-1234_ok')).toBe(true)
    expect(isValidRoomName('')).toBe(false)
    expect(isValidRoomName('bad room!')).toBe(false)
    expect(isValidRoomName('a'.repeat(65))).toBe(false)
  })

  it('normalizes room invites and initial drafts with single-source privateTopic and TURN key isolation', () => {
    const settings = {
      turnBrokerUrl: 'https://my-turn.example',
      turnAccessKey: 'secret-key',
      wsRelayUrl: 'wss://relay.example/ws?room=old&token=abc'
    }

    // Foreign TURN URL never receives saved turnAccessKey; WS URL strips ?room=
    const foreign = normalizeRoomInvite(
      {
        room: 'arena-1',
        mode: 'mqtt',
        password: '  pass  ',
        privateTopic: true,
        turnUrl: 'https://other-turn.example'
      },
      settings,
      true
    )
    expect(foreign.effectiveTurnUrl).toBe('https://other-turn.example')
    expect(foreign.effectiveTurnKey).toBeUndefined()
    expect(foreign.effectivePrivateTopic).toBe(true)
    expect(foreign.normalizedInvite.wsUrl).toBe('wss://relay.example/ws?token=abc')
    expect(foreign.normalizedInvite.password).toBe('pass')

    // Non-crypto context disables privateTopic cleanly
    const noCrypto = normalizeRoomInvite(
      { room: 'arena-2', mode: 'mqtt', password: 'pass', privateTopic: true },
      settings,
      false
    )
    expect(noCrypto.effectivePrivateTopic).toBe(false)
    expect(noCrypto.normalizedInvite.privateTopic).toBeUndefined()

    // Initial draft falls back to random room+password when no saved room exists
    const freshDraft = resolveInitialRoomDraft(
      { lastRoomName: '', lastRoomPassword: '', lastPrivateTopic: false },
      {
        canCrypto: true,
        generateRoomName: () => 'arena-rand',
        generateRoomPassword: () => 'pw-rand'
      }
    )
    expect(freshDraft).toEqual({
      draftRoom: 'arena-rand',
      draftPassword: 'pw-rand',
      draftPrivateTopic: false
    })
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

  it('validates WS relay URLs (preserving ?token=, stripping ?room=, rejecting # fragments & non-loopback ws://)', () => {
    expect(validateWsRelayUrl('wss://relay.example.com/ws?token=sec-123&room=stale')).toBe(
      'wss://relay.example.com/ws?token=sec-123'
    )
    expect(validateWsRelayUrl('ws://localhost:8787/ws')).toBe('ws://localhost:8787/ws')
    expect(validateWsRelayUrl('ws://127.0.0.1:4173/ws')).toBe('ws://127.0.0.1:4173/ws')
    expect(validateWsRelayUrl('ws://[::1]:4173/ws')).toBe('ws://[::1]:4173/ws')

    expect(validateWsRelayUrl('')).toBeNull()
    expect(validateWsRelayUrl('   ')).toBeNull()
    expect(validateWsRelayUrl('ws://relay.example.com/ws')).toBeNull()
    expect(validateWsRelayUrl('https://relay.example.com/ws')).toBeNull()
    expect(validateWsRelayUrl('wss://user:pass@relay.example.com/ws')).toBeNull()
    expect(validateWsRelayUrl('wss://relay.example.com/ws#frag')).toBeNull()
    expect(validateWsRelayUrl('wss://relay.example.com/ws#')).toBeNull()
    expect(validateWsRelayUrl('wss://relay.example.com/' + 'a'.repeat(260))).toBeNull()
  })

  it('validates TURN broker URLs (allows https:// and loopback http://, rejects unsafe schemes/credentials/fragments)', () => {
    expect(validateTurnBrokerUrl('https://turn.example.workers.dev')).toBe(
      'https://turn.example.workers.dev'
    )
    expect(validateTurnBrokerUrl('http://localhost:8787/turn')).toBe('http://localhost:8787/turn')
    expect(validateTurnBrokerUrl('http://127.0.0.1:8787/turn')).toBe('http://127.0.0.1:8787/turn')
    expect(validateTurnBrokerUrl('http://[::1]:8787/turn')).toBe('http://[::1]:8787/turn')

    expect(validateTurnBrokerUrl('')).toBeNull()
    expect(validateTurnBrokerUrl('javascript:alert(1)')).toBeNull()
    expect(validateTurnBrokerUrl('http://remote-turn.example/turn')).toBeNull()
    expect(validateTurnBrokerUrl('https://user:pass@turn.example/turn')).toBeNull()
    expect(validateTurnBrokerUrl('https://turn.example/turn#frag')).toBeNull()
    expect(validateTurnBrokerUrl('https://turn.example/' + 'a'.repeat(260))).toBeNull()

    const badTurn =
      '#c=' +
      btoa(JSON.stringify({ r: 'bad-turn', tu: 'javascript:alert(1)' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    const parsedBadTurn = parseInviteHash(badTurn)
    expect(parsedBadTurn.invite).toBeNull()
    expect(parsedBadTurn.error).toMatch(/Invalid TURN URL/i)
  })

  it('round-trips custom wsUrl in #c=, omits built-in HOSTED_WS_RELAYS and m=tab wsUrl, and rejects invalid ws', () => {
    const customUrl = buildInviteUrl('https://example.com/netwars/', {
      room: 'dogfight-ws',
      mode: 'mqtt',
      wsUrl: 'wss://custom-relay.example.com/ws?token=abc'
    })
    expect(parseInviteHash(new URL(customUrl).hash).invite).toEqual({
      room: 'dogfight-ws',
      password: undefined,
      mode: 'mqtt',
      wsUrl: 'wss://custom-relay.example.com/ws?token=abc'
    })

    // Built-in hosted WS relay is never redundantly encoded into #c=
    const hostedInviteUrl = buildInviteUrl('https://dimchansky.github.io/netwars/', {
      room: 'hosted-room',
      mode: 'mqtt',
      wsUrl: HOSTED_WS_RELAYS[0]
    })
    expect(parseInviteHash(new URL(hostedInviteUrl).hash).invite).toEqual({
      room: 'hosted-room',
      password: undefined,
      mode: 'mqtt'
    })

    // Crafted #c= with m=tab + ws ignores wsUrl cleanly
    const craftedTab =
      '#c=' +
      btoa(JSON.stringify({ r: 'tab-room', m: 'tab', ws: 'wss://custom-relay.example.com/ws' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    expect(parseInviteHash(craftedTab).invite).toEqual({
      room: 'tab-room',
      password: undefined,
      mode: 'tab'
    })

    // Invalid ws in #c= returns descriptive error
    const badWs =
      '#c=' +
      btoa(JSON.stringify({ r: 'bad-ws', ws: 'http://insecure.example.com' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    const parsedBad = parseInviteHash(badWs)
    expect(parsedBad.invite).toBeNull()
    expect(parsedBad.error).toMatch(/Invalid Signaling WS URL/i)
  })

  it('round-trips privateTopic (pt: 1) in #c=, trims whitespace passwords, and omits pt without password or in m=tab', () => {
    const stealthUrl = buildInviteUrl('https://dimchansky.github.io/netwars/', {
      room: 'stealth-01',
      password: '  top-secret  ',
      privateTopic: true,
      mode: 'mqtt'
    })
    const parsedStealth = parseInviteHash(new URL(stealthUrl).hash)
    expect(parsedStealth.error).toBeNull()
    expect(parsedStealth.invite).toEqual({
      room: 'stealth-01',
      password: 'top-secret',
      privateTopic: true,
      mode: 'mqtt'
    })

    // Omit pt when password is empty/whitespace or mode === 'tab'
    const noPassUrl = buildInviteUrl('https://dimchansky.github.io/netwars/', {
      room: 'open-01',
      password: '   ',
      privateTopic: true,
      mode: 'mqtt'
    })
    expect(parseInviteHash(new URL(noPassUrl).hash).invite).toEqual({
      room: 'open-01',
      password: undefined,
      mode: 'mqtt'
    })

    const tabStealthUrl = buildInviteUrl('https://dimchansky.github.io/netwars/', {
      room: 'tab-01',
      password: 'secret',
      privateTopic: true,
      mode: 'tab'
    })
    expect(parseInviteHash(new URL(tabStealthUrl).hash).invite).toEqual({
      room: 'tab-01',
      password: 'secret',
      mode: 'tab'
    })

    // Invalid pt value returns descriptive error
    const badPt =
      '#c=' +
      btoa(JSON.stringify({ r: 'bad-pt', p: 'secret', pt: 'yes' }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    const parsedBadPt = parseInviteHash(badPt)
    expect(parsedBadPt.invite).toBeNull()
    expect(parsedBadPt.error).toMatch(/Invalid private topic/i)
  })
})

describe('@dimchansky/meshpost 0.7.0 subpath, transport diagnostics & constructor DI integration', () => {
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
    expect(voice.micStopReason).toBeNull()
    expect(voice.deviceId).toBeNull()
    expect(voice.mutedPeers).toEqual([])
    expect(voice.volume).toBe(0.75)
    expect(voice.deafened).toBe(false)

    // Meshpost 0.7.0 exposes maxPayloadBytes = 16384 - 1 - utf8(name).length on CodecChannel
    const stateCh = createCodecChannel(room, 'nw-state', jsonCodec())
    expect(stateCh.maxPayloadBytes).toBe(16384 - 1 - 'nw-state'.length)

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

  it('resolveNetWarsSignaling gates Cloudflare WS fast-path by origin, isolates invalid customWsUrl, and pools Nostr :443 failover', async () => {
    const openedUrls: string[] = []

    const MockWebSocket = class {
      static readonly CONNECTING = 0
      static readonly OPEN = 1
      static readonly CLOSING = 2
      static readonly CLOSED = 3
      readyState = 0
      binaryType = 'arraybuffer'
      onopen: ((ev: unknown) => void) | null = null
      onmessage: ((ev: { data: unknown }) => void) | null = null
      onerror: ((ev: unknown) => void) | null = null
      onclose: ((ev: unknown) => void) | null = null

      constructor(public readonly url: string) {
        openedUrls.push(url)
        queueMicrotask(() => {
          if (this.readyState !== 0) return
          // Simulate corporate Wi-Fi blocking MQTT brokers while port-443 Nostr succeeds
          if (
            url.includes('mqtt') ||
            url.includes('emqx') ||
            url.includes('hivemq') ||
            url.includes('mosquitto')
          ) {
            this.readyState = 3
            this.onerror?.({ type: 'error' })
            this.onclose?.({ type: 'close' })
            return
          }
          this.readyState = 1
          this.onopen?.({ type: 'open' })
        })
      }

      send(data: unknown): void {
        if (typeof data !== 'string') return
        // Reply EOSE to NIP-01 Nostr REQ so nostrSignaling transitions online
        if (data.startsWith('["REQ"')) {
          const parsed = JSON.parse(data) as [string, string]
          const subId = parsed[1]
          queueMicrotask(() => {
            if (this.readyState === 1) {
              this.onmessage?.({ data: JSON.stringify(['EOSE', subId]) })
            }
          })
        } else if (data.includes('"type":"join"')) {
          queueMicrotask(() => {
            if (this.readyState === 1) {
              this.onmessage?.({ data: JSON.stringify({ type: 'roster', peers: [] }) })
            }
          })
        }
      }

      close(): void {
        this.readyState = 3
      }
    } as unknown as WebSocketConstructor

    // 1. Hosted GitHub Pages origin includes wss://meshpost-ws-relay.dimchansky.workers.dev/ws
    //    and reports per-transport health via onTransportChange
    const statesHosted: SignalingState[] = []
    const errorsHosted: SignalingErrorCode[] = []
    const transportEvents: PublicTransportEvent[] = []
    const hosted = resolveNetWarsSignaling({
      mode: 'mqtt',
      currentOrigin: HOSTED_ORIGIN,
      WebSocket: MockWebSocket,
      onTransportChange: (ev) => transportEvents.push(ev)
    })
    expect(hosted.warning).toBeNull()
    const sessionHosted = hosted.signaling({
      appId: 'netwars-206',
      room: 'pool-hosted',
      self: '00000000-0000-4000-8000-000000000010',
      status: (s) => statesHosted.push(s),
      error: (code) => errorsHosted.push(code),
      roster: () => {},
      receive: () => {}
    })
    try {
      for (let i = 0; i < 8; i++) await Promise.resolve()
      expect(
        openedUrls.some((u) =>
          u.startsWith('wss://meshpost-ws-relay.dimchansky.workers.dev/ws?room=')
        )
      ).toBe(true)
      expect(statesHosted).toContain('online')
      // Even though all MQTT brokers failed, pooled Nostr/WS prevented any false 'signaling-error'!
      expect(errorsHosted).toEqual([])
      expect(transportEvents.some((e) => e.transport === 'ws' && e.state === 'online')).toBe(true)
      expect(transportEvents.some((e) => e.transport === 'nostr' && e.state === 'online')).toBe(
        true
      )
      expect(transportEvents.some((e) => e.transport === 'mqtt' && e.state === 'offline')).toBe(
        true
      )
    } finally {
      sessionHosted.close()
    }

    // 2. Localhost origin omits HOSTED_WS_RELAYS and fault-isolates invalid customWsUrl
    openedUrls.length = 0
    const statesLocal: SignalingState[] = []
    const errorsLocal: SignalingErrorCode[] = []
    const local = resolveNetWarsSignaling({
      mode: 'mqtt',
      currentOrigin: 'http://localhost:5173',
      customWsUrl: 'http://not-a-ws-url.example.com',
      WebSocket: MockWebSocket
    })
    expect(local.warning).toMatch(/Ignored invalid Signaling WS URL/i)
    const sessionLocal = local.signaling({
      appId: 'netwars-206',
      room: 'pool-local',
      self: '00000000-0000-4000-8000-000000000011',
      status: (s) => statesLocal.push(s),
      error: (code) => errorsLocal.push(code),
      roster: () => {},
      receive: () => {}
    })
    try {
      for (let i = 0; i < 8; i++) await Promise.resolve()
      expect(openedUrls.some((u) => u.includes('meshpost-ws-relay.dimchansky.workers.dev'))).toBe(
        false
      )
      // Port-443 Nostr alone brings the pool online with zero signaling-error
      expect(statesLocal).toContain('online')
      expect(errorsLocal).toEqual([])
    } finally {
      sessionLocal.close()
    }

    // 3. Valid customWsUrl on HOSTED_ORIGIN prepends custom WS URL and deduplicates HOSTED_WS_RELAYS
    openedUrls.length = 0
    const customHosted = resolveNetWarsSignaling({
      mode: 'mqtt',
      currentOrigin: HOSTED_ORIGIN,
      customWsUrl: 'wss://custom.example.com/ws?token=xyz',
      WebSocket: MockWebSocket
    })
    expect(customHosted.warning).toBeNull()
    const sessionCustom = customHosted.signaling({
      appId: 'netwars-206',
      room: 'pool-custom',
      self: '00000000-0000-4000-8000-000000000012',
      status: () => {},
      error: () => {},
      roster: () => {},
      receive: () => {}
    })
    try {
      for (let i = 0; i < 4; i++) await Promise.resolve()
      const customIdx = openedUrls.findIndex((u) =>
        u.startsWith('wss://custom.example.com/ws?token=xyz')
      )
      const hostedIdx = openedUrls.findIndex((u) =>
        u.startsWith('wss://meshpost-ws-relay.dimchansky.workers.dev/ws?room=')
      )
      expect(customIdx).toBeGreaterThanOrEqual(0)
      expect(hostedIdx).toBeGreaterThan(customIdx)
    } finally {
      sessionCustom.close()
    }

    // 4. privateTopic: true + password derives HKDF ?room=p_<privateId> WS shard
    openedUrls.length = 0
    const stealthHosted = resolveNetWarsSignaling({
      mode: 'mqtt',
      currentOrigin: HOSTED_ORIGIN,
      privateTopic: true,
      WebSocket: MockWebSocket
    })
    const sessionStealth = stealthHosted.signaling({
      appId: 'netwars-206',
      room: 'pool-stealth',
      password: 'shared-secret-password',
      self: '00000000-0000-4000-8000-000000000013',
      status: () => {},
      error: () => {},
      roster: () => {},
      receive: () => {}
    })
    try {
      await vi.waitFor(() => {
        expect(
          openedUrls.some((u) =>
            u.startsWith('wss://meshpost-ws-relay.dimchansky.workers.dev/ws?room=p_')
          )
        ).toBe(true)
      })
    } finally {
      sessionStealth.close()
    }
    // 5. tab mode wraps tabSignaling() with observeSignaling() so onTransportChange reports 'tabs'
    const tabEvents: PublicTransportEvent[] = []
    const tabResolved = resolveNetWarsSignaling({
      mode: 'tab',
      onTransportChange: (ev) => tabEvents.push(ev)
    })
    const sessionTab = tabResolved.signaling({
      appId: 'netwars-206',
      room: 'pool-tab',
      self: '00000000-0000-4000-8000-000000000014',
      status: () => {},
      roster: () => {},
      receive: () => {}
    })
    try {
      for (let i = 0; i < 4; i++) await Promise.resolve()
      expect(tabEvents.some((e) => e.transport === 'tabs' && e.state === 'online')).toBe(true)
    } finally {
      sessionTab.close()
    }
  })

  it('formatSignalingBadge deduplicates multi-WS transports, hides tabs in internet mode, and includes host/reason in tooltip', () => {
    const multi = formatSignalingBadge('online', [
      {
        transport: 'ws',
        host: 'custom.example.com',
        state: 'closed',
        reason: 'WebSocket signaling handshake timed out'
      },
      { transport: 'ws', host: 'relay.example.dev', state: 'online' },
      { transport: 'mqtt', state: 'offline' },
      { transport: 'nostr', state: 'online' },
      { transport: 'tabs', state: 'online' }
    ])
    expect(multi.text).toBe('SIGNAL: ONLINE (WS·NOSTR)')
    expect(multi.title).toContain(
      'WS (custom.example.com): closed — WebSocket signaling handshake timed out'
    )
    expect(multi.title).toContain('WS (relay.example.dev): online')
    expect(multi.title).toContain('MQTT: offline')
    expect(multi.title).toContain('NOSTR: online')
    expect(multi.title).toContain('TABS: online')

    // Tab-only mode shows (TABS)
    expect(formatSignalingBadge('online', [{ transport: 'tabs', state: 'online' }])).toEqual({
      text: 'SIGNAL: ONLINE (TABS)',
      title: 'TABS: online'
    })

    // Offline internet room never contradicts badge with (TABS)
    const offline = formatSignalingBadge('offline', [
      { transport: 'mqtt', state: 'offline' },
      { transport: 'tabs', state: 'online' }
    ])
    expect(offline.text).toBe('SIGNAL: OFFLINE')

    // Empty transport list (DI/mock signaling) falls back cleanly
    expect(formatSignalingBadge('online', [])).toEqual({
      text: 'SIGNAL: ONLINE',
      title: ''
    })
  })

  it('createTransportTracker strips query secrets to host-only and tracks multiple WS relays independently', () => {
    const tracker = createTransportTracker()
    tracker.record({
      transport: 'ws',
      url: 'wss://relay-a.example.com/ws?token=super-secret-123',
      state: 'online'
    })
    tracker.record({
      transport: 'ws',
      url: 'wss://relay-b.example.dev/ws?key=hidden-456',
      state: 'closed',
      reason: 'WebSocket signaling handshake timed out'
    })
    tracker.record({ transport: 'nostr', state: 'online' })

    const items = tracker.list()
    expect(items).toEqual([
      { transport: 'ws', host: 'relay-a.example.com', state: 'online' },
      {
        transport: 'ws',
        host: 'relay-b.example.dev',
        state: 'closed',
        reason: 'WebSocket signaling handshake timed out'
      },
      { transport: 'nostr', state: 'online' }
    ])
    const serialized = JSON.stringify(items)
    expect(serialized).not.toContain('super-secret-123')
    expect(serialized).not.toContain('hidden-456')

    tracker.clear()
    expect(tracker.list()).toEqual([])
  })
})

describe('net/room formatRoomError', () => {
  it('formats all 7 Meshpost 0.6.0 RoomErrorCode variants into actionable notices', () => {
    expect(
      formatRoomError({ code: 'decrypt-failed', message: 'bad tag', peerId: 'peer-1' })
    ).toMatch(/password/i)
    expect(formatRoomError({ code: 'clock-skew', message: 'skew > 60s' })).toMatch(
      /clock is out of sync/i
    )
    expect(formatRoomError({ code: 'auth-failed', message: 'bad sig', peerId: 'peer-3' })).toMatch(
      /verification/i
    )
    expect(formatRoomError({ code: 'room-full', message: 'max peers' })).toMatch(/full/i)
    expect(
      formatRoomError({ code: 'ice-failed', message: 'ice failed', peerId: 'peer-2' })
    ).toMatch(/TURN/i)
    expect(formatRoomError({ code: 'signaling-error', message: 'all brokers failed' })).toBe(
      'Signaling error: all brokers failed'
    )
    expect(formatRoomError({ code: 'signaling-error', message: '' })).toMatch(/unavailable/i)
    expect(formatRoomError({ code: 'media-error', message: 'track ended' })).toBe(
      'Media error: track ended'
    )
    expect(formatRoomError({ code: 'media-error', message: '' })).toMatch(/media/i)
  })
})
