/**
 * Pure single-player campaign state machine & local high-score table.
 * Sources: src/main.c, src/screens.c, docs/how-netwars-works/ch14-state.html.
 */

import type { ModelName } from '../assets/models'
import { ALIEN_BASE_SPECS } from '../core/aliens'
import {
  addScore,
  identityOrientation,
  POD_MAX_TURN,
  RADAR_ZOOM_DEFAULT,
  SHIELD_MAX
} from '../core/constants'
import { BorlandLcgRng, type Rng } from '../core/rng'
import { stepSinglePlayer } from '../core/step'
import type {
  AlienKind,
  FlashKind,
  FrameKeyMap,
  PodState,
  SinglePlayerWorldState
} from '../core/types'
import { setupLevel } from '../core/world'
import type { MouseSteeringInput } from '../core/player'

export const MIN_START_LEVEL = 1
export const MAX_START_LEVEL = 8

export type CampaignPhase =
  | 'title'
  | 'briefing'
  | 'level_select'
  | 'level_intro'
  | 'playing'
  | 'paused'
  | 'level_complete'
  | 'high_score_entry'

export interface LevelIntroRow {
  readonly kind: AlienKind
  readonly name: string
  readonly count: number
  readonly modelName: ModelName
  readonly speedFactor: number
  readonly turnFactor: number
  readonly shieldStrength: number
}

const LEVEL_INTRO_ORDER: readonly {
  readonly kind: AlienKind
  readonly name: string
  readonly model: ModelName
}[] = [
  { kind: 'pirate', name: 'Pirate', model: 'alien_pirate' },
  { kind: 'fighter', name: 'Fighter', model: 'alien_fighter' },
  { kind: 'guardian', name: 'Guardian', model: 'alien_guardian' },
  { kind: 'commander', name: 'Commander', model: 'alien_commander' }
]

/**
 * Build the 4 authentic Level Intro rows (src/screens.c L518-553):
 * - Speed Factor is raw speed (maxSpeed * 4: 500, 700, 1100, 900 on Level 1)
 * - Turn Factor is maxTurn (24, 24, 32, 32)
 * - Shield Strength is hitPoints (2, 2, 4, 8)
 * - Row 4 displays Mutant / alien_mutant when podsLeft === 0
 */
export function getLevelIntroRows(world: SinglePlayerWorldState): LevelIntroRow[] {
  return LEVEL_INTRO_ORDER.map((entry, idx) => {
    const base = ALIEN_BASE_SPECS[idx]!
    const maxSpeed = idx === 0 ? world.pirateMaxSpeed : base.maxSpeed
    const isMutantRow = idx === 3 && world.podsLeft === 0
    return {
      kind: entry.kind,
      name: isMutantRow ? 'Mutant' : entry.name,
      count: world.alienCounts[idx] ?? 0,
      modelName: isMutantRow ? 'alien_mutant' : entry.model,
      speedFactor: Math.round(maxSpeed * 4),
      turnFactor: base.maxTurn,
      shieldStrength: base.hitPoints
    }
  })
}

export interface HighScoreEntry {
  initials: string
  score: number
}

const HIGHSCORE_STORAGE_KEY = 'netwars.highscores.v1'

/** Default NetWars built-in table: 10 entries 1000..10000 descending (ch14-state.html L328). */
export function defaultHighScores(): HighScoreEntry[] {
  return Array.from({ length: 10 }, (_, idx) => ({
    initials: '---',
    score: (10 - idx) * 1000
  }))
}

function resolveHighScoreStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function loadHighScores(
  storage: Storage | null = resolveHighScoreStorage()
): HighScoreEntry[] {
  if (!storage) return defaultHighScores()
  try {
    const raw = storage.getItem(HIGHSCORE_STORAGE_KEY)
    if (!raw) return defaultHighScores()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || parsed.length !== 10) return defaultHighScores()
    return parsed
      .map((e) => ({
        initials:
          typeof (e as HighScoreEntry).initials === 'string'
            ? (e as HighScoreEntry).initials.slice(0, 3).toUpperCase()
            : '---',
        score:
          typeof (e as HighScoreEntry).score === 'number' &&
          Number.isFinite((e as HighScoreEntry).score)
            ? Math.max(0, Math.floor((e as HighScoreEntry).score))
            : 0
      }))
      .sort((a, b) => b.score - a.score)
  } catch {
    return defaultHighScores()
  }
}

export function saveHighScores(
  scores: readonly HighScoreEntry[],
  storage: Storage | null = resolveHighScoreStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(HIGHSCORE_STORAGE_KEY, JSON.stringify(scores))
  } catch {
    // Ignore storage errors
  }
}

/** Qualifies if strictly greater than the lowest (10th) entry (src/screens.c L315). */
export function qualifiesForHighScore(score: number, table: readonly HighScoreEntry[]): boolean {
  const lowest = table[table.length - 1]?.score ?? 0
  return score > lowest
}

/**
 * 1-based rank (1..10) where `score` will land after `insertHighScore()`'s stable descending sort.
 * Ties land after existing equal entries, matching `Array.prototype.sort((a, b) => b.score - a.score)`.
 */
export function getHighScoreRank(score: number, table: readonly HighScoreEntry[]): number {
  const higherOrEqual = table.filter((e) => e.score >= score).length
  return Math.max(1, Math.min(10, higherOrEqual + 1))
}

export function insertHighScore(
  table: readonly HighScoreEntry[],
  initials: string,
  score: number
): HighScoreEntry[] {
  const clean = initials.trim().toUpperCase().slice(0, 3) || 'ACE'
  const next = [...table, { initials: clean, score }]
  next.sort((a, b) => b.score - a.score)
  return next.slice(0, 10)
}

export interface LevelCompleteSummary {
  completedLevel: number
  podsSurvived: number
  bonusPerPod: number
  totalBonus: number
  newScore: number
}

export class SinglePlayerCampaign {
  phase: CampaignPhase = 'title'
  level = 1
  world: SinglePlayerWorldState | null = null
  prevWorld: SinglePlayerWorldState | null = null
  activeMessage: string | null = null
  lastFlash: FlashKind = null
  lastLevelSummary: LevelCompleteSummary | null = null
  highScores: HighScoreEntry[]
  private rng: Rng
  private hasCompletedAnyLevel = false

  constructor(rng: Rng = new BorlandLcgRng(Date.now() & 0xffff), highScores?: HighScoreEntry[]) {
    this.rng = rng
    this.highScores = highScores ? [...highScores] : defaultHighScores()
  }

  private resetToMenuPhase(phase: 'title' | 'briefing' | 'level_select'): void {
    this.phase = phase
    this.world = null
    this.prevWorld = null
    this.activeMessage = null
    this.lastFlash = null
    this.lastLevelSummary = null
    this.hasCompletedAnyLevel = false
  }

  /** Enter the single-player Objects Briefing screen (src/screens.c attract_screens). */
  enterBriefing(): void {
    this.resetToMenuPhase('briefing')
  }

  /** Enter the Select Start Level 1..8 screen (src/screens.c start_level_menu). */
  enterLevelSelect(): void {
    this.resetToMenuPhase('level_select')
  }

  /**
   * Handle Escape / Back from Level Intro:
   * - Before flying any wave: return to Select Start Level.
   * - Mid-campaign (completed >= 1 wave): check high-score qualification (preserving world
   *   so high_score_entry can read world.player.score), else return to Briefing.
   */
  backFromLevelIntro(): 'level_select' | 'high_score_entry' | 'briefing' {
    if (!this.hasCompletedAnyLevel) {
      this.enterLevelSelect()
      return 'level_select'
    }
    if (this.world && qualifiesForHighScore(this.world.player.score, this.highScores)) {
      this.phase = 'high_score_entry'
      return 'high_score_entry'
    }
    this.enterBriefing()
    return 'briefing'
  }

