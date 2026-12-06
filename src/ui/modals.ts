/**
 * Mounted Modal views: High Scores, Controls Help, and Tabbed Settings.
 */

import {
  isFullscreen,
  isFullscreenSupported,
  isStandalonePwa,
  isTouchDeviceDefault,
  toggleFullscreen
} from '../app/mobile'
import { defaultSettings, normalizePlayerName, type UserSettings } from '../app/settings'
import { formatShortUserId, pilotIdentityStore } from '../net/identity'
import { canUseWebCrypto } from '../net/invite'
import {
  ACTION_LABELS,
  BINDABLE_ACTIONS,
  bindTwoStepConfirm,
  createMicDeviceSelect,
  el,
  formatKeyCodes,
  labeledField,
  makeUtilityButton,
  rangeField,
  selectField,
  SETTINGS_TABS,
  textField,
  type MicDeviceSelectHandle,
  type MountedView,
  type SettingsTab,
  type UiViewContext
} from './dom'

export function mountHighScoresModal(ctx: UiViewContext): MountedView {
  const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-hiscores')
  screen.setAttribute('role', 'dialog')
  screen.setAttribute('aria-modal', 'true')
  screen.setAttribute('aria-labelledby', 'nw-hiscores-title')
  screen.tabIndex = -1

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(makeUtilityButton('← Close (ESC)', () => ctx.closeModal()))
  topbar.appendChild(left)
  topbar.appendChild(el('div', 'nw-topbar-right'))
  screen.appendChild(topbar)

  const title = el('h2', 'nw-retro-heading', 'High Score Table')
  title.id = 'nw-hiscores-title'
  screen.appendChild(title)

  const list = el('div', 'nw-hiscores-list')
  for (const entry of ctx.campaign.highScores) {
    const row = el('div', 'nw-hiscores-row')
    row.appendChild(el('span', 'nw-hiscores-score', String(entry.score)))
    row.appendChild(el('span', 'nw-hiscores-dots', '................'))
    row.appendChild(el('span', 'nw-hiscores-initials', entry.initials))
    list.appendChild(row)
  }
  screen.appendChild(list)

  const closeBtn = el('button', 'nw-retro-prompt', 'Press ESC or ENTER to close')
  closeBtn.type = 'button'
  closeBtn.dataset.testid = 'hiscores-close-btn'
  closeBtn.addEventListener('click', () => ctx.closeModal())
  screen.appendChild(closeBtn)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root'
  }
}

