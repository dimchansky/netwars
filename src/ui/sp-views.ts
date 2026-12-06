/**
 * Mounted Single-Player screen views:
 * Title, Briefing, Level Select, Level Intro, Pause, Level Complete, High Score Entry.
 */

import {
  getHighScoreRank,
  getLevelIntroRows,
  MAX_START_LEVEL,
  MIN_START_LEVEL
} from '../app/campaign'
import type { ModelName } from '../assets/models'
import {
  bindTwoStepConfirm,
  createModelSlot,
  el,
  makeUtilityButton,
  type MountedView,
  type UiViewContext
} from './dom'

export function mountTitleView(ctx: UiViewContext): MountedView {
  const slotElements: HTMLElement[] = []
  const optionBtns: HTMLButtonElement[] = []

  const setTitleSelection = (next: 0 | 1): void => {
    if (ctx.state.titleSelection === next) return
    ctx.state.titleSelection = next
    for (let i = 0; i < optionBtns.length; i++) {
      const btn = optionBtns[i]!
      const selected = i === next
      btn.classList.toggle('selected', selected)
      btn.setAttribute('aria-current', selected ? 'true' : 'false')
    }
  }

  const screen = el('div', 'nw-retro-screen nw-retro-title')

  const topbar = el('div', 'nw-topbar')
  topbar.appendChild(el('div', 'nw-topbar-left'))
  const right = el('div', 'nw-topbar-right')
  right.appendChild(makeUtilityButton('Settings', () => ctx.openModal('settings')))
  right.appendChild(makeUtilityButton('High Scores', () => ctx.openModal('high_scores')))
  right.appendChild(makeUtilityButton('Controls', () => ctx.openModal('controls')))
  topbar.appendChild(right)
  screen.appendChild(topbar)

  // Authentic extruded red/yellow NetWars logo (no Novell trademark/copyright)
  const hero = el('div', 'nw-logo-wrap')
  const logo = el('h1', 'nw-logo-extruded', 'NetWars')
  logo.dataset.text = 'NetWars'
  hero.appendChild(logo)
  hero.appendChild(el('div', 'nw-logo-release', 'Browser Edition · 2.06 Core'))
  screen.appendChild(hero)

  screen.appendChild(
    createModelSlot(slotElements, 'player_ship_0', 'title', 'nw-model-slot nw-title-slot', 1.15)
  )

  const modeBox = el('div', 'nw-mode-box')
  modeBox.appendChild(el('div', 'nw-mode-heading', 'Select Game Mode'))

  const modeList = el('div', 'nw-mode-list')
  const options: readonly { label: string; testId: string; onSelect: () => void }[] = [
    {
      label: 'Single Player Mode',
      testId: 'btn-singleplayer',
      onSelect: () => ctx.callbacks.onSelectSinglePlayer()
    },
    {
      label: 'Multi Player Mode',
      testId: 'btn-multiplayer',
      onSelect: () => ctx.callbacks.onOpenMultiplayer()
    }
  ]

  options.forEach((opt, idx) => {
    const selected = ctx.state.titleSelection === idx
    const btn = el('button', `nw-retro-option${selected ? ' selected' : ''}`, opt.label)
    btn.type = 'button'
    btn.dataset.testid = opt.testId
    btn.setAttribute('aria-current', selected ? 'true' : 'false')
    btn.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') setTitleSelection(idx as 0 | 1)
    })
    btn.addEventListener('focus', () => {
      setTitleSelection(idx as 0 | 1)
    })
    btn.addEventListener('click', () => {
      setTitleSelection(idx as 0 | 1)
      opt.onSelect()
    })
    optionBtns.push(btn)
    modeList.appendChild(btn)
  })

  modeBox.appendChild(modeList)
  screen.appendChild(modeBox)
  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    showStars: true,
    handleMenuKey(code) {
      if (code === 'F1') {
        ctx.openModal('controls')
        return true
      }
      if (code === 'ArrowUp' || code === 'KeyW') {
        setTitleSelection(0)
        return true
      }
      if (code === 'ArrowDown' || code === 'KeyS') {
        setTitleSelection(1)
        return true
      }
      return false
    },
    handleMenuConfirm() {
      if (ctx.state.titleSelection === 0) {
        ctx.callbacks.onSelectSinglePlayer()
      } else {
        ctx.callbacks.onOpenMultiplayer()
      }
      return true
    }
  }
}

