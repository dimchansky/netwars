import { describe, expect, it } from 'vitest'
import { MODELS, type ModelName } from '../../src/assets/models'
import { KeyboardInput } from '../../src/input/keyboard'
import { computeModelRadius } from '../../src/render/meshes'

describe('Authentic 3D Menu Helpers & Keyboard Guards', () => {
  it('computes positive finite bounding radii for all 22 models', () => {
    for (const name of Object.keys(MODELS) as ModelName[]) {
      const r = computeModelRadius(name)
      expect(Number.isFinite(r)).toBe(true)
      expect(r).toBeGreaterThan(0.1)
    }
  })

  it('routes menu navigation keys only when !flightActive and no browser modifiers are held', () => {
    const kb = new KeyboardInput()
    const received: string[] = []
    kb.onMenuKey = (code) => {
      received.push(code)
      return true
    }

    let prevented = false
    const fire = (code: string, extra: Partial<{ repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => {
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
    expect(received).toEqual(['ArrowDown'])
    expect(prevented).toBe(true)

    // Modifier keys must NOT be hijacked (e.g. Cmd+1 tab switch, Ctrl+W close tab)
    fire('Digit1', { metaKey: true })
    fire('KeyW', { ctrlKey: true })
    fire('ArrowUp', { altKey: true })
    expect(received).toEqual(['ArrowDown'])
    expect(prevented).toBe(false)

    // F1 fires once, ignores key repeat
    fire('F1')
    fire('F1', { repeat: true })
    expect(received).toEqual(['ArrowDown', 'F1'])

    // During flight, onMenuKey must NOT fire
    kb.setFlightActive(true)
    fire('ArrowDown')
    expect(received).toEqual(['ArrowDown', 'F1'])
  })
})
