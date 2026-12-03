import { describe, expect, it } from 'vitest'
import { SCREEN_ORIGIN_X, SCREEN_ORIGIN_Y } from '../../src/core/constants'
import { computeMouseTurnRates } from '../../src/core/player'

describe('Mouse flight-box steering (ch04-motion.html / control.c)', () => {
  it('returns zero rates at the startup park position (origin - 4, origin - 4)', () => {
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X - 4, SCREEN_ORIGIN_Y - 4)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })
  })

  it('matches the exact zero bands (dx in -8..0, dy in -8..-1) and step scaling', () => {
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X - 8, SCREEN_ORIGIN_Y - 8)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X, SCREEN_ORIGIN_Y - 1)).toEqual({
      pitchRate: 0,
      yawRate: 0
    })
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X + 1, SCREEN_ORIGIN_Y)).toEqual({
      pitchRate: 1,
      yawRate: 1
    })
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X - 9, SCREEN_ORIGIN_Y - 9)).toEqual({
      pitchRate: -1,
      yawRate: -1
    })
    expect(computeMouseTurnRates(SCREEN_ORIGIN_X + 20, SCREEN_ORIGIN_Y + 16)).toEqual({
      pitchRate: 5,
      yawRate: 3
    })
  })
})
