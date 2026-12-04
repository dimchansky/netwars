import { describe, expect, it } from 'vitest'
import {
  defaultHighScores,
  getHighScoreRank,
  getLevelIntroRows,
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

    // getHighScoreRank matches insertHighScore's stable descending sort (including ties)
    expect(getHighScoreRank(15000, table)).toBe(1)
    expect(getHighScoreRank(9000, table)).toBe(3) // 10000 and 9000 are >= 9000
    expect(getHighScoreRank(1001, table)).toBe(10)
    const tied = insertHighScore(table, 'tie', 9000)
    expect(tied[getHighScoreRank(9000, table) - 1]).toEqual({ initials: 'TIE', score: 9000 })
  })

  it('supports authentic 4-screen menu flow transitions and mid-campaign Esc from level_intro', () => {
    const c = new SinglePlayerCampaign(new BorlandLcgRng(1))
    expect(c.phase).toBe('title')

    c.enterBriefing()
    expect(c.phase).toBe('briefing')

    c.enterLevelSelect()
    expect(c.phase).toBe('level_select')

    c.startNewGame(3, false)
    expect(c.phase).toBe('level_intro')
    expect(c.level).toBe(3)

    // Back from initial unstarted level_intro returns to level_select
    expect(c.backFromLevelIntro()).toBe('level_select')
    expect(c.phase).toBe('level_select')
    expect(c.world).toBeNull()

    // Start, complete level 1 (score = 6000 > 1000 lowest high score), advance to level 2 intro
    c.startNewGame(1, false)
    c.beginFlight()
    c.world!.aliensLeft = 0
    c.step({})
    expect(c.phase).toBe('level_complete')
    c.advanceToNextLevel(false)
    expect(c.phase).toBe('level_intro')

    // Esc mid-campaign with qualifying score enters high_score_entry and preserves world.player.score
    expect(c.backFromLevelIntro()).toBe('high_score_entry')
    expect(c.phase).toBe('high_score_entry')
    expect(c.world?.player.score).toBe(6000)
  })

  it('computes exact Level Intro rows (500/700/1100/900 on Level 1, Pirate scaling, and Mutant swap)', () => {
    const c = new SinglePlayerCampaign(new BorlandLcgRng(1))
    c.startNewGame(1, false)
    const rowsL1 = getLevelIntroRows(c.world!)
    expect(rowsL1).toEqual([
      {
        kind: 'pirate',
        name: 'Pirate',
        count: 8,
        modelName: 'alien_pirate',
        speedFactor: 500,
        turnFactor: 24,
        shieldStrength: 2
      },
      {
        kind: 'fighter',
        name: 'Fighter',
        count: 0,
        modelName: 'alien_fighter',
        speedFactor: 700,
        turnFactor: 24,
        shieldStrength: 2
      },
      {
        kind: 'guardian',
        name: 'Guardian',
        count: 0,
        modelName: 'alien_guardian',
        speedFactor: 1100,
        turnFactor: 32,
        shieldStrength: 4
      },
      {
        kind: 'commander',
        name: 'Commander',
        count: 0,
        modelName: 'alien_commander',
        speedFactor: 900,
        turnFactor: 32,
        shieldStrength: 8
      }
    ])

    // Zero pods remaining -> row 4 swaps to Mutant / alien_mutant (src/screens.c L524-527)
    c.world!.podsLeft = 0
    const mutantRows = getLevelIntroRows(c.world!)
    expect(mutantRows[3]?.name).toBe('Mutant')
    expect(mutantRows[3]?.modelName).toBe('alien_mutant')

    // Pirate speed scales from 500 (L1-8) -> 600 (L9) -> 1000 (L13+)
    c.startNewGame(8, false)
    for (let lvl = 8; lvl < 13; lvl++) {
      c.beginFlight()
      c.world!.aliensLeft = 0
      c.step({})
      c.advanceToNextLevel(false)
      if (lvl === 8) {
        expect(getLevelIntroRows(c.world!)[0]?.speedFactor).toBe(600)
      }
    }
    expect(c.level).toBe(13)
    expect(getLevelIntroRows(c.world!)[0]?.speedFactor).toBe(1000)
  })
})
