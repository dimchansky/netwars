import { describe, expect, it } from 'vitest'
import {
  defaultHighScores,
  insertHighScore,
  qualifiesForHighScore,
  SinglePlayerCampaign
} from '../../src/app/campaign'
import { BorlandLcgRng } from '../../src/core/rng'

describe('SinglePlayerCampaign (ch14-state.html / src/screens.c)', () => {
  it('initializes New Game with exact defaults and clamps start level to 1..8', () => {
    const c = new SinglePlayerCampaign(new BorlandLcgRng(1))
    c.startNewGame(12, false) // clamped to 8
    expect(c.level).toBe(8)
    expect(c.phase).toBe('level_intro')
    expect(c.world?.player.shields).toBe(32)
    expect(c.world?.player.missiles).toBe(16)
    expect(c.world?.player.score).toBe(0)
    expect(c.world?.podsLeft).toBe(6)
    expect(c.world?.pods.filter((p) => p !== null)).toHaveLength(6)
  })

  it('awards podsLeft * level * 1000 bonus and +8 shield heal (max 32) on level complete', () => {
    const c = new SinglePlayerCampaign(new BorlandLcgRng(1))
    c.startNewGame(2, false)
    c.beginFlight()
    expect(c.phase).toBe('playing')

    // Simulate clearing all aliens on level 2 with 4 pods surviving and 20 shields
    c.world!.aliensLeft = 0
    c.world!.podsLeft = 4
    c.world!.player.shields = 20
    c.step({})

    expect(c.phase).toBe('level_complete')
    expect(c.lastLevelSummary).toEqual({
      completedLevel: 2,
      podsSurvived: 4,
      bonusPerPod: 2000,
      totalBonus: 8000,
      newScore: 8000
    })
    expect(c.world!.player.shields).toBe(28)

    c.advanceToNextLevel(false)
    expect(c.phase).toBe('level_intro')
    expect(c.level).toBe(3)
    expect(c.world!.player.shields).toBe(28)
    expect(c.world!.player.score).toBe(8000)
  })

  it('decrements deathCountdown while dead and gates confirmAfterDeath until 0', () => {
    const c = new SinglePlayerCampaign(new BorlandLcgRng(1))
    c.startNewGame(1, false)
    c.beginFlight()
    c.world!.player.shields = 0
    c.world!.player.deathCountdown = 2
    c.world!.player.score = 5500

    c.step({})
    expect(c.world!.player.deathCountdown).toBe(1)
    expect(c.confirmAfterDeath()).toBeNull()

    c.step({})
    expect(c.world!.player.deathCountdown).toBe(0)
    expect(c.confirmAfterDeath()).toBe('high_score_entry')
    expect(c.phase).toBe('high_score_entry')

    c.submitHighScore('dim')
    expect(c.phase).toBe('title')
    expect(c.highScores.some((e) => e.initials === 'DIM' && e.score === 5500)).toBe(true)
  })

  it('uses built-in 1000..10000 default high-score table with strict > qualification', () => {
    const table = defaultHighScores()
    expect(table).toHaveLength(10)
    expect(table[0]!.score).toBe(10000)
    expect(table[9]!.score).toBe(1000)
    expect(qualifiesForHighScore(1000, table)).toBe(false)
    expect(qualifiesForHighScore(1001, table)).toBe(true)

    const updated = insertHighScore(table, 'nw', 15000)
    expect(updated[0]).toEqual({ initials: 'NW', score: 15000 })
    expect(updated).toHaveLength(10)
  })
})