export function mountControlsModal(ctx: UiViewContext): MountedView {
  const s = ctx.getSettings()
  const kb = s.keyBindings
  const isMp = ctx.getMpState() !== null
  const isTouch = isTouchDeviceDefault()
  const mouseActive = s.controlMode !== 'keyboard'
  const mouseReversed = s.controlMode === 'mouse_reversed'
  const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-help')
  screen.setAttribute('role', 'dialog')
  screen.setAttribute('aria-modal', 'true')
  screen.setAttribute('aria-labelledby', 'nw-help-title')
  screen.tabIndex = -1

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(makeUtilityButton('← Close (ESC)', () => ctx.closeModal()))
  topbar.appendChild(left)
  topbar.appendChild(el('div', 'nw-topbar-right'))
  screen.appendChild(topbar)

  const body = el('div', 'nw-help-body')
  const headingText = isTouch
    ? 'Controls & Flight Guide:'
    : mouseActive
      ? 'Keyboard & Mouse Controls:'
      : 'Keyboard Controls:'
  const heading = el('h2', 'nw-help-heading', headingText)
  heading.id = 'nw-help-title'
  body.appendChild(heading)

  interface HelpToken {
    text: string
    unbound?: boolean
  }
  const keyTok = (codes: readonly string[]): HelpToken => ({
    text: formatKeyCodes(codes),
    unbound: codes.length === 0
  })
  const litTok = (text: string): HelpToken => ({ text })

  const rows: readonly { id: string; tokens: readonly HelpToken[]; action: string }[] = [
    {
      id: 'pitch',
      tokens: [
        keyTok(kb.up),
        litTok(' · '),
        keyTok(kb.down),
        ...(mouseActive
          ? [litTok(mouseReversed ? ' (or MOUSE Y, reversed)' : ' (or MOUSE Y)')]
          : [])
      ],
      action: 'Pitch Up / Down'
    },
    {
      id: 'yaw',
      tokens: [
        keyTok(kb.left),
        litTok(' · '),
        keyTok(kb.right),
        ...(mouseActive ? [litTok(' (or MOUSE X)')] : [])
      ],
      action: 'Yaw Left / Right'
    },
    { id: 'shift', tokens: [keyTok(kb.shift)], action: 'Accelerate' },
    { id: 'ctrl', tokens: [keyTok(kb.ctrl)], action: 'Decelerate' },
    {
      id: 'fire',
      tokens: [keyTok(kb.fire), ...(mouseActive ? [litTok(' or LEFT CLICK')] : [])],
      action: 'Fire'
    },
    { id: 'zoom_in', tokens: [keyTok(kb.zoom_in)], action: 'Radar zoom in' },
    { id: 'zoom_out', tokens: [keyTok(kb.zoom_out)], action: 'Radar zoom out' },
    {
      id: 'missile',
      tokens: [keyTok(kb.missile), ...(mouseActive ? [litTok(' or RIGHT CLICK')] : [])],
      action: isMp
        ? 'Activate Cloaking Device (Multi-player)'
        : 'Fire Missile (Single-player) / Cloak (Multi-player)'
    },
    {
      id: 'voice',
      tokens: [keyTok(s.voiceKeyCodes)],
      action: 'Toggle Microphone (Multi-player)'
    },
    { id: 'esc', tokens: [litTok('ESC')], action: 'Exit / Menu' },
    { id: 'pause', tokens: [litTok('F2 / P')], action: 'Pause game (Single-player only)' }
  ]

  const list = el('div', 'nw-help-list')
  for (const r of rows) {
    const row = el('div', 'nw-help-row')
    row.dataset.testid = `help-row-${r.id}`
    const keysSpan = el('span', 'nw-help-keys')
    for (const tok of r.tokens) {
      if (tok.unbound) {
        keysSpan.appendChild(el('span', 'nw-help-unbound', tok.text))
      } else {
        keysSpan.appendChild(document.createTextNode(tok.text))
      }
    }
    row.appendChild(keysSpan)
    row.appendChild(el('span', 'nw-help-action', r.action))
    list.appendChild(row)
  }
  body.appendChild(list)

  const notes = el('div', 'nw-help-notes')
  notes.appendChild(el('p', '', 'Use the RADAR DISPLAY (bottom right) to locate your enemies.'))
  notes.appendChild(el('p', '', 'Collect SATELLITES to restore shields and customize ship.'))
  if (isMp) {
    notes.appendChild(
      el(
        'p',
        '',
        'Multi-player: choose one of 4 ships or Spectate. Collect blue/cyan satellites to charge your Cloak.'
      )
    )
  } else {
    notes.appendChild(
      el(
        'p',
        '',
        'Single-player: protect the 6 Pods from Pirates — losing all Pods unleashes Mutant waves.'
      )
    )
  }
  if (isTouch) {
    notes.appendChild(
      el(
        'p',
        '',
        'Mobile: use the virtual stick (or Gyroscope in Settings → Mobile) and FIRE / THRUST / MISSILE buttons.'
      )
    )
  }
  body.appendChild(notes)
  screen.appendChild(body)

  const closeBtn = el('button', 'nw-retro-prompt nw-help-close', 'Press ESC or ENTER to close')
  closeBtn.type = 'button'
  closeBtn.dataset.testid = 'help-close-btn'
  closeBtn.addEventListener('click', () => ctx.closeModal())
  screen.appendChild(closeBtn)

  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root'
  }
}