export function mountBriefingView(ctx: UiViewContext): MountedView {
  const slotElements: HTMLElement[] = []
  const screen = el('div', 'nw-retro-screen nw-retro-briefing')

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton('← Back (ESC)', () => ctx.callbacks.onBackFromBriefing(), 'btn-briefing-back')
  )
  const right = el('div', 'nw-topbar-right')
  right.appendChild(makeUtilityButton('High Scores', () => ctx.openModal('high_scores')))
  right.appendChild(makeUtilityButton('Settings', () => ctx.openModal('settings')))
  right.appendChild(
    makeUtilityButton(
      'Controls',
      () => ctx.openModal('controls'),
      undefined,
      'Controls & Help (F1)'
    )
  )
  topbar.appendChild(left)
  topbar.appendChild(right)
  screen.appendChild(topbar)

  const body = el('div', 'nw-briefing-body')

  // 1. PROTECT PODS
  const podSection = el('section', 'nw-briefing-section nw-briefing-pods')
  podSection.appendChild(el('h2', 'nw-retro-heading', 'PROTECT PODS'))
  podSection.appendChild(
    createModelSlot(slotElements, 'pod', 'tumble', 'nw-model-slot nw-briefing-slot-pod', 1.05)
  )
  body.appendChild(podSection)

  // 2. DESTROY ALIENS
  const alienSection = el('section', 'nw-briefing-section')
  alienSection.appendChild(el('h2', 'nw-retro-heading', 'DESTROY ALIENS'))
  const alienGrid = el('div', 'nw-briefing-grid')
  const aliens: readonly { model: ModelName; label: string }[] = [
    { model: 'alien_pirate', label: 'Pirate' },
    { model: 'alien_fighter', label: 'Fighter' },
    { model: 'alien_guardian', label: 'Guardian' },
    { model: 'alien_commander', label: 'Commander' }
  ]
  for (const a of aliens) {
    const item = el('div', 'nw-briefing-item')
    item.appendChild(
      createModelSlot(slotElements, a.model, 'tumble', 'nw-model-slot nw-briefing-slot')
    )
    item.appendChild(el('div', 'nw-briefing-label', a.label))
    alienGrid.appendChild(item)
  }
  alienSection.appendChild(alienGrid)
  body.appendChild(alienSection)

  // 3. COLLECT SATELLITES (model_8b76 is the authentic SP missiles satellite, src/screens.c L609)
  const satSection = el('section', 'nw-briefing-section')
  satSection.appendChild(el('h2', 'nw-retro-heading', 'COLLECT SATELLITES'))
  const satGrid = el('div', 'nw-briefing-grid')
  const sats: readonly { model: ModelName; label: string }[] = [
    { model: 'satellite_0', label: 'Extra SHIELDS' },
    { model: 'model_8b76', label: 'Extra MISSILES' },
    { model: 'satellite_2', label: 'Extra THRUST' },
    { model: 'satellite_3', label: 'Extra FIRE POWER' }
  ]
  for (const s of sats) {
    const item = el('div', 'nw-briefing-item')
    item.appendChild(
      createModelSlot(slotElements, s.model, 'tumble', 'nw-model-slot nw-briefing-slot', 0.9)
    )
    item.appendChild(el('div', 'nw-briefing-label', s.label))
    satGrid.appendChild(item)
  }
  satSection.appendChild(satGrid)
  body.appendChild(satSection)

  screen.appendChild(body)

  const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start')
  startPrompt.type = 'button'
  startPrompt.dataset.testid = 'btn-briefing-start'
  startPrompt.addEventListener('click', () => ctx.callbacks.onBriefingContinue())
  screen.appendChild(startPrompt)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    handleMenuKey(code) {
      if (code === 'F1') {
        ctx.openModal('controls')
        return true
      }
      return false
    },
    handleMenuConfirm() {
      ctx.callbacks.onBriefingContinue()
      return true
    },
    handleMenuEscape() {
      ctx.callbacks.onBackFromBriefing()
      return true
    }
  }
}

