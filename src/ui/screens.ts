/**
 * Modern HTML/CSS UI overlays for NetWars (Single-Player + P2P Multiplayer).
 * Screens: Title, Settings, High Scores, Controls Help, Level Intro,
 * Pause, Level Complete, High Score Initials Entry, Multiplayer Lobby,
 * and Multiplayer In-Flight Menu.
 */

import {
  getLevelIntroRows,
  MAX_START_LEVEL,
  MIN_START_LEVEL,
  type CampaignPhase,
  type SinglePlayerCampaign
} from '../app/campaign'
import {
  isFullscreen,
  isFullscreenSupported,
  isStandalonePwa,
  isTouchDeviceDefault,
  toggleFullscreen
} from '../app/mobile'
import { defaultSettings, type UserSettings } from '../app/settings'
import type { ModelName } from '../assets/models'
import type { KeyName } from '../core/types'
import type { GyroPermissionState } from '../input/gyro'
import { PAUSE_CODES } from '../input/keyboard'
import type { SignalingMode } from '../net/invite'
import type { RoomUiSnapshot } from '../net/room'
import type { MenuModelSlot } from '../render/renderer'

export type ModalView = 'none' | 'settings' | 'high_scores' | 'controls'
type SettingsTab = 'general' | 'controls' | 'mobile' | 'network'

const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'controls', label: 'Controls' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'network', label: 'Network' }
]

export interface MultiplayerUiState {
  view: 'lobby' | 'flight' | 'flight_menu'
  snapshot: RoomUiSnapshot | null
  connecting: boolean
  error: string | null
  inviteUrl: string
  draftRoom: string
  draftMode: SignalingMode
}

export interface UiCallbacks {
  onSelectSinglePlayer(): void
  onBriefingContinue(): void
  onBackFromBriefing(): void
  onBackFromLevelSelect(): void
  onBackFromLevelIntro(): void
  onStartGame(startLevel: number): void
  onOpenMultiplayer(): void
  onBeginFlight(): void
  onResume(): void
  onAbandon(): void
  onNextLevel(): void
  onSubmitHighScore(initials: string): void
  onUpdateSettings(next: UserSettings): void
  // Multiplayer lobby & flight callbacks
  onMpJoinRoom(room: string, mode: SignalingMode): void
  onMpLeaveRoom(): void
  onMpSetPlayerName(name: string): void
  onMpClaimSlot(slot: number): void
  onMpReleaseToLobby(): void
  onMpStartSpectating(): void
  onMpEnterFlight(): void
  onMpResumeFlight(): void
  onMpReturnToLobby(): void
  // Mobile / Gyroscope callbacks
  onRequestGyroPermission(): void
  getGyroPermissionState(): GyroPermissionState
}

const KEY_LABELS: Record<KeyName, string> = {
  up: 'Pitch Up',
  down: 'Pitch Down',
  left: 'Yaw Left',
  right: 'Yaw Right',
  shift: 'Accelerate',
  ctrl: 'Decelerate',
  fire: 'Fire Laser',
  missile: 'Launch Missile / Cloak',
  zoom_in: 'Radar Zoom In',
  zoom_out: 'Radar Zoom Out'
}

const SLOT_COLORS = ['#55ff55', '#22aa22', '#5555ff', '#2244aa']

export class GameUi {
  private readonly root: HTMLDivElement
  private readonly banner: HTMLDivElement
  private titleSelection: 0 | 1 = 0
  private startLevel = 1
  private lastRenderedPhase: CampaignPhase | null = null
  private slotElements: HTMLElement[] = []
  private titleOptionBtns: HTMLButtonElement[] = []
  private levelOptionBtns: HTMLButtonElement[] = []
  private modal: ModalView = 'none'
  private settingsTab: SettingsTab = 'general'
  private settingsScrollTop = 0
  private flushPendingInputs: (() => void) | null = null
  private listeningKey: KeyName | null = null
  private copiedFeedback = false
  private pointerLockBanner = false
  private contextLostBanner = false
  private readonly handleRemapKey: (e: KeyboardEvent) => void

  constructor(
    container: HTMLElement,
    private readonly campaign: SinglePlayerCampaign,
    private readonly getSettings: () => UserSettings,
    private readonly getMpState: () => MultiplayerUiState | null,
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
    this.pointerLockBanner = show
    this.syncBanner()
  }

  setContextLostBanner(lost: boolean): void {
    this.contextLostBanner = lost
    this.syncBanner()
  }

  private syncBanner(): void {
    if (this.contextLostBanner) {
      this.banner.style.display = 'block'
      this.banner.textContent = 'WebGL context lost — restoring graphics...'
      return
    }
    if (this.pointerLockBanner) {
      this.banner.style.display = 'block'
      this.banner.textContent = 'Click viewport to lock mouse steering (ESC for menu)'
      return
    }
    this.banner.style.display = 'none'
  }

  openModal(modal: ModalView): void {
    this.modal = modal
    this.listeningKey = null
    this.settingsScrollTop = 0
    this.flushPendingInputs = null
    this.render()
  }

  closeModal(): void {
    this.flushPendingInputs?.()
    this.flushPendingInputs = null
    this.modal = 'none'
    this.listeningKey = null
    this.settingsScrollTop = 0
    this.render()
  }

  get hasOpenModal(): boolean {
    return this.modal !== 'none'
  }

  /** Collect live bounding boxes for currently visible 3D menu model slots (no DOM queries). */
  collectMenuModelSlots(): MenuModelSlot[] {
    if (this.modal !== 'none' || this.getMpState() !== null) return []
    const slots: MenuModelSlot[] = []
    for (const node of this.slotElements) {
      const model = node.dataset.model as ModelName | undefined
      if (!model) continue
      const spin = node.dataset.spin === 'title' ? 'title' : 'tumble'
      const rawScale = node.dataset.scale ? Number(node.dataset.scale) : 1
      slots.push({
        model,
        rect: node.getBoundingClientRect(),
        spin,
        scale: Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1
      })
    }
    return slots
  }

