/**
 * Modern HTML/CSS UI overlays for single-player NetWars.
 * Screens: Title, Settings, High Scores, Controls Help, Level Intro,
 * Pause, Level Complete, and High Score Initials Entry.
 */

import {
  MAX_START_LEVEL,
  MIN_START_LEVEL,
  type SinglePlayerCampaign
} from '../app/campaign'
import { defaultSettings, type UserSettings } from '../app/settings'
import type { KeyName } from '../core/types'
import { PAUSE_CODES } from '../input/keyboard'

export type ModalView = 'none' | 'settings' | 'high_scores' | 'controls'

export interface UiCallbacks {
  onStartGame(startLevel: number): void
  onBeginFlight(): void
  onResume(): void
  onAbandon(): void
  onNextLevel(): void
  onSubmitHighScore(initials: string): void
  onUpdateSettings(next: UserSettings): void
}

const KEY_LABELS: Record<KeyName, string> = {
  up: 'Pitch Up',
  down: 'Pitch Down',
  left: 'Yaw Left',
  right: 'Yaw Right',
  shift: 'Accelerate',
  ctrl: 'Decelerate',
  fire: 'Fire Laser',
  missile: 'Launch Missile',
  zoom_in: 'Radar Zoom In',
  zoom_out: 'Radar Zoom Out'
}

export class GameUi {
  private readonly root: HTMLDivElement
  private readonly banner: HTMLDivElement
  private startLevel = 1
  private modal: ModalView = 'none'
  private listeningKey: KeyName | null = null
  private readonly handleRemapKey: (e: KeyboardEvent) => void

