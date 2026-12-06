import { describe, expect, it } from 'vitest'
import { defaultSettings, loadSettings } from '../../src/app/settings'
import { MODELS, type ModelName } from '../../src/assets/models'
import { KeyboardInput } from '../../src/input/keyboard'
import type { RoomUiSnapshot } from '../../src/net/room'
import { projectVoiceView } from '../../src/net/room-voice'
import { computeModelRadius } from '../../src/render/meshes'
import { computeMpFlightMenuStructureKey, computeMpLobbyStructureKey } from '../../src/ui/mp-views'
import {
  filterAudioInputDevices,
  formatKeyCodes,
  formatPeerVoiceBadge,
  formatRoomNotice,
  formatSignalingBadge
} from '../../src/ui/screens'

describe('Authentic 3D Menu Helpers & Keyboard Guards', () => {
  it('computes positive finite bounding radii for all 22 models', () => {
    for (const name of Object.keys(MODELS) as ModelName[]) {
      const r = computeModelRadius(name)
      expect(Number.isFinite(r)).toBe(true)
      expect(r).toBeGreaterThan(0.1)
    }
  })

  it('formats KeyboardEvent.code bindings into concise retro labels (side-aware Shift/Ctrl)', () => {
    expect(formatKeyCodes(['ArrowUp', 'KeyW'])).toBe('UP / W')
    expect(formatKeyCodes(['ShiftLeft', 'ShiftRight', 'KeyE'])).toBe('SHIFT / E')
    expect(formatKeyCodes(['ShiftLeft'])).toBe('L-SHIFT')
    expect(formatKeyCodes(['ShiftRight', 'KeyE'])).toBe('R-SHIFT / E')
    expect(formatKeyCodes(['ControlLeft', 'ControlRight'])).toBe('CTRL')
    expect(formatKeyCodes(['ControlLeft'])).toBe('L-CTRL')
    expect(formatKeyCodes(['ControlRight'])).toBe('R-CTRL')
    expect(formatKeyCodes(['NumpadAdd', 'Equal'])).toBe('NUM + / =')
    expect(formatKeyCodes([])).toBe('UNBOUND')
  })

  it('routes menu navigation keys (including Left/Right & F1 in inputs) with modifier guards', () => {
    const kb = new KeyboardInput()
    const received: string[] = []
    kb.onMenuKey = (code) => {
      received.push(code)
      return true
    }

    let prevented = false
    const fire = (
      code: string,
      extra: Partial<{
        repeat: boolean
        ctrlKey: boolean
        metaKey: boolean
        altKey: boolean
        target: EventTarget | null
      }> = {}
    ) => {
      prevented = false
      kb.onKeyDown({
        code,
        ...extra,
        preventDefault: () => {
          prevented = true
        }
      })
    }

    fire('ArrowDown')
    fire('ArrowLeft')
    fire('ArrowRight')
    expect(received).toEqual(['ArrowDown', 'ArrowLeft', 'ArrowRight'])
    expect(prevented).toBe(true)

    // Modifier keys must NOT be hijacked (e.g. Cmd+1 tab switch, Ctrl+W close tab)
    fire('Digit1', { metaKey: true })
    fire('KeyW', { ctrlKey: true })
    fire('ArrowUp', { altKey: true })
    expect(received).toEqual(['ArrowDown', 'ArrowLeft', 'ArrowRight'])
    expect(prevented).toBe(false)

    // F1 fires once even inside editable input, ignores key repeat
    const fakeInput = { tagName: 'INPUT' } as unknown as EventTarget
    fire('F1', { target: fakeInput })
    fire('F1', { target: fakeInput, repeat: true })
    expect(received).toEqual(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1'])

    // During flight, onMenuKey must NOT fire
    kb.setFlightActive(true)
    fire('ArrowDown')
    fire('F1')
    expect(received).toEqual(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1'])
  })

  it('validates persisted multiplayer room name and password and ignores legacy signaling mode in loadSettings()', () => {
    const store = new Map<string, string>()
    const origStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v)
      }
    })
    try {
      expect(defaultSettings().lastRoomName).toBe('')
      expect(defaultSettings().lastRoomPassword).toBe('')

      store.set(
        'netwars.settings.v1',
        JSON.stringify({
          lastRoomName: '  my-room_01  ',
          lastRoomPassword: `  ${'x'.repeat(80)}  `,
          lastSignalingMode: 'tab'
        })
      )
      const valid = loadSettings()
      expect(valid.lastRoomName).toBe('my-room_01')
      expect(valid.lastRoomPassword).toBe('x'.repeat(64))
      expect('lastSignalingMode' in valid).toBe(false)

      store.set(
        'netwars.settings.v1',
        JSON.stringify({
          lastRoomName: 'bad room name!!'
        })
      )
      const fallback = loadSettings()
      expect(fallback.lastRoomName).toBe('')

      // Preserves intentionally empty [] bindings, strips non-strings, and deduplicates legacy cross-action conflicts (including voiceKeyCodes)
      store.set(
        'netwars.settings.v1',
        JSON.stringify({
          keyBindings: {
            up: ['Space', 123, ''],
            fire: ['Space'],
            ctrl: []
          },
          voiceKeyCodes: ['Space', 'KeyV'],
          voiceVolume: 2.5,
          voiceDeafened: true
        })
      )
      const deduped = loadSettings()
      expect(deduped.keyBindings.up).toEqual(['Space'])
      expect(deduped.keyBindings.fire).toEqual([])
      expect(deduped.keyBindings.ctrl).toEqual([])
      expect(deduped.voiceKeyCodes).toEqual(['KeyV'])
      expect(deduped.voiceVolume).toBe(1)
      expect(deduped.voiceDeafened).toBe(true)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: origStorage
      })
    }
  })

  it('formats voice badges, filters OS pseudo-aliases, formats signaling badges, and computes stable MP view structure keys', () => {
    const voice = projectVoiceView({
      micStatus: 'live',
      micError: null,
      micStopReason: null,
      autoplayBlocked: false,
      deafened: false,
      volume: 1,
      deviceId: null,
      selfSpeaking: false,
      remotePeers: ['p1', 'p2', 'p3'],
      speakingPeers: ['p1', 'p2'],
      mutedPeers: ['p2'],
      peerVolumes: {}
    })
    expect(formatPeerVoiceBadge('p1', voice)).toBe(' ● SPEAKING')
    expect(formatPeerVoiceBadge('p2', voice)).toBe(' 🔇 MUTED')
    expect(formatPeerVoiceBadge('p3', voice)).toBe(' 🎤')
    expect(formatPeerVoiceBadge('p4', voice)).toBe('')

    const filtered = filterAudioInputDevices([
      { deviceId: 'default', label: 'Default Mic', groupId: 'g0' },
      { deviceId: 'communications', label: 'Comms Mic', groupId: 'g0' },
      { deviceId: '', label: 'Blank', groupId: '' },
      { deviceId: 'mic-a', label: 'USB Mic', groupId: 'g1' },
      { deviceId: 'mic-b', label: '', groupId: 'g2' }
    ])
    expect(filtered).toEqual([
      { deviceId: 'mic-a', label: 'USB Mic' },
      { deviceId: 'mic-b', label: 'Microphone 2' }
    ])

    const badge = formatSignalingBadge('online', [
      { transport: 'tabs', state: 'online' },
      { transport: 'mqtt', host: 'broker.test', state: 'online' },
      { transport: 'nostr', host: 'relay.test', state: 'connecting', reason: 'timeout' }
    ])
    expect(badge.text).toBe('SIGNAL: ONLINE (MQTT)')
    expect(badge.title).toContain('MQTT (broker.test): online')
    expect(badge.title).toContain('NOSTR (relay.test): connecting — timeout')

    const baseSnap: RoomUiSnapshot = {
      roomName: 'arena-9',
      selfPeerId: 'self',
      selfUserId: null,
      signalingMode: 'mqtt',
      signalingState: 'online',
      signalingTransports: [],
      encrypted: true,
      privateTopic: false,
      turnStatus: 'off',
      turnMessage: null,
      stepRateHz: 18,
      stepRateLocked: true,
      discoveryReady: true,
      selfRole: 'lobby',
      selfSlot: -1,
      slots: [null, null, null, null],
      slotScores: [0, 0, 0, 0],
      peers: [
        {
          peerId: 'p1',
          name: 'Alpha',
          userId: 'uid-1',
          role: 'player',
          slot: 0,
          lastClaimSeq: 1,
          away: false,
          silent: false,
          compatible: true,
          incompatibleReason: null,
          route: 'direct',
          rttMs: 25,
          clockOffsetMs: 0,
          lastHeardMs: 1000,
          lastStateStep: 10,
          lastScore: 0,
          sendDivider: 1
        }
      ],
      notice: null,
      voice
    }

    // Live metric changes (RTT / signalingState / away) keep Lobby structure key identical (in-place patch!)
    const key1 = computeMpLobbyStructureKey(
      { error: null, inviteUrl: '#room=arena-9' },
      baseSnap,
      true
    )
    const key2 = computeMpLobbyStructureKey(
      { error: null, inviteUrl: '#room=arena-9' },
      {
        ...baseSnap,
        signalingState: 'connecting',
        peers: [{ ...baseSnap.peers[0]!, rttMs: 99, away: true }]
      },
      true
    )
    expect(key2).toBe(key1)

    // Expanding/collapsing Connected Peers or peer name/list changes invalidate structure key (rebuild)
    const keyCollapsed = computeMpLobbyStructureKey(
      { error: null, inviteUrl: '#room=arena-9' },
      baseSnap,
      false
    )
    expect(keyCollapsed).not.toBe(key1)

    const fmKey1 = computeMpFlightMenuStructureKey(baseSnap)
    const fmKey2 = computeMpFlightMenuStructureKey({
      ...baseSnap,
      peers: [{ ...baseSnap.peers[0]!, rttMs: 120 }]
    })
    const fmKeyRenamed = computeMpFlightMenuStructureKey({
      ...baseSnap,
      peers: [{ ...baseSnap.peers[0]!, name: 'Alpha2' }]
    })
    expect(fmKey2).toBe(fmKey1)
    expect(fmKeyRenamed).not.toBe(fmKey1)

    // formatRoomNotice distinguishes unexpected hardware mic disconnect ('ended') from manual stop ('stopped')
    const endedVoice = projectVoiceView({
      ...voice,
      micStatus: 'off',
      micStopReason: 'ended'
    })
    const stoppedVoice = projectVoiceView({
      ...voice,
      micStatus: 'off',
      micStopReason: 'stopped'
    })
    expect(formatRoomNotice({ notice: null, voice: endedVoice })).toContain(
      'Microphone disconnected'
    )
    expect(formatRoomNotice({ notice: null, voice: stoppedVoice })).toBe('')
    expect(formatRoomNotice({ notice: 'Room notice', voice: endedVoice })).toBe('Room notice')
  })
})
