import { describe, expect, it } from 'vitest'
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

  it('formats KeyboardEvent.code bindings into concise retro labels', () => {
    expect(formatKeyCodes(['ArrowUp', 'KeyW'])).toBe('UP / W')
    expect(formatKeyCodes(['ShiftLeft', 'ShiftRight', 'KeyE'])).toBe('SHIFT / E')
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
})