export function mountLevelSelectView(ctx: UiViewContext): MountedView {
  const slotElements: HTMLElement[] = []
  const levelBtns: HTMLButtonElement[] = []

  const setStartLevel = (next: number): void => {
    const clamped = Math.max(MIN_START_LEVEL, Math.min(MAX_START_LEVEL, next))
    if (ctx.state.startLevel === clamped) return
    ctx.state.startLevel = clamped
    for (let i = 0; i < levelBtns.length; i++) {
      const btn = levelBtns[i]!
      const selected = i + MIN_START_LEVEL === clamped
      btn.classList.toggle('selected', selected)
      btn.setAttribute('aria-current', selected ? 'true' : 'false')
    }
  }

  const screen = el('div', 'nw-retro-screen nw-retro-level-select')

  // Large spinning 3D player ship centered behind the 1..8 digits (src/screens.c L54-120)
  screen.appendChild(
    createModelSlot(slotElements, 'player_ship_0', 'tumble', 'nw-model-slot nw-level-bg-slot', 1.35)
  )

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton('← Back (ESC)', () => ctx.callbacks.onBackFromLevelSelect(), 'btn-level-back')
  )
  topbar.appendChild(left)
  topbar.appendChild(el('div', 'nw-topbar-right'))
  screen.appendChild(topbar)

  screen.appendChild(el('h2', 'nw-retro-heading nw-level-heading', 'Select Start Level'))

  const list = el('div', 'nw-level-column')
  for (let lvl = MIN_START_LEVEL; lvl <= MAX_START_LEVEL; lvl++) {
    const selected = lvl === ctx.state.startLevel
    const btn = el('button', `nw-level-row${selected ? ' selected' : ''}`, String(lvl))
    btn.type = 'button'
    btn.dataset.testid = `level-option-${lvl}`
    btn.setAttribute('aria-current', selected ? 'true' : 'false')
    btn.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') setStartLevel(lvl)
    })
    btn.addEventListener('focus', () => {
      setStartLevel(lvl)
    })
    btn.addEventListener('click', () => {
      if (ctx.state.startLevel === lvl) {
        ctx.callbacks.onStartGame(lvl)
      } else {
        setStartLevel(lvl)
      }
    })
    levelBtns.push(btn)
    list.appendChild(btn)
  }
  screen.appendChild(list)

  const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start')
  startPrompt.type = 'button'
  startPrompt.dataset.testid = 'btn-level-start'
  startPrompt.addEventListener('click', () => ctx.callbacks.onStartGame(ctx.state.startLevel))
  screen.appendChild(startPrompt)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    handleMenuKey(code) {
      if (code === 'ArrowUp' || code === 'KeyW') {
        setStartLevel(ctx.state.startLevel - 1)
        return true
      }
      if (code === 'ArrowDown' || code === 'KeyS') {
        setStartLevel(ctx.state.startLevel + 1)
        return true
      }
      const digitMatch = /^(?:Digit|Numpad)([1-8])$/.exec(code)
      if (digitMatch) {
        setStartLevel(Number(digitMatch[1]))
        return true
      }
      return false
    },
    handleMenuConfirm() {
      ctx.callbacks.onStartGame(ctx.state.startLevel)
      return true
    },
    handleMenuEscape() {
      ctx.callbacks.onBackFromLevelSelect()
      return true
    }
  }
}

export function mountLevelIntroView(ctx: UiViewContext): MountedView {
  const slotElements: HTMLElement[] = []
  const world = ctx.campaign.world
  if (!world) {
    return { rootClassName: 'nw-overlay-root active nw-retro-root', slotElements }
  }

  const screen = el('div', 'nw-retro-screen nw-retro-level-intro')

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton('← Back (ESC)', () => ctx.callbacks.onBackFromLevelIntro(), 'btn-intro-back')
  )
  topbar.appendChild(left)
  topbar.appendChild(el('div', 'nw-topbar-right'))
  screen.appendChild(topbar)

  screen.appendChild(el('h2', 'nw-retro-heading nw-intro-heading', `Level ${ctx.campaign.level}`))

  const rowsWrap = el('div', 'nw-intro-rows')
  for (const row of getLevelIntroRows(world)) {
    const rowEl = el('div', `nw-intro-row${row.count === 0 ? ' zero-count' : ''}`)
    rowEl.dataset.testid = `intro-row-${row.kind}`

    rowEl.appendChild(el('div', 'nw-intro-name', row.name))
    rowEl.appendChild(el('div', 'nw-intro-count', String(row.count)))
    rowEl.appendChild(
      createModelSlot(slotElements, row.modelName, 'tumble', 'nw-model-slot nw-intro-slot', 1.05)
    )

    const statsEl = el('div', 'nw-intro-stats')
    statsEl.innerHTML = `
      <div class="nw-intro-stat-line"><span class="nw-stat-full">Speed Factor</span><span class="nw-stat-short">Speed</span><span>${row.speedFactor}</span></div>
      <div class="nw-intro-stat-line"><span class="nw-stat-full">Turn Factor</span><span class="nw-stat-short">Turn</span><span>${row.turnFactor}</span></div>
      <div class="nw-intro-stat-line"><span class="nw-stat-full">Shield Strength</span><span class="nw-stat-short">Shield</span><span>${row.shieldStrength}</span></div>
    `
    rowEl.appendChild(statsEl)
    rowsWrap.appendChild(rowEl)
  }
  screen.appendChild(rowsWrap)

  const contPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to continue')
  contPrompt.type = 'button'
  contPrompt.dataset.testid = 'btn-level-continue'
  contPrompt.addEventListener('click', () => ctx.callbacks.onBeginFlight())
  screen.appendChild(contPrompt)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    handleMenuEscape() {
      ctx.callbacks.onBackFromLevelIntro()
      return true
    }
  }
}