  /** Handle keyboard navigation keys on authentic retro menus. */
  handleMenuKey(code: string): boolean {
    if (this.modal !== 'none' || this.getMpState() !== null) return false
    const phase = this.campaign.phase

    if (code === 'F1' && (phase === 'title' || phase === 'briefing')) {
      this.openModal('controls')
      return true
    }

    if (phase === 'title') {
      if (code === 'ArrowUp' || code === 'KeyW') {
        this.setTitleSelection(0)
        return true
      }
      if (code === 'ArrowDown' || code === 'KeyS') {
        this.setTitleSelection(1)
        return true
      }
      return false
    }

    if (phase === 'level_select') {
      if (code === 'ArrowUp' || code === 'KeyW') {
        this.setStartLevel(this.startLevel - 1)
        return true
      }
      if (code === 'ArrowDown' || code === 'KeyS') {
        this.setStartLevel(this.startLevel + 1)
        return true
      }
      const digitMatch = /^(?:Digit|Numpad)([1-8])$/.exec(code)
      if (digitMatch) {
        this.setStartLevel(Number(digitMatch[1]))
        return true
      }
      return false
    }

    return false
  }

  /** Handle Enter confirmation on retro menu screens (respecting focused utility buttons). */
  handleMenuConfirm(): boolean {
    if (this.modal !== 'none' || this.getMpState() !== null) return false
    const active = document.activeElement
    if (active instanceof HTMLElement && active.dataset.menuUtility === 'true') {
      return false
    }

    const phase = this.campaign.phase
    if (phase === 'title') {
      if (this.titleSelection === 0) {
        this.callbacks.onSelectSinglePlayer()
      } else {
        this.callbacks.onOpenMultiplayer()
      }
      return true
    }
    if (phase === 'briefing') {
      this.callbacks.onBriefingContinue()
      return true
    }
    if (phase === 'level_select') {
      this.callbacks.onStartGame(this.startLevel)
      return true
    }
    return false
  }

  /** Handle Escape navigation on retro menu screens. */
  handleMenuEscape(): boolean {
    if (this.modal !== 'none' || this.getMpState() !== null) return false
    const phase = this.campaign.phase
    if (phase === 'briefing') {
      this.callbacks.onBackFromBriefing()
      return true
    }
    if (phase === 'level_select') {
      this.callbacks.onBackFromLevelSelect()
      return true
    }
    if (phase === 'level_intro') {
      this.callbacks.onBackFromLevelIntro()
      return true
    }
    return false
  }

  private setTitleSelection(next: 0 | 1): void {
    if (this.titleSelection === next) return
    this.titleSelection = next
    for (let i = 0; i < this.titleOptionBtns.length; i++) {
      const btn = this.titleOptionBtns[i]!
      const selected = i === next
      btn.classList.toggle('selected', selected)
      btn.setAttribute('aria-current', selected ? 'true' : 'false')
    }
  }

  private setStartLevel(next: number): void {
    const clamped = Math.max(MIN_START_LEVEL, Math.min(MAX_START_LEVEL, next))
    if (this.startLevel === clamped) return
    this.startLevel = clamped
    for (let i = 0; i < this.levelOptionBtns.length; i++) {
      const btn = this.levelOptionBtns[i]!
      const selected = i + MIN_START_LEVEL === clamped
      btn.classList.toggle('selected', selected)
      btn.setAttribute('aria-current', selected ? 'true' : 'false')
    }
  }

  private registerSlot(
    model: ModelName,
    spin: 'title' | 'tumble',
    className = 'nw-model-slot',
    scale = 1
  ): HTMLDivElement {
    const slot = el('div', className)
    slot.dataset.model = model
    slot.dataset.spin = spin
    if (scale !== 1) slot.dataset.scale = String(scale)
    slot.setAttribute('aria-hidden', 'true')
    this.slotElements.push(slot)
    return slot
  }

  render(): void {
    if (this.modal === 'settings') {
      const prevBody = this.root.querySelector<HTMLElement>('.nw-settings-body')
      if (prevBody && prevBody.dataset.tab === this.settingsTab) {
        this.settingsScrollTop = prevBody.scrollTop
      }
    }
    this.root.innerHTML = ''
    this.flushPendingInputs = null
    this.slotElements = []
    this.titleOptionBtns = []
    this.levelOptionBtns = []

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

    const mp = this.getMpState()
    if (mp) {
      if (mp.view === 'flight') {
        this.root.className = 'nw-overlay-root'
        return
      }
      this.root.className = 'nw-overlay-root active'
      if (mp.view === 'lobby') {
        this.renderMultiplayerLobby(mp)
      } else {
        this.renderMultiplayerFlightMenu(mp)
      }
      return
    }

    const phase = this.campaign.phase
    if (phase === 'level_select' && this.lastRenderedPhase !== 'level_select') {
      // Match original start_level_menu (src/screens.c L66): always start at Level 1 on entry
      this.startLevel = MIN_START_LEVEL
    }
    this.lastRenderedPhase = phase

    if (phase === 'playing') {
      this.root.className = 'nw-overlay-root'
      return
    }

    switch (phase) {
      case 'title':
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderTitle()
        break
      case 'briefing':
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderBriefing()
        break
      case 'level_select':
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderLevelSelect()
        break
      case 'level_intro':
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderLevelIntro()
        break
      case 'paused':
        this.root.className = 'nw-overlay-root active'
        this.renderPause()
        break
      case 'level_complete':
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderLevelComplete()
        break
      case 'high_score_entry':
        this.root.className = 'nw-overlay-root active'
        this.renderHighScoreEntry()
        break
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleRemapKey, true)
    this.root.remove()
    this.banner.remove()
  }