  constructor(
    container: HTMLElement,
    private readonly campaign: SinglePlayerCampaign,
    private readonly getSettings: () => UserSettings,
    private readonly callbacks: UiCallbacks
  ) {
    this.root = document.createElement('div')
    this.root.className = 'nw-overlay-root'
    container.appendChild(this.root)

    this.banner = document.createElement('div')
    this.banner.className = 'nw-banner'
    this.banner.style.display = 'none'
    container.appendChild(this.banner)

    this.handleRemapKey = (e: KeyboardEvent) => {
      if (!this.listeningKey) return
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') {
        this.listeningKey = null
        this.render()
        return
      }
      if (PAUSE_CODES.has(e.code)) {
        // Reserve F2 / P for pause so bindings never conflict with pause handling
        return
      }
      const settings = structuredClone(this.getSettings())
      settings.keyBindings[this.listeningKey] = [e.code]
      this.listeningKey = null
      this.callbacks.onUpdateSettings(settings)
      this.render()
    }
    window.addEventListener('keydown', this.handleRemapKey, true)
  }

  setPointerLockBanner(show: boolean): void {
    this.banner.style.display = show ? 'block' : 'none'
    if (show) {
      this.banner.textContent = 'Click viewport to lock mouse steering (ESC to pause)'
    }
  }

  openModal(modal: ModalView): void {
    this.modal = modal
    this.listeningKey = null
    this.render()
  }

  closeModal(): void {
    this.modal = 'none'
    this.listeningKey = null
    this.render()
  }

  get hasOpenModal(): boolean {
    return this.modal !== 'none'
  }

  render(): void {
    this.root.innerHTML = ''
    const phase = this.campaign.phase

    if (this.modal === 'settings') {
      this.root.className = 'nw-overlay-root active'
      this.renderSettings()
      return
    }
    if (this.modal === 'high_scores') {
      this.root.className = 'nw-overlay-root active'
      this.renderHighScores()
      return
    }
    if (this.modal === 'controls') {
      this.root.className = 'nw-overlay-root active'
      this.renderControls()
      return
    }

    if (phase === 'playing') {
      this.root.className = 'nw-overlay-root'
      return
    }

    this.root.className = 'nw-overlay-root active'
    switch (phase) {
      case 'title':
        this.renderTitle()
        break
      case 'level_intro':
        this.renderLevelIntro()
        break
      case 'paused':
        this.renderPause()
        break
      case 'level_complete':
        this.renderLevelComplete()
        break
      case 'high_score_entry':
        this.renderHighScoreEntry()
        break
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleRemapKey, true)
    this.root.remove()
    this.banner.remove()
  }

  private renderTitle(): void {
    const card = el('div', 'nw-card')
    card.appendChild(el('h1', 'nw-title', 'NETWARS'))
    card.appendChild(el('p', 'nw-subtitle', 'BROWSER EDITION · FAITHFUL 2.06 CORE'))

    const label = el('div', 'nw-hint', 'Select Start Level (1–8)')
    label.style.marginTop = '0'
    card.appendChild(label)

    const grid = el('div', 'nw-level-grid')
    for (let lvl = MIN_START_LEVEL; lvl <= MAX_START_LEVEL; lvl++) {
      const btn = el(
        'button',
        `nw-btn nw-level-btn${lvl === this.startLevel ? ' selected' : ''}`,
        `L${lvl}`
      )
      btn.addEventListener('click', () => {
        this.startLevel = lvl
        this.render()
      })
      grid.appendChild(btn)
    }
    card.appendChild(grid)

    const actions = el('div', 'nw-actions')
    const startBtn = el('button', 'nw-btn nw-btn-primary', `PLAY SINGLE PLAYER (LEVEL ${this.startLevel})`)
    startBtn.addEventListener('click', () => this.callbacks.onStartGame(this.startLevel))
    actions.appendChild(startBtn)

    const settingsBtn = el('button', 'nw-btn', 'SETTINGS & KEY BINDINGS')
    settingsBtn.addEventListener('click', () => this.openModal('settings'))
    actions.appendChild(settingsBtn)

    const scoresBtn = el('button', 'nw-btn', 'HIGH SCORES')
    scoresBtn.addEventListener('click', () => this.openModal('high_scores'))
    actions.appendChild(scoresBtn)

    const helpBtn = el('button', 'nw-btn', 'CONTROLS & RULES')
    helpBtn.addEventListener('click', () => this.openModal('controls'))
    actions.appendChild(helpBtn)

    card.appendChild(actions)
    card.appendChild(
      el(
        'p',
        'nw-hint',
        'Protect the 6 pods, destroy all aliens, collect satellites. Multiplayer via @dimchansky/meshpost coming in Phase 3.'
      )
    )
    this.root.appendChild(card)
  }

  private renderLevelIntro(): void {
    const world = this.campaign.world
    if (!world) return
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', `LEVEL ${this.campaign.level}`))

    const table = el('table', 'nw-stats')
    const names = ['Pirates', 'Fighters', 'Guardians', world.podsLeft === 0 ? 'Mutants' : 'Commanders']
    table.innerHTML = `
      <thead><tr><th>Alien Wave</th><th>Count</th></tr></thead>
      <tbody>
        ${names
          .map((n, idx) => `<tr><td>${n}</td><td>${world.alienCounts[idx]}</td></tr>`)
          .join('')}
        <tr><td><strong>Total Aliens</strong></td><td><strong>${world.aliensLeft}</strong></td></tr>
        <tr><td>Pods Remaining</td><td>${world.podsLeft} / 6</td></tr>
      </tbody>
    `
    card.appendChild(table)

    const actions = el('div', 'nw-actions')
    const launchBtn = el('button', 'nw-btn nw-btn-hi', 'LAUNCH (ENTER)')
    launchBtn.addEventListener('click', () => this.callbacks.onBeginFlight())
    actions.appendChild(launchBtn)

    const backBtn = el('button', 'nw-btn', 'BACK TO TITLE')
    backBtn.addEventListener('click', () => this.callbacks.onAbandon())
    actions.appendChild(backBtn)
    card.appendChild(actions)

    this.root.appendChild(card)
  }

  private renderPause(): void {
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'PAUSED'))

    const actions = el('div', 'nw-actions')
    const resumeBtn = el('button', 'nw-btn nw-btn-hi', 'RESUME FLIGHT')
    resumeBtn.addEventListener('click', () => this.callbacks.onResume())
    actions.appendChild(resumeBtn)

    const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
    settingsBtn.addEventListener('click', () => this.openModal('settings'))
    actions.appendChild(settingsBtn)

    const helpBtn = el('button', 'nw-btn', 'CONTROLS')
    helpBtn.addEventListener('click', () => this.openModal('controls'))
    actions.appendChild(helpBtn)

    const quitBtn = el('button', 'nw-btn nw-btn-primary', 'ABANDON GAME')
    quitBtn.addEventListener('click', () => this.callbacks.onAbandon())
    actions.appendChild(quitBtn)

    card.appendChild(actions)
    this.root.appendChild(card)
  }

  private renderLevelComplete(): void {
    const summary = this.campaign.lastLevelSummary
    if (!summary) return
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', `LEVEL ${summary.completedLevel} COMPLETED`))

    const table = el('table', 'nw-stats')
    table.innerHTML = `
      <tbody>
        <tr><td>Pods Survived</td><td>${summary.podsSurvived}</td></tr>
        <tr><td>Bonus per Pod</td><td>${summary.bonusPerPod}</td></tr>
        <tr><td><strong>Pod Bonus</strong></td><td><strong>+${summary.totalBonus}</strong></td></tr>
        <tr><td>Shield Recharge</td><td>+8 (max 32)</td></tr>
        <tr><td><strong>Total Score</strong></td><td><strong>${summary.newScore}</strong></td></tr>
      </tbody>
    `
    card.appendChild(table)

    const actions = el('div', 'nw-actions')
    const nextBtn = el('button', 'nw-btn nw-btn-hi', 'CONTINUE TO NEXT LEVEL (ENTER)')
    nextBtn.addEventListener('click', () => this.callbacks.onNextLevel())
    actions.appendChild(nextBtn)
    card.appendChild(actions)
    this.root.appendChild(card)
  }

  private renderHighScoreEntry(): void {
    const score = this.campaign.world?.player.score ?? 0
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'NEW HIGH SCORE!'))
    card.appendChild(el('p', 'nw-subtitle', `FINAL SCORE: ${score}`))

    const form = el('form', 'nw-actions')
    const row = el('div', 'nw-field')
    row.style.justifyContent = 'center'
    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 3
    input.placeholder = 'ACE'
    input.className = 'nw-initials-input'
    row.appendChild(input)
    form.appendChild(row)

    const saveBtn = el('button', 'nw-btn nw-btn-hi', 'SAVE INITIALS')
    saveBtn.type = 'submit'
    form.appendChild(saveBtn)
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      this.callbacks.onSubmitHighScore(input.value)
    })

    card.appendChild(form)
    this.root.appendChild(card)
    window.setTimeout(() => input.focus(), 0)
  }

  private renderHighScores(): void {
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'HIGH SCORE TABLE'))

    const table = el('table', 'nw-stats')
    table.innerHTML = `
      <thead><tr><th>#</th><th>Initials</th><th>Score</th></tr></thead>
      <tbody>
        ${this.campaign.highScores
          .map(
            (entry, i) =>
              `<tr><td>${i + 1}</td><td>${escapeHtml(entry.initials)}</td><td>${entry.score}</td></tr>`
          )
          .join('')}
      </tbody>
    `
    card.appendChild(table)

    const closeBtn = el('button', 'nw-btn', 'CLOSE')
    closeBtn.style.width = '100%'
    closeBtn.addEventListener('click', () => this.closeModal())
    card.appendChild(closeBtn)
    this.root.appendChild(card)
  }

  private renderControls(): void {
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'CONTROLS & RULES'))

    const table = el('table', 'nw-stats')
    table.innerHTML = `
      <tbody>
        <tr><td>Steer Ship</td><td>Arrows / WASD / Mouse</td></tr>
        <tr><td>Accelerate / Decelerate</td><td>Shift (E) / Ctrl (Q)</td></tr>
        <tr><td>Fire Laser</td><td>Space / Left Click</td></tr>
        <tr><td>Launch Homing Missile</td><td>Enter / F / Right Click</td></tr>
        <tr><td>Radar Zoom</td><td>Numpad +/- or =/-</td></tr>
        <tr><td>Pause / Menu</td><td>F2 / P / Esc</td></tr>
      </tbody>
    `
    card.appendChild(table)
    card.appendChild(
      el(
        'p',
        'nw-hint',
        'Keep enemy Pirates and Commanders away from the 6 pods. Collect spinning satellites to recharge shields, missiles, extra thrust, and powered lasers.'
      )
    )

    const closeBtn = el('button', 'nw-btn', 'CLOSE')
    closeBtn.style.width = '100%'
    closeBtn.style.marginTop = '16px'
    closeBtn.addEventListener('click', () => this.closeModal())
    card.appendChild(closeBtn)
    this.root.appendChild(card)
  }

  private renderSettings(): void {
    const s = this.getSettings()
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'SETTINGS'))

    const update = (patch: Partial<UserSettings>): void => {
      this.callbacks.onUpdateSettings({ ...this.getSettings(), ...patch })
      this.render()
    }

    // Control Mode
    card.appendChild(
      selectField('Steering Control', s.controlMode, [
        ['keyboard', 'Keyboard'],
        ['mouse_normal', 'Normal Mouse (Pointer Lock)'],
        ['mouse_reversed', 'Reversed Mouse (Pointer Lock)']
      ], (v) => update({ controlMode: v as UserSettings['controlMode'] }))
    )

    // Mouse Sensitivity
    card.appendChild(
      rangeField('Mouse Sensitivity', s.mouseSensitivity, 0.3, 2.5, 0.1, (v) =>
        update({ mouseSensitivity: v })
      )
    )

    // Graphics Mode
    card.appendChild(
      selectField('Graphics Mode', s.graphicsMode, [
        ['polygons', 'Polygons (Classic EGA)'],
        ['lines', 'Lines (Wireframe)']
      ], (v) => update({ graphicsMode: v as UserSettings['graphicsMode'] }))
    )

    // Framing Mode
    card.appendChild(
      selectField('Viewport Framing', s.framingMode, [
        ['widescreen', 'Widescreen (Full Viewport)'],
        ['4:3', 'Classic 4:3']
      ], (v) => update({ framingMode: v as UserSettings['framingMode'] }))
    )

    // Sound Enabled
    card.appendChild(
      selectField('Sound', s.soundEnabled ? 'on' : 'off', [
        ['on', 'PC Speaker (Web Audio)'],
        ['off', 'Off']
      ], (v) => update({ soundEnabled: v === 'on' }))
    )

    // Volume
    card.appendChild(
      rangeField('Volume', s.soundVolume, 0, 1, 0.05, (v) => update({ soundVolume: v }))
    )

    // Key Remapping
    const keyHeading = el('div', 'nw-hint', 'Key Bindings (click to rebind, ESC to cancel)')
    keyHeading.style.marginBottom = '8px'
    card.appendChild(keyHeading)

    for (const action of Object.keys(KEY_LABELS) as KeyName[]) {
      const row = el('div', 'nw-field')
      row.appendChild(el('span', '', KEY_LABELS[action]))
      const isListening = this.listeningKey === action
      const btn = el(
        'button',
        `nw-btn${isListening ? ' nw-btn-hi' : ''}`,
        isListening ? 'Press a key...' : s.keyBindings[action].join(', ')
      )
      btn.style.padding = '5px 10px'
      btn.style.fontSize = '0.8rem'
      btn.addEventListener('click', () => {
        this.listeningKey = action
        this.render()
      })
      row.appendChild(btn)
      card.appendChild(row)
    }

    const footer = el('div', 'nw-row')
    footer.style.marginTop = '16px'
    const resetBtn = el('button', 'nw-btn', 'RESET DEFAULTS')
    resetBtn.addEventListener('click', () => {
      this.callbacks.onUpdateSettings(defaultSettings())
      this.render()
    })
    const doneBtn = el('button', 'nw-btn nw-btn-hi', 'DONE')
    doneBtn.addEventListener('click', () => this.closeModal())
    footer.appendChild(resetBtn)
    footer.appendChild(doneBtn)
    card.appendChild(footer)

    this.root.appendChild(card)
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function selectField(
  label: string,
  value: string,
  options: [string, string][],
  onChange: (v: string) => void
): HTMLElement {
  const row = el('div', 'nw-field')
  row.appendChild(el('span', '', label))
  const sel = document.createElement('select')
  for (const [val, text] of options) {
    const opt = document.createElement('option')
    opt.value = val
    opt.textContent = text
    opt.selected = val === value
    sel.appendChild(opt)
  }
  sel.addEventListener('change', () => onChange(sel.value))
  row.appendChild(sel)
  return row
}

function rangeField(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  onChange: (v: number) => void
): HTMLElement {
  const row = el('div', 'nw-field')
  row.appendChild(el('span', '', `${label} (${Math.round(value * 100)}%)`))
  const inp = document.createElement('input')
  inp.type = 'range'
  inp.min = String(min)
  inp.max = String(max)
  inp.step = String(step)
  inp.value = String(value)
  inp.addEventListener('change', () => onChange(Number(inp.value)))
  row.appendChild(inp)
  return row
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}