  /**
   * Start a new single-player game at level 1..8 with exact New Game defaults
   * (ch14-state.html L491-496: shields=32, missiles=16, pods=6, score=0).
   */
  startNewGame(startLevel: number, linesMode: boolean): void {
    const clampedLevel = Math.max(
      MIN_START_LEVEL,
      Math.min(MAX_START_LEVEL, Math.floor(startLevel))
    )
    this.level = clampedLevel
    this.activeMessage = null
    this.lastFlash = null
    this.lastLevelSummary = null
    this.hasCompletedAnyLevel = false

    const initialPods = Array.from({ length: 6 }, () => ({ exists: true, exploding: false }))
    const setup = setupLevel(this.level, initialPods, 6, linesMode)

    this.world = this.buildLevelWorld(setup, {
      shields: SHIELD_MAX,
      missiles: 16,
      firePower: 0,
      extraThrust: 0,
      score: 0,
      radarZoom: RADAR_ZOOM_DEFAULT
    })
    this.prevWorld = null
    this.phase = 'level_intro'
  }

  /** Launch from Level Intro into active flight. */
  beginFlight(): void {
    if (this.phase !== 'level_intro' || !this.world) return
    this.prevWorld = null
    this.activeMessage = null
    this.lastFlash = null
    this.phase = 'playing'
  }