export function mountSettingsModal(ctx: UiViewContext): MountedView {
  const s = ctx.getSettings()
  const settingsState = ctx.state.settings
  const mountedTab = settingsState.tab
  let flushPending: (() => void) | null = null
  let micPicker: MicDeviceSelectHandle | null = null

  const card = el('div', 'nw-card nw-card-settings')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-labelledby', 'nw-settings-title')
  card.tabIndex = -1
  const settingsTitle = el('h2', 'nw-heading', 'SETTINGS')
  settingsTitle.id = 'nw-settings-title'
  card.appendChild(settingsTitle)

  const update = (patch: Partial<UserSettings>): void => {
    ctx.callbacks.onUpdateSettings({ ...ctx.getSettings(), ...patch })
    ctx.render()
  }

  const switchTab = (next: SettingsTab, focusNew = false): void => {
    if (settingsState.tab === next) return
    flushPending?.()
    flushPending = null
    settingsState.listeningKey = null
    settingsState.remapNotice = null
    settingsState.tab = next
    settingsState.scrollTop = 0
    ctx.render()
    if (focusNew) {
      const btn = ctx.root.querySelector<HTMLButtonElement>(`#nw-tab-${next}`)
      btn?.focus()
    }
  }

  // 4-column tab bar (single row at both 390x844 portrait and 844x390 landscape)
  const tabList = el('div', 'nw-tabs')
  tabList.setAttribute('role', 'tablist')
  for (let i = 0; i < SETTINGS_TABS.length; i++) {
    const tab = SETTINGS_TABS[i]!
    const active = mountedTab === tab.id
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
  body.dataset.tab = mountedTab
  body.setAttribute('role', 'tabpanel')
  body.setAttribute('aria-labelledby', `nw-tab-${mountedTab}`)

  if (mountedTab === 'general') {
    body.appendChild(el('div', 'nw-section-label nw-section-label-first', 'Display'))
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
      fsRow.appendChild(el('span', '', 'Fullscreen'))
      const fsBtn = el(
        'button',
        'nw-btn nw-btn-sm',
        isFullscreen() ? 'EXIT FULLSCREEN' : 'ENTER FULLSCREEN'
      )
      fsBtn.type = 'button'
      fsBtn.addEventListener('click', () => {
        void toggleFullscreen().then(() => ctx.render())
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
    body.appendChild(el('div', 'nw-section-label', 'Audio'))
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
    body.appendChild(el('div', 'nw-section-label', 'Voice'))
    body.appendChild(
      selectField(
        'Incoming Voice',
        s.voiceDeafened ? 'muted' : 'on',
        [
          ['on', 'Enabled'],
          ['muted', 'Muted (Deafen)']
        ],
        (v) => update({ voiceDeafened: v === 'muted' })
      )
    )
    body.appendChild(
      rangeField('Voice Volume', s.voiceVolume, 0, 1, 0.05, (v) => update({ voiceVolume: v }))
    )

    micPicker = createMicDeviceSelect({
      testId: 'settings-mic-device',
      devices: ctx.getAudioInputDevices(),
      getSelectedId: () => ctx.getSettings().voiceDeviceId,
      onChange: (deviceId) => update({ voiceDeviceId: deviceId })
    })
    body.appendChild(labeledField('Microphone Input', micPicker.select, undefined, 'nw-mic'))
  } else if (mountedTab === 'controls') {
    const steerField = selectField(
      'Steering Control',
      s.controlMode,
      [
        ['keyboard', 'Keyboard'],
        ['mouse_normal', 'Normal Mouse (Pointer Lock)'],
        ['mouse_reversed', 'Reversed Mouse (Pointer Lock)']
      ],
      (v) => update({ controlMode: v as UserSettings['controlMode'] })
    )
    const steerSelect = steerField.querySelector('select')
    if (steerSelect) steerSelect.dataset.testid = 'settings-control-mode'
    body.appendChild(steerField)
    body.appendChild(
      rangeField('Mouse Sensitivity', s.mouseSensitivity, 0.3, 2.5, 0.1, (v) =>
        update({ mouseSensitivity: v })
      )
    )

    body.appendChild(el('div', 'nw-section-label', 'Key Bindings (click to rebind, ESC to cancel)'))

    if (settingsState.remapNotice) {
      const noticeEl = el('div', 'nw-notice', settingsState.remapNotice)
      noticeEl.setAttribute('role', 'status')
      noticeEl.setAttribute('aria-live', 'polite')
      noticeEl.dataset.testid = 'remap-notice'
      body.appendChild(noticeEl)
    }

    const keyGrid = el('div', 'nw-keybind-grid')
    for (const action of BINDABLE_ACTIONS) {
      const item = el('div', 'nw-keybind-item')
      item.appendChild(el('span', 'nw-keybind-label', ACTION_LABELS[action]))
      const isListening = settingsState.listeningKey === action
      const codes = action === 'voice' ? s.voiceKeyCodes : s.keyBindings[action]
      const isUnbound = !isListening && codes.length === 0
      const btn = el(
        'button',
        `nw-btn nw-keybind-btn${isListening ? ' nw-btn-hi' : ''}${isUnbound ? ' nw-keybind-unbound' : ''}`,
        isListening ? 'Press a key...' : formatKeyCodes(codes)
      )
      btn.type = 'button'
      btn.dataset.testid = `keybind-${action}`
      btn.addEventListener('click', () => {
        settingsState.listeningKey = action
        settingsState.remapNotice = null
        ctx.render()
      })
      item.appendChild(btn)
      keyGrid.appendChild(item)
    }
    body.appendChild(keyGrid)
  } else if (mountedTab === 'mobile') {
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

    const gyroPerm = ctx.callbacks.getGyroPermissionState()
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
        permBtn.addEventListener('click', () => ctx.callbacks.onRequestGyroPermission())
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
  } else if (mountedTab === 'network') {
    const cryptoOk = canUseWebCrypto()
    const cachedId = pilotIdentityStore.current
    const idRow = el('div', 'nw-field')
    idRow.appendChild(el('span', '', 'Pilot ID'))
    const idWrap = el('div', 'nw-pilot-id-row')
    const idBadge = el(
      'span',
      'nw-pilot-id-badge',
      !cryptoOk
        ? 'Unavailable (HTTPS)'
        : cachedId
          ? `✓ ${formatShortUserId(cachedId.userId)}`
          : 'Loading…'
    )
    idBadge.dataset.testid = 'settings-pilot-id'
    if (cachedId) {
      idBadge.title = cachedId.userId
    }
    const newIdBtn = el(
      'button',
      'nw-btn nw-btn-sm nw-regen-id-btn',
      settingsState.regeneratingPilotId ? '...' : 'New ID'
    )
    newIdBtn.type = 'button'
    newIdBtn.dataset.testid = 'settings-regenerate-id'
    newIdBtn.disabled = !cryptoOk || settingsState.regeneratingPilotId
    newIdBtn.addEventListener('click', () => {
      if (newIdBtn.disabled || settingsState.regeneratingPilotId) return
      flushPending?.()
      settingsState.regeneratingPilotId = true
      newIdBtn.disabled = true
      newIdBtn.textContent = '...'
      void (async () => {
        try {
          await ctx.callbacks.onRegeneratePilotIdentity()
        } finally {
          settingsState.regeneratingPilotId = false
          if (ctx.getModal() === 'settings') {
            ctx.render()
          }
        }
      })()
    })
    idWrap.appendChild(idBadge)
    idWrap.appendChild(newIdBtn)
    idRow.appendChild(idWrap)
    body.appendChild(idRow)

    const nameField = textField('Pilot Callsign', s.playerName, 'Pilot', (v) =>
      ctx.callbacks.onUpdateSettings({
        ...ctx.getSettings(),
        playerName: normalizePlayerName(v)
      })
    )
    const nameInp = nameField.querySelector('input')!
    nameInp.dataset.testid = 'settings-callsign'
    body.appendChild(nameField)

    const wsField = textField(
      'Signaling WS URL',
      s.wsRelayUrl,
      'wss://relay.example/ws (optional)',
      (v) =>
        ctx.callbacks.onUpdateSettings({
          ...ctx.getSettings(),
          wsRelayUrl: v.trim().slice(0, 256)
        })
    )
    const wsInp = wsField.querySelector('input')!
    wsInp.maxLength = 256
    wsInp.autocapitalize = 'none'
    wsInp.spellcheck = false
    wsInp.dataset.testid = 'settings-ws-url'
    body.appendChild(wsField)

    const urlField = textField('TURN Broker URL', s.turnBrokerUrl, 'https://...', (v) =>
      ctx.callbacks.onUpdateSettings({
        ...ctx.getSettings(),
        turnBrokerUrl: v.trim()
      })
    )
    const urlInp = urlField.querySelector('input')!
    urlInp.autocapitalize = 'none'
    urlInp.spellcheck = false
    urlInp.dataset.testid = 'settings-turn-url'
    body.appendChild(urlField)

    const keyField = textField(
      'TURN API Key',
      s.turnAccessKey,
      'Optional Bearer token',
      (v) =>
        ctx.callbacks.onUpdateSettings({
          ...ctx.getSettings(),
          turnAccessKey: v.trim()
        }),
      'password'
    )
    const keyInp = keyField.querySelector('input')!
    keyInp.dataset.testid = 'settings-turn-key'
    body.appendChild(keyField)

    // Flush explicitly before tab switch or DONE (handles iOS/macOS Safari button-click blur quirk)
    flushPending = () => {
      ctx.callbacks.onUpdateSettings({
        ...ctx.getSettings(),
        playerName: nameInp.value.trim().slice(0, 16) || 'Pilot',
        wsRelayUrl: wsInp.value.trim().slice(0, 256),
        turnBrokerUrl: urlInp.value.trim(),
        turnAccessKey: keyInp.value.trim()
      })
    }
  }

  card.appendChild(body)

  // Fixed footer (always visible without scrolling)
  const footer = el('div', 'nw-settings-footer')
  const resetBtn = el('button', 'nw-btn nw-reset-btn', 'RESET DEFAULTS')
  resetBtn.type = 'button'
  resetBtn.dataset.testid = 'settings-reset-btn'
  const disarmReset = bindTwoStepConfirm(resetBtn, 'RESET DEFAULTS', 'CONFIRM RESET?', () => {
    // Discard pending input flush so stale text fields don't overwrite defaults
    flushPending = null
    settingsState.listeningKey = null
    settingsState.remapNotice = null
    ctx.callbacks.onUpdateSettings(defaultSettings())
    ctx.render()
  })
  const doneBtn = el('button', 'nw-btn nw-btn-hi', 'DONE')
  doneBtn.type = 'button'
  doneBtn.dataset.testid = 'settings-done-btn'
  doneBtn.addEventListener('click', (e) => ctx.closeModal({ restoreFocus: e.detail === 0 }))
  footer.appendChild(resetBtn)
  footer.appendChild(doneBtn)
  card.appendChild(footer)

  ctx.root.appendChild(card)
  body.scrollTop = settingsState.scrollTop

  return {
    rootClassName: 'nw-overlay-root active',
    beforeUnmount() {
      disarmReset()
      if (ctx.getModal() === 'settings' && mountedTab === settingsState.tab) {
        settingsState.scrollTop = body.scrollTop
      }
    },
    flushPendingInputs() {
      flushPending?.()
    },
    syncMicDevices(devices, selectedId) {
      micPicker?.populate(devices, selectedId)
    }
  }
}