  private makeUtilityButton(label: string, onClick: () => void, testId?: string): HTMLButtonElement {
    const btn = el('button', 'nw-topbar-btn', label) as HTMLButtonElement
    btn.type = 'button'
    btn.dataset.menuUtility = 'true'
    if (testId) btn.dataset.testid = testId
    btn.addEventListener('click', onClick)
    return btn
  }

  private renderTitle(): void {
    const screen = el('div', 'nw-retro-screen nw-retro-title')

    // Compact top utility bar
    const topbar = el('div', 'nw-topbar')
    topbar.appendChild(el('div', 'nw-topbar-left'))
    const right = el('div', 'nw-topbar-right')
    right.appendChild(this.makeUtilityButton('Settings', () => this.openModal('settings')))
    right.appendChild(this.makeUtilityButton('High Scores', () => this.openModal('high_scores')))
    right.appendChild(this.makeUtilityButton('Controls', () => this.openModal('controls')))
    topbar.appendChild(right)
    screen.appendChild(topbar)

    // Authentic extruded red/yellow NetWars logo (no Novell trademark/copyright)
    const hero = el('div', 'nw-logo-wrap')
    const logo = el('h1', 'nw-logo-extruded', 'NetWars')
    logo.dataset.text = 'NetWars'
    hero.appendChild(logo)
    hero.appendChild(el('div', 'nw-logo-release', 'Browser Edition · 2.06 Core'))
    screen.appendChild(hero)

    // Center rotating 3D player ship
    screen.appendChild(this.registerSlot('player_ship_0', 'title', 'nw-model-slot nw-title-slot', 1.15))

    // Bottom "Select Game Mode" selector (Single Player / Multi Player only)
    const modeBox = el('div', 'nw-mode-box')
    modeBox.appendChild(el('div', 'nw-mode-heading', 'Select Game Mode'))

    const modeList = el('div', 'nw-mode-list')
    const options: readonly { label: string; testId: string; onSelect: () => void }[] = [
      {
        label: 'Single Player Mode',
        testId: 'btn-singleplayer',
        onSelect: () => this.callbacks.onSelectSinglePlayer()
      },
      {
        label: 'Multi Player Mode',
        testId: 'btn-multiplayer',
        onSelect: () => this.callbacks.onOpenMultiplayer()
      }
    ]

    options.forEach((opt, idx) => {
      const btn = el(
        'button',
        `nw-retro-option${this.titleSelection === idx ? ' selected' : ''}`,
        opt.label
      ) as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.testid = opt.testId
      btn.setAttribute('aria-current', this.titleSelection === idx ? 'true' : 'false')
      btn.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') this.setTitleSelection(idx as 0 | 1)
      })
      btn.addEventListener('focus', () => {
        this.setTitleSelection(idx as 0 | 1)
      })
      btn.addEventListener('click', () => {
        this.setTitleSelection(idx as 0 | 1)
        opt.onSelect()
      })
      this.titleOptionBtns.push(btn)
      modeList.appendChild(btn)
    })

    modeBox.appendChild(modeList)
    screen.appendChild(modeBox)
    this.root.appendChild(screen)
  }

  private renderBriefing(): void {
    const screen = el('div', 'nw-retro-screen nw-retro-briefing')

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(
      this.makeUtilityButton('← Back (ESC)', () => this.callbacks.onBackFromBriefing(), 'btn-briefing-back')
    )
    const right = el('div', 'nw-topbar-right')
    right.appendChild(this.makeUtilityButton('High Scores', () => this.openModal('high_scores')))
    right.appendChild(this.makeUtilityButton('Settings', () => this.openModal('settings')))
    right.appendChild(this.makeUtilityButton('Controls', () => this.openModal('controls')))
    topbar.appendChild(left)
    topbar.appendChild(right)
    screen.appendChild(topbar)

    const body = el('div', 'nw-briefing-body')

    // 1. PROTECT PODS
    const podSection = el('section', 'nw-briefing-section nw-briefing-pods')
    podSection.appendChild(el('h2', 'nw-retro-heading', 'PROTECT PODS'))
    podSection.appendChild(this.registerSlot('pod', 'tumble', 'nw-model-slot nw-briefing-slot-pod', 1.05))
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
      item.appendChild(this.registerSlot(a.model, 'tumble', 'nw-model-slot nw-briefing-slot'))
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
      item.appendChild(this.registerSlot(s.model, 'tumble', 'nw-model-slot nw-briefing-slot', 0.9))
      item.appendChild(el('div', 'nw-briefing-label', s.label))
      satGrid.appendChild(item)
    }
    satSection.appendChild(satGrid)
    body.appendChild(satSection)

    screen.appendChild(body)

    const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start') as HTMLButtonElement
    startPrompt.type = 'button'
    startPrompt.dataset.testid = 'btn-briefing-start'
    startPrompt.addEventListener('click', () => this.callbacks.onBriefingContinue())
    screen.appendChild(startPrompt)

    this.root.appendChild(screen)
  }

  private renderLevelSelect(): void {
    const screen = el('div', 'nw-retro-screen nw-retro-level-select')

    // Large spinning 3D player ship centered behind the 1..8 digits (src/screens.c L54-120)
    screen.appendChild(
      this.registerSlot('player_ship_0', 'tumble', 'nw-model-slot nw-level-bg-slot', 1.35)
    )

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(
      this.makeUtilityButton('← Back (ESC)', () => this.callbacks.onBackFromLevelSelect(), 'btn-level-back')
    )
    topbar.appendChild(left)
    topbar.appendChild(el('div', 'nw-topbar-right'))
    screen.appendChild(topbar)

    screen.appendChild(el('h2', 'nw-retro-heading nw-level-heading', 'Select Start Level'))

    const list = el('div', 'nw-level-column')
    for (let lvl = MIN_START_LEVEL; lvl <= MAX_START_LEVEL; lvl++) {
      const selected = lvl === this.startLevel
      const btn = el(
        'button',
        `nw-level-row${selected ? ' selected' : ''}`,
        String(lvl)
      ) as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.testid = `level-option-${lvl}`
      btn.setAttribute('aria-current', selected ? 'true' : 'false')
      btn.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') this.setStartLevel(lvl)
      })
      btn.addEventListener('focus', () => {
        this.setStartLevel(lvl)
      })
      btn.addEventListener('click', () => {
        if (this.startLevel === lvl) {
          this.callbacks.onStartGame(lvl)
        } else {
          this.setStartLevel(lvl)
        }
      })
      this.levelOptionBtns.push(btn)
      list.appendChild(btn)
    }
    screen.appendChild(list)

    const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start') as HTMLButtonElement
    startPrompt.type = 'button'
    startPrompt.dataset.testid = 'btn-level-start'
    startPrompt.addEventListener('click', () => this.callbacks.onStartGame(this.startLevel))
    screen.appendChild(startPrompt)

    this.root.appendChild(screen)
  }

  private renderMultiplayerLobby(mp: MultiplayerUiState): void {
    const card = el('div', 'nw-card nw-card-wide')
    card.appendChild(el('h2', 'nw-heading', 'MULTIPLAYER LOBBY'))

    const s = this.getSettings()
    const snap = mp.snapshot

    if (mp.error) {
      card.appendChild(el('div', 'nw-notice', mp.error))
    }
    if (snap?.notice) {
      card.appendChild(el('div', 'nw-notice', snap.notice))
    }

    // Not yet connected — room setup form
    if (!snap) {
      let roomVal = mp.draftRoom
      let modeVal: SignalingMode = mp.draftMode
      let nameVal = s.playerName || 'Pilot'
      let turnUrlVal = s.turnBrokerUrl
      let turnKeyVal = s.turnAccessKey

      const nameRow = el('div', 'nw-field')
      nameRow.appendChild(el('span', '', 'Pilot Callsign'))
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.maxLength = 16
      nameInput.value = nameVal
      nameInput.dataset.testid = 'mp-name-input'
      nameInput.addEventListener('input', () => {
        nameVal = nameInput.value
      })
      nameRow.appendChild(nameInput)
      card.appendChild(nameRow)

      const roomRow = el('div', 'nw-field')
      roomRow.appendChild(el('span', '', 'Room Name'))
      const roomInput = document.createElement('input')
      roomInput.type = 'text'
      roomInput.maxLength = 64
      roomInput.value = roomVal
      roomInput.dataset.testid = 'mp-room-input'
      roomInput.addEventListener('input', () => {
        roomVal = roomInput.value
      })
      roomRow.appendChild(roomInput)
      card.appendChild(roomRow)

      card.appendChild(
        selectField(
          'Signaling',
          modeVal,
          [
            ['mqtt', 'Internet (Public MQTT)'],
            ['tab', 'Local Tabs (Same Browser)']
          ],
          (v) => {
            modeVal = v as SignalingMode
          }
        )
      )

      const turnRow = el('div', 'nw-field')
      turnRow.appendChild(el('span', '', 'TURN Broker URL (optional)'))
      const turnInput = document.createElement('input')
      turnInput.type = 'url'
      turnInput.placeholder = 'https://turn.example.workers.dev'
      turnInput.value = turnUrlVal
      turnInput.dataset.testid = 'mp-turn-url-input'
      turnInput.addEventListener('input', () => {
        turnUrlVal = turnInput.value
      })
      turnInput.addEventListener('change', () => {
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          turnBrokerUrl: turnInput.value.trim()
        })
      })
      turnRow.appendChild(turnInput)
      card.appendChild(turnRow)

      const turnKeyRow = el('div', 'nw-field')
      turnKeyRow.appendChild(el('span', '', 'TURN API Key (optional)'))
      const turnKeyInput = document.createElement('input')
      turnKeyInput.type = 'password'
      turnKeyInput.placeholder = 'Bearer API key'
      turnKeyInput.value = turnKeyVal
      turnKeyInput.dataset.testid = 'mp-turn-key-input'
      turnKeyInput.addEventListener('input', () => {
        turnKeyVal = turnKeyInput.value
      })
      turnKeyInput.addEventListener('change', () => {
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          turnAccessKey: turnKeyInput.value.trim()
        })
      })
      turnKeyRow.appendChild(turnKeyInput)
      card.appendChild(turnKeyRow)

      const actions = el('div', 'nw-actions')
      const joinBtn = el(
        'button',
        'nw-btn nw-btn-hi',
        mp.connecting ? 'CONNECTING...' : 'JOIN ROOM'
      ) as HTMLButtonElement
      joinBtn.disabled = mp.connecting
      joinBtn.dataset.testid = 'mp-join-btn'
      joinBtn.addEventListener('click', () => {
        const cleanName = nameVal.trim().slice(0, 16) || 'Pilot'
        const cleanTurnUrl = turnUrlVal.trim()
        const cleanTurnKey = turnKeyVal.trim()
        const cur = this.getSettings()
        if (
          cleanName !== cur.playerName ||
          cleanTurnUrl !== cur.turnBrokerUrl ||
          cleanTurnKey !== cur.turnAccessKey
        ) {
          this.callbacks.onUpdateSettings({
            ...cur,
            playerName: cleanName,
            turnBrokerUrl: cleanTurnUrl,
            turnAccessKey: cleanTurnKey
          })
        }
        this.callbacks.onMpJoinRoom(roomVal.trim(), modeVal)
      })
      actions.appendChild(joinBtn)

      const backBtn = el('button', 'nw-btn', 'BACK TO TITLE')
      backBtn.addEventListener('click', () => this.callbacks.onMpLeaveRoom())
      actions.appendChild(backBtn)
      card.appendChild(actions)
      this.root.appendChild(card)
      return
    }

    // Connected room header badges
    const badges = el('div', 'nw-badges')
    badges.appendChild(el('span', 'nw-badge', `ROOM: ${snap.roomName}`))
    badges.appendChild(
      el(
        'span',
        `nw-badge ${snap.signalingState === 'online' ? 'nw-badge-ok' : 'nw-badge-warn'}`,
        `SIGNAL: ${snap.signalingState.toUpperCase()}`
      )
    )
    badges.appendChild(
      el(
        'span',
        `nw-badge ${snap.encrypted ? 'nw-badge-ok' : 'nw-badge-warn'}`,
        snap.encrypted ? 'E2E ENCRYPTED' : 'UNENCRYPTED'
      )
    )
    if (snap.turnStatus !== 'off') {
      const turnClass =
        snap.turnStatus === 'active'
          ? 'nw-badge-ok'
          : snap.turnStatus === 'loading'
            ? 'nw-badge-warn'
            : 'nw-badge-err'
      badges.appendChild(el('span', `nw-badge ${turnClass}`, snap.turnMessage ?? snap.turnStatus))
    }
    card.appendChild(badges)

    // Invite + Pilot Name row
    const topRow = el('div', 'nw-row')
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.maxLength = 16
    nameInput.value = s.playerName || 'Pilot'
    nameInput.placeholder = 'Callsign'
    nameInput.style.flex = '1'
    nameInput.style.background = 'rgba(0,0,0,0.45)'
    nameInput.style.border = '1px solid rgba(255,255,255,0.25)'
    nameInput.style.color = '#eef2f8'
    nameInput.style.borderRadius = '5px'
    nameInput.style.padding = '7px 10px'
    nameInput.style.fontFamily = 'var(--nw-font-mono)'
    nameInput.addEventListener('change', () => {
      this.callbacks.onMpSetPlayerName(nameInput.value)
    })
    topRow.appendChild(nameInput)

    const copyBtn = el(
      'button',
      'nw-btn nw-btn-sm',
      this.copiedFeedback ? 'INVITE COPIED!' : 'COPY INVITE LINK'
    )
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(mp.inviteUrl).catch(() => undefined)
      this.copiedFeedback = true
      this.render()
      window.setTimeout(() => {
        this.copiedFeedback = false
        this.render()
      }, 1500)
    })
    topRow.appendChild(copyBtn)
    card.appendChild(topRow)

    // 4 Ship Slots
    card.appendChild(el('div', 'nw-section-label', 'Ship Slots (4 Players Max)'))
    const slotGrid = el('div', 'nw-slot-grid')
    for (let slot = 0; slot < 4; slot++) {
      const holder = snap.slots[slot]
      const isMine = snap.selfSlot === slot && snap.selfRole === 'player'
      const slotCard = el('div', `nw-slot-card${isMine ? ' mine' : ''}`)
      slotCard.dataset.testid = `mp-slot-${slot}`

      const title = el('div', 'nw-slot-title', `SHIP ${slot + 1}`)
      title.style.color = SLOT_COLORS[slot] ?? '#55ff55'
      slotCard.appendChild(title)

      const holderText = holder
        ? `${holder.name}${isMine ? ' (YOU)' : ''}`
        : 'OPEN'
      slotCard.appendChild(el('div', 'nw-slot-holder', holderText))

      if (isMine) {
        const relBtn = el('button', 'nw-btn nw-btn-sm', 'RELEASE')
        relBtn.dataset.testid = `mp-release-${slot}`
        relBtn.addEventListener('click', () => this.callbacks.onMpReleaseToLobby())
        slotCard.appendChild(relBtn)
      } else {
        const claimBtn = el(
          'button',
          'nw-btn nw-btn-sm nw-btn-hi',
          !snap.discoveryReady ? 'DISCOVERING...' : holder ? 'OCCUPIED' : 'CLAIM SHIP'
        ) as HTMLButtonElement
        claimBtn.disabled = !snap.discoveryReady || holder !== null
        claimBtn.dataset.testid = `mp-claim-${slot}`
        claimBtn.addEventListener('click', () => this.callbacks.onMpClaimSlot(slot))
        slotCard.appendChild(claimBtn)
      }
      slotGrid.appendChild(slotCard)
    }
    card.appendChild(slotGrid)

    // Spectate toggle
    const specRow = el('div', 'nw-row')
    const specBtn = el(
      'button',
      `nw-btn nw-btn-sm${snap.selfRole === 'spectator' ? ' nw-btn-hi' : ''}`,
      snap.selfRole === 'spectator' ? 'SPECTATOR ROLE ACTIVE' : 'JOIN AS SPECTATOR'
    )
    specBtn.style.flex = '1'
    specBtn.dataset.testid = 'mp-spectate-btn'
    specBtn.addEventListener('click', () => this.callbacks.onMpStartSpectating())
    specRow.appendChild(specBtn)
    card.appendChild(specRow)

    // Connected peers list
    card.appendChild(
      el('div', 'nw-section-label', `Connected Peers (${snap.peers.length} / 31)`)
    )
    if (snap.peers.length === 0) {
      const empty = el('p', 'nw-hint', 'No other pilots in this room yet. Share the invite link!')
      empty.style.marginTop = '4px'
      empty.style.marginBottom = '12px'
      card.appendChild(empty)
    } else {
      const table = el('table', 'nw-stats')
      table.innerHTML = `
        <thead><tr><th>Pilot</th><th>Role</th><th>Route / RTT</th></tr></thead>
        <tbody>
          ${snap.peers
            .map((p) => {
              const roleLabel = !p.compatible
                ? `Incompatible (${escapeHtml(p.incompatibleReason ?? 'mismatch')})`
                : p.role === 'player'
                  ? `Ship ${p.slot + 1}${p.away ? ' (Away)' : ''}`
                  : p.role === 'spectator'
                    ? 'Spectator'
                    : 'Lobby'
              const rttLabel = p.rttMs !== null ? `${p.rttMs} ms` : '…'
              const routeLabel = p.route === 'relay' ? 'Relay' : p.route === 'direct' ? 'Direct' : '—'
              return `<tr><td>${escapeHtml(p.name)}</td><td>${roleLabel}</td><td>${routeLabel} · ${rttLabel}</td></tr>`
            })
            .join('')}
        </tbody>
      `
      card.appendChild(table)
    }

    // Footer actions
    const canLaunch = snap.selfRole === 'player' || snap.selfRole === 'spectator'
    const actions = el('div', 'nw-actions')
    const launchBtn = el(
      'button',
      'nw-btn nw-btn-hi',
      snap.selfRole === 'spectator' ? 'ENTER AS SPECTATOR' : 'LAUNCH INTO ARENA'
    ) as HTMLButtonElement
    launchBtn.disabled = !canLaunch
    launchBtn.dataset.testid = 'mp-launch-btn'
    launchBtn.addEventListener('click', () => this.callbacks.onMpEnterFlight())
    actions.appendChild(launchBtn)

    const footerRow = el('div', 'nw-row')
    footerRow.style.marginBottom = '0'
    const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
    settingsBtn.style.flex = '1'
    settingsBtn.addEventListener('click', () => this.openModal('settings'))
    const leaveBtn = el('button', 'nw-btn nw-btn-primary', 'LEAVE ROOM')
    leaveBtn.style.flex = '1'
    leaveBtn.dataset.testid = 'mp-leave-btn'
    leaveBtn.addEventListener('click', () => this.callbacks.onMpLeaveRoom())
    footerRow.appendChild(settingsBtn)
    footerRow.appendChild(leaveBtn)
    actions.appendChild(footerRow)

    card.appendChild(actions)
    this.root.appendChild(card)
  }

  private renderMultiplayerFlightMenu(mp: MultiplayerUiState): void {
    const card = el('div', 'nw-card')
    card.appendChild(el('h2', 'nw-heading', 'MULTIPLAYER MENU'))
    card.appendChild(
      el(
        'p',
        'nw-subtitle',
        `ROOM: ${mp.snapshot?.roomName ?? ''} · LIVE SIMULATION CONTINUES`
      )
    )

    const actions = el('div', 'nw-actions')
    const resumeBtn = el('button', 'nw-btn nw-btn-hi', 'RESUME FLIGHT')
    resumeBtn.addEventListener('click', () => this.callbacks.onMpResumeFlight())
    actions.appendChild(resumeBtn)

    const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
    settingsBtn.addEventListener('click', () => this.openModal('settings'))
    actions.appendChild(settingsBtn)

    const lobbyBtn = el('button', 'nw-btn', 'RETURN TO LOBBY')
    lobbyBtn.addEventListener('click', () => this.callbacks.onMpReturnToLobby())
    actions.appendChild(lobbyBtn)

    const leaveBtn = el('button', 'nw-btn nw-btn-primary', 'LEAVE ROOM')
    leaveBtn.addEventListener('click', () => this.callbacks.onMpLeaveRoom())
    actions.appendChild(leaveBtn)

    card.appendChild(actions)
    this.root.appendChild(card)
  }

  private renderLevelIntro(): void {
    const world = this.campaign.world
    if (!world) return

    const screen = el('div', 'nw-retro-screen nw-retro-level-intro')

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(
      this.makeUtilityButton('← Back (ESC)', () => this.callbacks.onBackFromLevelIntro(), 'btn-intro-back')
    )
    topbar.appendChild(left)
    topbar.appendChild(el('div', 'nw-topbar-right'))
    screen.appendChild(topbar)

    screen.appendChild(el('h2', 'nw-retro-heading nw-intro-heading', `Level ${this.campaign.level}`))

    const rowsWrap = el('div', 'nw-intro-rows')
    for (const row of getLevelIntroRows(world)) {
      const rowEl = el('div', 'nw-intro-row')
      rowEl.dataset.testid = `intro-row-${row.kind}`

      rowEl.appendChild(el('div', 'nw-intro-name', row.name))
      rowEl.appendChild(el('div', 'nw-intro-count', String(row.count)))
      rowEl.appendChild(this.registerSlot(row.modelName, 'tumble', 'nw-model-slot nw-intro-slot', 1.05))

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

    const contPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to continue') as HTMLButtonElement
    contPrompt.type = 'button'
    contPrompt.dataset.testid = 'btn-level-continue'
    contPrompt.addEventListener('click', () => this.callbacks.onBeginFlight())
    screen.appendChild(contPrompt)

    this.root.appendChild(screen)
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

    const screen = el('div', 'nw-retro-screen nw-retro-complete')

    const topbar = el('div', 'nw-topbar')
    topbar.appendChild(el('div', 'nw-topbar-left', `SCORE: ${summary.newScore}`))
    topbar.appendChild(el('div', 'nw-topbar-right'))
    screen.appendChild(topbar)

    screen.appendChild(
      el('h2', 'nw-retro-heading', `Level ${summary.completedLevel} Completed`)
    )

    // Authentic row of spinning surviving pods (src/screens.c L170-176)
    const podRow = el('div', 'nw-complete-pods')
    for (let i = 0; i < summary.podsSurvived; i++) {
      podRow.appendChild(this.registerSlot('pod', 'tumble', 'nw-model-slot nw-complete-pod-slot', 1.0))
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

    const nextPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to continue') as HTMLButtonElement
    nextPrompt.type = 'button'
    nextPrompt.dataset.testid = 'btn-level-next'
    nextPrompt.addEventListener('click', () => this.callbacks.onNextLevel())
    screen.appendChild(nextPrompt)

    this.root.appendChild(screen)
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
        <tr><td>Missile (SP) / Cloak (MP)</td><td>Enter / F / Right Click</td></tr>
        <tr><td>Radar Zoom</td><td>Numpad +/- or =/-</td></tr>
        <tr><td>Pause / Menu</td><td>F2 / P / Esc</td></tr>
      </tbody>
    `
    card.appendChild(table)
    card.appendChild(
      el(
        'p',
        'nw-hint',
        'Single-player: protect the 6 pods and collect satellites. Multiplayer: dogfight up to 4 pilots — collect blue/cyan satellites to charge your Cloak.'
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
    const card = el('div', 'nw-card nw-card-settings')
    card.appendChild(el('h2', 'nw-heading', 'SETTINGS'))

    const update = (patch: Partial<UserSettings>): void => {
      this.callbacks.onUpdateSettings({ ...this.getSettings(), ...patch })
      this.render()
    }

    const switchTab = (next: SettingsTab, focusNew = false): void => {
      if (this.settingsTab === next) return
      this.flushPendingInputs?.()
      this.flushPendingInputs = null
      this.listeningKey = null
      this.settingsTab = next
      this.settingsScrollTop = 0
      this.render()
      if (focusNew) {
        const btn = this.root.querySelector<HTMLButtonElement>(`#nw-tab-${next}`)
        btn?.focus()
      }
    }

    // 4-column tab bar (single row at both 390x844 portrait and 844x390 landscape)
    const tabList = el('div', 'nw-tabs')
    tabList.setAttribute('role', 'tablist')
    for (let i = 0; i < SETTINGS_TABS.length; i++) {
      const tab = SETTINGS_TABS[i]!
      const active = this.settingsTab === tab.id
      const btn = el('button', `nw-tab${active ? ' active' : ''}`, tab.label)
      btn.type = 'button'
      btn.id = `nw-tab-${tab.id}`
      btn.dataset.testid = `settings-tab-${tab.id}`
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(active))
      btn.setAttribute('aria-controls', 'nw-settings-panel')
      btn.tabIndex = active ? 0 : -1
      btn.addEventListener('click', () => switchTab(tab.id))
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          const next = SETTINGS_TABS[(i + 1) % SETTINGS_TABS.length]!
          switchTab(next.id, true)
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          const prev = SETTINGS_TABS[(i - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length]!
          switchTab(prev.id, true)
        }
      })
      tabList.appendChild(btn)
    }
    card.appendChild(tabList)

    // Scrollable middle panel
    const body = el('div', 'nw-settings-body')
    body.id = 'nw-settings-panel'
    body.dataset.tab = this.settingsTab
    body.setAttribute('role', 'tabpanel')
    body.setAttribute('aria-labelledby', `nw-tab-${this.settingsTab}`)

    if (this.settingsTab === 'general') {
      body.appendChild(
        selectField(
          'Graphics Mode',
          s.graphicsMode,
          [
            ['polygons', 'Polygons (Classic EGA)'],
            ['lines', 'Lines (Wireframe)']
          ],
          (v) => update({ graphicsMode: v as UserSettings['graphicsMode'] })
        )
      )
      body.appendChild(
        selectField(
          'Viewport Framing',
          s.framingMode,
          [
            ['widescreen', 'Widescreen (Full Viewport)'],
            ['4:3', 'Classic 4:3']
          ],
          (v) => update({ framingMode: v as UserSettings['framingMode'] })
        )
      )
      if (isFullscreenSupported()) {
        const fsRow = el('div', 'nw-field')
        fsRow.appendChild(el('span', '', 'Display'))
        const fsBtn = el(
          'button',
          'nw-btn nw-btn-sm',
          isFullscreen() ? 'EXIT FULLSCREEN' : 'ENTER FULLSCREEN'
        )
        fsBtn.type = 'button'
        fsBtn.addEventListener('click', () => {
          void toggleFullscreen().then(() => this.render())
        })
        fsRow.appendChild(fsBtn)
        body.appendChild(fsRow)
      } else if (isTouchDeviceDefault() && !isStandalonePwa()) {
        body.appendChild(
          el(
            'p',
            'nw-hint',
            'Tip: On iPhone Safari, tap Share → Add to Home Screen to launch NetWars in true fullscreen mode.'
          )
        )
      }
      body.appendChild(
        selectField(
          'Sound',
          s.soundEnabled ? 'on' : 'off',
          [
            ['on', 'PC Speaker (Web Audio)'],
            ['off', 'Off']
          ],
          (v) => update({ soundEnabled: v === 'on' })
        )
      )
      body.appendChild(
        rangeField('Volume', s.soundVolume, 0, 1, 0.05, (v) => update({ soundVolume: v }))
      )
    } else if (this.settingsTab === 'controls') {
      body.appendChild(
        selectField(
          'Steering Control',
          s.controlMode,
          [
            ['keyboard', 'Keyboard'],
            ['mouse_normal', 'Normal Mouse (Pointer Lock)'],
            ['mouse_reversed', 'Reversed Mouse (Pointer Lock)']
          ],
          (v) => update({ controlMode: v as UserSettings['controlMode'] })
        )
      )
      body.appendChild(
        rangeField('Mouse Sensitivity', s.mouseSensitivity, 0.3, 2.5, 0.1, (v) =>
          update({ mouseSensitivity: v })
        )
      )

      const keyHeading = el('div', 'nw-section-label', 'Key Bindings (click to rebind, ESC to cancel)')
      body.appendChild(keyHeading)

      const keyGrid = el('div', 'nw-keybind-grid')
      for (const action of Object.keys(KEY_LABELS) as KeyName[]) {
        const item = el('div', 'nw-keybind-item')
        item.appendChild(el('span', 'nw-keybind-label', KEY_LABELS[action]))
        const isListening = this.listeningKey === action
        const btn = el(
          'button',
          `nw-btn nw-keybind-btn${isListening ? ' nw-btn-hi' : ''}`,
          isListening ? 'Press a key...' : s.keyBindings[action].join(', ')
        )
        btn.type = 'button'
        btn.dataset.testid = `keybind-${action}`
        btn.addEventListener('click', () => {
          this.listeningKey = action
          this.render()
        })
        item.appendChild(btn)
        keyGrid.appendChild(item)
      }
      body.appendChild(keyGrid)
    } else if (this.settingsTab === 'mobile') {
      body.appendChild(
        selectField(
          'Touch Controls',
          s.touchControlsMode,
          [
            ['auto', 'Auto (Phones & Tablets)'],
            ['on', 'Always On'],
            ['off', 'Off']
          ],
          (v) => update({ touchControlsMode: v as UserSettings['touchControlsMode'] })
        )
      )
      body.appendChild(
        selectField(
          'Touch Layout',
          s.touchHandedness,
          [
            ['left_stick', 'Left Stick · Right Fire'],
            ['right_stick', 'Right Stick · Left Fire']
          ],
          (v) => update({ touchHandedness: v as UserSettings['touchHandedness'] })
        )
      )
      body.appendChild(
        rangeField('Touch Sensitivity', s.touchSensitivity, 0.4, 2.0, 0.1, (v) =>
          update({ touchSensitivity: v })
        )
      )
      body.appendChild(
        rangeField('Stick Deadzone', s.touchDeadzone, 0.05, 0.3, 0.01, (v) =>
          update({ touchDeadzone: v })
        )
      )

      const gyroPerm = this.callbacks.getGyroPermissionState()
      body.appendChild(
        selectField(
          'Gyroscope Steering',
          s.gyroEnabled ? 'on' : 'off',
          [
            ['off', 'Off'],
            ['on', gyroPerm === 'unsupported' ? 'On (Unsupported here)' : 'On (Tilt to Steer)']
          ],
          (v) => update({ gyroEnabled: v === 'on' })
        )
      )
      if (s.gyroEnabled) {
        if (gyroPerm === 'needs_gesture') {
          const permBtn = el('button', 'nw-btn nw-btn-hi nw-btn-sm', 'GRANT GYROSCOPE PERMISSION')
          permBtn.type = 'button'
          permBtn.style.width = '100%'
          permBtn.style.marginBottom = '10px'
          permBtn.addEventListener('click', () => this.callbacks.onRequestGyroPermission())
          body.appendChild(permBtn)
        } else if (gyroPerm === 'denied') {
          body.appendChild(
            el(
              'div',
              'nw-notice',
              'Gyroscope permission was denied by the browser. Re-enable Motion & Orientation Access in browser settings.'
            )
          )
        }
        body.appendChild(
          rangeField('Gyro Sensitivity', s.gyroSensitivity, 0.4, 2.0, 0.1, (v) =>
            update({ gyroSensitivity: v })
          )
        )
        body.appendChild(
          selectField(
            'Gyro Pitch Axis (Vertical)',
            s.gyroInvertedPitch ? 'inverted' : 'normal',
            [
              ['normal', 'Normal'],
              ['inverted', 'Inverted']
            ],
            (v) => update({ gyroInvertedPitch: v === 'inverted' })
          )
        )
        body.appendChild(
          selectField(
            'Gyro Yaw Axis (Horizontal)',
            s.gyroInvertedYaw ? 'inverted' : 'normal',
            [
              ['normal', 'Normal'],
              ['inverted', 'Inverted']
            ],
            (v) => update({ gyroInvertedYaw: v === 'inverted' })
          )
        )
      }
    } else if (this.settingsTab === 'network') {
      const nameField = textField('Pilot Callsign', s.playerName, 'Pilot', (v) =>
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          playerName: v.trim().slice(0, 16) || 'Pilot'
        })
      )
      const nameInp = nameField.querySelector('input')!
      nameInp.dataset.testid = 'settings-callsign'
      body.appendChild(nameField)

      const urlField = textField('TURN Broker URL', s.turnBrokerUrl, 'https://...', (v) =>
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          turnBrokerUrl: v.trim()
        })
      )
      const urlInp = urlField.querySelector('input')!
      urlInp.dataset.testid = 'settings-turn-url'
      body.appendChild(urlField)

      const keyField = textField(
        'TURN API Key',
        s.turnAccessKey,
        'Optional Bearer token',
        (v) =>
          this.callbacks.onUpdateSettings({
            ...this.getSettings(),
            turnAccessKey: v.trim()
          }),
        'password'
      )
      const keyInp = keyField.querySelector('input')!
      keyInp.dataset.testid = 'settings-turn-key'
      body.appendChild(keyField)

      // Flush explicitly before tab switch or DONE (handles iOS/macOS Safari button-click blur quirk)
      this.flushPendingInputs = () => {
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          playerName: nameInp.value.trim().slice(0, 16) || 'Pilot',
          turnBrokerUrl: urlInp.value.trim(),
          turnAccessKey: keyInp.value.trim()
        })
      }
    }

    card.appendChild(body)

    // Fixed footer (always visible without scrolling)
    const footer = el('div', 'nw-settings-footer')
    const resetBtn = el('button', 'nw-btn', 'RESET DEFAULTS')
    resetBtn.type = 'button'
    resetBtn.addEventListener('click', () => {
      // Discard pending input flush so stale text fields don't overwrite defaults
      this.flushPendingInputs = null
      this.listeningKey = null
      this.callbacks.onUpdateSettings(defaultSettings())
      this.render()
    })
    const doneBtn = el('button', 'nw-btn nw-btn-hi', 'DONE')
    doneBtn.type = 'button'
    doneBtn.dataset.testid = 'settings-done-btn'
    doneBtn.addEventListener('click', () => this.closeModal())
    footer.appendChild(resetBtn)
    footer.appendChild(doneBtn)
    card.appendChild(footer)

    this.root.appendChild(card)
    body.scrollTop = this.settingsScrollTop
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

function textField(
  label: string,
  value: string,
  placeholder: string,
  onChange: (v: string) => void,
  type: 'text' | 'password' = 'text'
): HTMLElement {
  const row = el('div', 'nw-field')
  row.appendChild(el('span', '', label))
  const inp = document.createElement('input')
  inp.type = type
  inp.value = value
  inp.placeholder = placeholder
  inp.addEventListener('input', () => onChange(inp.value))
  inp.addEventListener('change', () => onChange(inp.value))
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