  pause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused'
    }
  }

  resume(): void {
    if (this.phase === 'paused') {
      this.phase = 'playing'
    }
  }

  abandonToTitle(): void {
    this.resetToMenuPhase('title')
  }

  /**
   * Advance one 18.2065 Hz simulation tick while playing.
   * Returns sounds + pre-step shields so fatal hit sound 1 always plays (ch10-sound.html L33-34).
   */
  step(
    keys: FrameKeyMap,
    mouse?: MouseSteeringInput
  ): { sounds: number[]; preStepShields: number; flash: FlashKind } {
    if (this.phase !== 'playing' || !this.world) {
      return { sounds: [], preStepShields: 0, flash: null }
    }

    const preStepShields = this.world.player.shields
    this.prevWorld = this.world
    const res = stepSinglePlayer(this.world, keys, this.rng, mouse)
    this.world = res.state
    this.lastFlash = res.flash

    if (res.message !== null) {
      this.activeMessage = res.message
    } else if (this.world.messageTimer <= 0 || this.world.player.shields <= 0) {
      this.activeMessage = null
    }

    // Owned by campaign/loop (API.md #19): decrement deathCountdown once per tick while dead
    if (res.deadScreen && this.world.player.deathCountdown > 0) {
      this.world.player.deathCountdown -= 1
    }

    if (res.loopExit === 'level_complete') {
      this.enterLevelComplete()
    }

    return {
      sounds: res.sounds,
      preStepShields,
      flash: res.flash
    }
  }

  /**
   * Handle Enter / Confirm on the death screen (only accepted once deathCountdown === 0).
   */
  confirmAfterDeath(): 'high_score_entry' | 'title' | null {
    if (this.phase !== 'playing' || !this.world) return null
    if (this.world.player.shields > 0 || this.world.player.deathCountdown > 0) return null

    if (qualifiesForHighScore(this.world.player.score, this.highScores)) {
      this.phase = 'high_score_entry'
      return 'high_score_entry'
    }
    this.abandonToTitle()
    return 'title'
  }

  submitHighScore(initials: string): void {
    if (this.phase !== 'high_score_entry' || !this.world) return
    this.highScores = insertHighScore(this.highScores, initials, this.world.player.score)
    this.abandonToTitle()
  }

  /**
   * Advance from Level Complete to the next Level Intro (restoring pods every 4th level).
   */
  advanceToNextLevel(linesMode: boolean): void {
    if (this.phase !== 'level_complete' || !this.world) return
    this.level += 1
    const prevPods = this.world.pods.map((p) => ({
      exists: p !== null,
      exploding: p?.state === 'exploding'
    }))
    const setup = setupLevel(this.level, prevPods, this.world.podsLeft, linesMode)

    this.world = this.buildLevelWorld(setup, {
      shields: this.world.player.shields,
      missiles: this.world.player.missiles,
      firePower: this.world.player.firePower,
      extraThrust: this.world.player.extraThrust,
      score: this.world.player.score,
      radarZoom: this.world.player.radarZoom
    })
    this.prevWorld = null
    this.activeMessage = null
    this.lastFlash = null
    this.phase = 'level_intro'
  }

  private enterLevelComplete(): void {
    if (!this.world) return
    // Exact formula (src/screens.c L123, L141-145; ch14-state.html L548-549):
    // bonus = podsLeft * level * 1000; shields = min(shields + 8, 32)
    const podsSurvived = Math.max(0, this.world.podsLeft)
    const bonusPerPod = this.level * 1000
    const totalBonus = podsSurvived * bonusPerPod
    this.world.player.score = addScore(this.world.player.score, totalBonus)
    this.world.player.shields = Math.min(this.world.player.shields + 8, SHIELD_MAX)

    this.lastLevelSummary = {
      completedLevel: this.level,
      podsSurvived,
      bonusPerPod,
      totalBonus,
      newScore: this.world.player.score
    }
    this.hasCompletedAnyLevel = true
    this.phase = 'level_complete'
  }

  private buildLevelWorld(
    setup: ReturnType<typeof setupLevel>,
    carry: {
      shields: number
      missiles: number
      firePower: number
      extraThrust: number
      score: number
      radarZoom: number
    }
  ): SinglePlayerWorldState {
    const pods: (PodState | null)[] = setup.pods.map((p) =>
      p.exists && p.pos
        ? {
            pos: [p.pos[0], p.pos[1], p.pos[2]],
            ori: identityOrientation(),
            speed: 0,
            pitchRate: 0,
            yawRate: 0,
            rollRate: 0,
            displayExponent: 0,
            state: 'idle',
            home: [p.pos[0], p.pos[1], p.pos[2]],
            maxTurn: POD_MAX_TURN,
            claimedBy: null
          }
        : null
    )

    return {
      player: {
        pos: [0, 0, 0],
        vel: [0, 0, 0],
        ori: identityOrientation(),
        pitchRate: 0,
        yawRate: 0,
        rollRate: 0,
        throttle: 0,
        extraThrust: carry.extraThrust,
        tumble: 0,
        tumbleRates: [0, 0, 0],
        shields: carry.shields,
        missiles: carry.missiles,
        firePower: carry.firePower,
        fireCooldown: 0,
        bumpImmunity: 0,
        deathCountdown: 0,
        score: carry.score,
        radarZoom: carry.radarZoom
      },
      aliens: Array.from({ length: 8 }, () => null),
      pods,
      enemyMissiles: Array.from({ length: 4 }, () => null),
      playerMissiles: Array.from({ length: 4 }, () => null),
      playerShots: Array.from({ length: 8 }, () => null),
      alienShots: Array.from({ length: 8 }, () => null),
      satellite: null,
      frame: 0,
      aliensLeft: setup.aliensLeft,
      podsLeft: setup.podsLeft,
      alienMax: setup.alienMax,
      alienCounts: setup.counts,
      pirateMaxSpeed: setup.types.pirate.maxSpeed,
      spawnDir: setup.spawnDir,
      spawnTypeRot: setup.spawnTypeRot,
      satelliteCounter: 0,
      haveTarget: false,
      messageTimer: 0,
      explosionParticles: setup.explosionParticles,
      freeAlienOri: Array.from({ length: 8 }, () => null)
    }
  }
}
