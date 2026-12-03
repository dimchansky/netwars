import { describe, expect, it } from 'vitest'
import { MODELS } from '../../src/assets/models'
import { EGA_PALETTE, UI_COLORS_MONO, UI_COLORS_NORMAL } from '../../src/assets/palette'
import { PIT_CLOCK_HZ, SOUND_TABLES, SOUND_TICK_HZ } from '../../src/assets/sounds'

describe('NetWars assets integrity', () => {
  it('contains all 22 models with valid face indices and startup scales', () => {
    const names = Object.keys(MODELS)
    expect(names).toHaveLength(22)

    const scale1Models = new Set([
      'player_ship_0',
      'player_ship_1',
      'player_ship_2',
      'player_ship_3',
      'alien_pirate',
      'alien_fighter',
      'alien_guardian',
      'alien_commander',
      'alien_mutant',
      'pod'
    ])

    for (const [name, model] of Object.entries(MODELS)) {
      if (scale1Models.has(name)) {
        expect(model.scale).toBe(1)
      } else if (name === 'title_model_a') {
        expect(model.scale).toBe(2)
      } else {
        expect(model.scale).toBe(0)
      }

      expect(model.vertices.length).toBeGreaterThan(0)
      expect(model.faces.length).toBeGreaterThan(0)

      for (const face of model.faces) {
        expect(face.color).toBeGreaterThanOrEqual(0)
        expect(face.color).toBeLessThan(16)
        expect(face.indices.length).toBeGreaterThanOrEqual(2)
        expect(face.indices.length).toBeLessThanOrEqual(5)
        for (const idx of face.indices) {
          expect(idx).toBeGreaterThanOrEqual(0)
          expect(idx).toBeLessThan(model.vertices.length)
        }
      }
    }

    expect(MODELS.title_model_b.startupOffset).toEqual([464, 384, 0])
  })

  it('has standard 16-color EGA palette with brown at index 6 and valid UI roles', () => {
    expect(EGA_PALETTE).toHaveLength(16)
    expect(EGA_PALETTE[6]).toBe('#AA5500')
    for (const role of Object.values(UI_COLORS_NORMAL)) {
      expect(role).toBeGreaterThanOrEqual(0)
      expect(role).toBeLessThan(16)
    }
    for (const role of Object.values(UI_COLORS_MONO)) {
      expect(role).toBeGreaterThanOrEqual(0)
      expect(role).toBeLessThan(16)
    }
  })

  it('has all 6 sound tables indexed by snd_tbl_0..5', () => {
    expect(SOUND_TABLES).toHaveLength(6)
    expect(SOUND_TABLES.map((t) => t.length)).toEqual([16, 8, 4, 8, 6, 10])
    expect(PIT_CLOCK_HZ).toBe(1_193_182)
    expect(SOUND_TICK_HZ).toBeCloseTo(18.2065, 4)
  })
})