export function mountPauseView(ctx: UiViewContext): MountedView {
  const card = el('div', 'nw-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-labelledby', 'nw-pause-title')
  card.tabIndex = -1
  const pauseHeading = el('h2', 'nw-heading', 'PAUSED')
  pauseHeading.id = 'nw-pause-title'
  card.appendChild(pauseHeading)

  const actions = el('div', 'nw-actions')
  const resumeBtn = el('button', 'nw-btn nw-btn-hi', 'RESUME FLIGHT')
  resumeBtn.addEventListener('click', () => ctx.callbacks.onResume())
  actions.appendChild(resumeBtn)

  const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
  settingsBtn.addEventListener('click', () => ctx.openModal('settings'))
  actions.appendChild(settingsBtn)

  const helpBtn = el('button', 'nw-btn', 'CONTROLS')
  helpBtn.addEventListener('click', () => ctx.openModal('controls'))
  actions.appendChild(helpBtn)

  const quitBtn = el('button', 'nw-btn nw-btn-primary', 'ABANDON GAME')
  quitBtn.type = 'button'
  const disarmQuit = bindTwoStepConfirm(quitBtn, 'ABANDON GAME', 'CONFIRM ABANDON?', () =>
    ctx.callbacks.onAbandon()
  )
  actions.appendChild(quitBtn)

  card.appendChild(actions)
  ctx.root.appendChild(card)

  return {
    rootClassName: 'nw-overlay-root active',
    beforeUnmount: disarmQuit
  }
}

export function mountLevelCompleteView(ctx: UiViewContext): MountedView {
  const slotElements: HTMLElement[] = []
  const summary = ctx.campaign.lastLevelSummary
  if (!summary) {
    return { rootClassName: 'nw-overlay-root active nw-retro-root', slotElements }
  }

  const screen = el('div', 'nw-retro-screen nw-retro-complete')

  const topbar = el('div', 'nw-topbar')
  topbar.appendChild(el('div', 'nw-topbar-left', `SCORE: ${summary.newScore}`))
  topbar.appendChild(el('div', 'nw-topbar-right'))
  screen.appendChild(topbar)

  screen.appendChild(el('h2', 'nw-retro-heading', `Level ${summary.completedLevel} Completed`))

  // Authentic row of spinning surviving pods (src/screens.c L170-176)
  const podRow = el('div', 'nw-complete-pods')
  for (let i = 0; i < summary.podsSurvived; i++) {
    podRow.appendChild(
      createModelSlot(slotElements, 'pod', 'tumble', 'nw-model-slot nw-complete-pod-slot', 1.0)
    )
  }
  if (summary.podsSurvived === 0) {
    podRow.appendChild(el('div', 'nw-briefing-label', 'No Pods Survived — Mutants Incoming'))
  }
  screen.appendChild(podRow)

  const bonusInfo = el('div', 'nw-complete-bonus')
  bonusInfo.appendChild(
    el('div', 'nw-retro-heading', `Bonus ${summary.podsSurvived} x ${summary.bonusPerPod}`)
  )
  bonusInfo.appendChild(
    el('div', 'nw-briefing-label', `Shields +8 (max 32) · Total Score ${summary.newScore}`)
  )
  screen.appendChild(bonusInfo)

  const nextPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to continue')
  nextPrompt.type = 'button'
  nextPrompt.dataset.testid = 'btn-level-next'
  nextPrompt.addEventListener('click', () => ctx.callbacks.onNextLevel())
  screen.appendChild(nextPrompt)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements
  }
}

export function mountHighScoreEntryView(ctx: UiViewContext): MountedView {
  const score = ctx.campaign.world?.player.score ?? 0
  const rank = getHighScoreRank(score, ctx.campaign.highScores)
  const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-initials')

  const form = el('form', 'nw-initials-form')
  form.appendChild(el('h2', 'nw-retro-heading', 'Congratulations!'))
  form.appendChild(el('div', 'nw-retro-heading', `Your score is ranked ${rank}`))
  form.appendChild(el('div', 'nw-briefing-label', `Score: ${score}`))

  const input = document.createElement('input')
  input.type = 'text'
  input.maxLength = 3
  input.placeholder = 'ACE'
  input.setAttribute('aria-label', 'High score initials')
  input.className = 'nw-retro-underline-input nw-retro-initials-input'
  input.dataset.testid = 'hiscore-initials-input'
  form.appendChild(input)

  form.appendChild(el('div', 'nw-retro-heading', 'Enter your initials'))

  const saveBtn = el('button', 'nw-retro-prompt', 'Press ENTER to save')
  saveBtn.type = 'submit'
  saveBtn.dataset.testid = 'hiscore-save-btn'
  form.appendChild(saveBtn)

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    ctx.callbacks.onSubmitHighScore(input.value)
  })

  screen.appendChild(form)
  ctx.root.appendChild(screen)
  window.setTimeout(() => {
    if (input.isConnected) input.focus()
  }, 0)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root'
  }
}
