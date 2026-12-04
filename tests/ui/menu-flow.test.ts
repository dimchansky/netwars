import { describe, expect, it } from 'vitest'
import { defaultSettings, loadSettings } from '../../src/app/settings'
import { MODELS, type ModelName } from '../../src/assets/models'
import { KeyboardInput } from '../../src/input/keyboard'
import { computeModelRadius } from '../../src/render/meshes'
import { formatKeyCodes } from '../../src/ui/screens'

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
})
