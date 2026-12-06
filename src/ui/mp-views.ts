/**
 * Mounted Multiplayer screen views:
 * Pre-connect Room Setup, 3D Multiplayer Lobby, Name Entry & Live Scores, and In-Flight Menu.
 */

import type { ModelName } from '../assets/models'
import { canUseWebCrypto } from '../net/invite'
import type { RoomUiSnapshot } from '../net/room'
import {
  bindTwoStepConfirm,
  createMicDeviceSelect,
  createModelSlot,
  createPeerAudioControls,
  createVoiceUnlockButton,
  el,
  formatMicLabel,
  formatPeerNetLabel,
  formatPeerRoleLabel,
  formatPeerVoiceBadge,
  formatRoomNotice,
  formatSignalingBadge,
  labeledField,
  makeCopyInviteButton,
  makeUtilityButton,
  syncPeerClockBadge,
  type MicDeviceSelectHandle,
  type MountedView,
  type MultiplayerUiState,
  type PeerAudioControlsHandle,
  type UiViewContext
} from './dom'

const SHIP_MODELS: readonly ModelName[] = [
  'player_ship_0',
  'player_ship_1',
  'player_ship_2',
  'player_ship_3'
]

/** Compute a structural fingerprint for the connected Lobby view so live metric updates patch in-place. */
export function computeMpLobbyStructureKey(
  mp: Pick<MultiplayerUiState, 'error' | 'inviteUrl'>,
  snap: RoomUiSnapshot,
  peersExpanded: boolean
): string {
  const slotsKey = snap.slots.map((s) => (s ? `${s.peerId}:${s.name}` : '')).join('|')
  const peersKey = snap.peers.map((p) => `${p.peerId}:${p.name}:${p.userId ?? ''}`).join('|')
  return [
    snap.roomName,
    snap.signalingMode,
    snap.encrypted ? '1' : '0',
    snap.privateTopic ? '1' : '0',
    snap.turnStatus,
    snap.turnMessage ?? '',
    mp.error ?? '',
    mp.inviteUrl,
    snap.discoveryReady ? '1' : '0',
    snap.selfRole,
    slotsKey,
    peersExpanded ? '1' : '0',
    peersKey
  ].join('\x1f')
}

/** Compute a structural fingerprint for the In-Flight Menu view so voice updates patch in-place. */
export function computeMpFlightMenuStructureKey(snap: RoomUiSnapshot): string {
  const peersKey = snap.peers.map((p) => `${p.peerId}:${p.name}`).join('|')
  return `${snap.roomName}\x1f${peersKey}`
}

function syncVoiceElements(opts: {
  snap: RoomUiSnapshot
  micBtn?: HTMLButtonElement | null
  micUpper: boolean
  toggleMicHighlightClass?: boolean
  unlockBtn: HTMLElement
  noticeEl: HTMLElement
  peerVoiceEls?: ReadonlyMap<string, HTMLElement>
  peerAudioHandles?: ReadonlyMap<string, PeerAudioControlsHandle>
  draggingRangeEl: HTMLInputElement | null
}): void {
  const v = opts.snap.voice
  if (opts.micBtn) {
    opts.micBtn.textContent = formatMicLabel(v.micStatus, opts.micUpper)
    opts.micBtn.classList.toggle('active', v.micStatus === 'live')
    if (opts.toggleMicHighlightClass) {
      opts.micBtn.classList.toggle('nw-btn-hi', v.micStatus === 'live')
    }
    opts.micBtn.disabled = v.micStatus === 'requesting'
  }
  opts.unlockBtn.style.display = v.autoplayBlocked ? 'inline-block' : 'none'
  const nextNotice = formatRoomNotice(opts.snap)
  opts.noticeEl.textContent = nextNotice
  opts.noticeEl.style.display = nextNotice ? 'block' : 'none'
  if (opts.peerVoiceEls) {
    for (const [peerId, badge] of opts.peerVoiceEls.entries()) {
      badge.textContent = formatPeerVoiceBadge(peerId, v)
    }
  }
  if (opts.peerAudioHandles) {
    for (const handle of opts.peerAudioHandles.values()) {
      handle.sync(v, opts.draggingRangeEl)
    }
  }
}

/** Step 1: Compact Retro Room Connect (skipped automatically on #c=... / #room=... links). */
export function mountMultiplayerConnectView(
  ctx: UiViewContext,
  mp: MultiplayerUiState
): MountedView {
  const slotElements: HTMLElement[] = []
  const s = ctx.getSettings()
  const screen = el('div', 'nw-retro-screen nw-retro-mp-connect')

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton('← Back (ESC)', () => ctx.callbacks.onMpLeaveRoom(), 'mp-leave-btn')
  )
  const right = el('div', 'nw-topbar-right')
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

  screen.appendChild(el('h2', 'nw-retro-heading', 'MULTIPLAYER LOBBY'))
  screen.appendChild(
    createModelSlot(slotElements, 'player_ship_0', 'title', 'nw-model-slot nw-mp-connect-slot', 1.1)
  )

  const form = el('form', 'nw-mp-connect-form')
  if (mp.error) {
    const errEl = el('div', 'nw-notice', mp.error)
    errEl.setAttribute('role', 'alert')
    form.appendChild(errEl)
  }

  let nameVal = s.playerName || 'Pilot'
  let turnUrlVal = s.turnBrokerUrl
  let turnKeyVal = s.turnAccessKey

  const persistConnectSettings = (): void => {
    const cleanName = nameVal.trim().slice(0, 16) || 'Pilot'
    const cleanTurnUrl = turnUrlVal.trim()
    const cleanTurnKey = turnKeyVal.trim()
    const cur = ctx.getSettings()
    if (
      cleanName !== cur.playerName ||
      cleanTurnUrl !== cur.turnBrokerUrl ||
      cleanTurnKey !== cur.turnAccessKey
    ) {
      ctx.callbacks.onUpdateSettings({
        ...cur,
        playerName: cleanName,
        turnBrokerUrl: cleanTurnUrl,
        turnAccessKey: cleanTurnKey
      })
    }
  }

  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  nameInput.maxLength = 16
  nameInput.setAttribute('autocomplete', 'nickname')
  nameInput.value = nameVal
  nameInput.dataset.testid = 'mp-name-input'
  nameInput.addEventListener('input', () => {
    nameVal = nameInput.value
  })
  form.appendChild(labeledField('Pilot Callsign', nameInput, undefined, 'nw-mp-name'))

  let draftRoomVal = mp.draftRoom
  let draftPasswordVal = mp.draftPassword
  let draftPrivateTopicVal = mp.draftPrivateTopic

  const roomInput = document.createElement('input')
  roomInput.type = 'text'
  roomInput.maxLength = 64
  roomInput.autocomplete = 'off'
  roomInput.value = draftRoomVal
  roomInput.dataset.testid = 'mp-room-input'
  roomInput.addEventListener('input', () => {
    draftRoomVal = roomInput.value
    ctx.callbacks.onMpDraftChange({ draftRoom: draftRoomVal })
  })
  form.appendChild(labeledField('Room Name', roomInput, undefined, 'nw-mp-room'))

  const passWrap = el('div', 'nw-input-with-btn')
  const passInput = document.createElement('input')
  passInput.type = 'password'
  passInput.autocomplete = 'off'
  passInput.maxLength = 64
  passInput.placeholder = 'Empty = unencrypted'
  passInput.value = draftPasswordVal
  passInput.dataset.testid = 'mp-password-input'
  const togglePassBtn = el('button', 'nw-btn nw-btn-sm nw-pass-toggle', 'Show')
  togglePassBtn.type = 'button'
  togglePassBtn.dataset.menuUtility = 'true'
  togglePassBtn.dataset.testid = 'mp-password-toggle'
  togglePassBtn.setAttribute('aria-pressed', 'false')
  togglePassBtn.setAttribute('aria-label', 'Show room password')
  togglePassBtn.addEventListener('click', () => {
    const revealed = passInput.type === 'password'
    passInput.type = revealed ? 'text' : 'password'
    togglePassBtn.textContent = revealed ? 'Hide' : 'Show'
    togglePassBtn.setAttribute('aria-pressed', revealed ? 'true' : 'false')
    togglePassBtn.setAttribute('aria-label', revealed ? 'Hide room password' : 'Show room password')
  })
  passWrap.appendChild(passInput)
  passWrap.appendChild(togglePassBtn)
  form.appendChild(labeledField('Room Password', passInput, passWrap, 'nw-mp-pass'))

  const privateRow = el('div', 'nw-field')
  privateRow.appendChild(el('span', '', 'Private Topic'))
  const privateBtn = el('button', 'nw-btn nw-btn-sm nw-private-topic-btn', 'Off — Standard')
  privateBtn.type = 'button'
  privateBtn.dataset.menuUtility = 'true'
  privateBtn.dataset.testid = 'mp-private-topic-toggle'

  const syncPrivateTopicBtn = (): void => {
    const cryptoOk = canUseWebCrypto()
    const hasPass = draftPasswordVal.trim().length > 0
    const effectiveOn = cryptoOk && hasPass && draftPrivateTopicVal
    privateBtn.disabled = mp.connecting || !cryptoOk || !hasPass
    privateBtn.classList.toggle('nw-btn-hi', effectiveOn)
    privateBtn.setAttribute('aria-pressed', effectiveOn ? 'true' : 'false')
    privateBtn.textContent = !cryptoOk
      ? 'Off (Requires HTTPS)'
      : !hasPass
        ? 'Off (Requires password)'
        : effectiveOn
          ? 'On — Stealth Topic'
          : 'Off — Standard'
  }
  syncPrivateTopicBtn()

  passInput.addEventListener('input', () => {
    draftPasswordVal = passInput.value
    ctx.callbacks.onMpDraftChange({ draftPassword: draftPasswordVal })
    syncPrivateTopicBtn()
  })
  privateBtn.addEventListener('click', () => {
    if (privateBtn.disabled) return
    draftPrivateTopicVal = !draftPrivateTopicVal
    ctx.callbacks.onMpDraftChange({ draftPrivateTopic: draftPrivateTopicVal })
    syncPrivateTopicBtn()
  })
  privateRow.appendChild(privateBtn)
  form.appendChild(privateRow)

  const advanced = document.createElement('details')
  advanced.className = 'nw-disclosure'
  if (turnUrlVal.length > 0 || turnKeyVal.length > 0) {
    advanced.open = true
  }
  const advSummary = el('summary', 'nw-disclosure-summary', 'Advanced: TURN Relay (Optional)')
  advanced.appendChild(advSummary)

  const advBody = el('div', 'nw-disclosure-body')
  const turnInput = document.createElement('input')
  turnInput.type = 'url'
  turnInput.placeholder = 'https://turn.example.workers.dev'
  turnInput.value = turnUrlVal
  turnInput.dataset.testid = 'mp-turn-url-input'
  turnInput.addEventListener('input', () => {
    turnUrlVal = turnInput.value
  })
  turnInput.addEventListener('change', () => persistConnectSettings())
  advBody.appendChild(labeledField('TURN Broker URL', turnInput, undefined, 'nw-mp-turn-url'))

  const turnKeyInput = document.createElement('input')
  turnKeyInput.type = 'password'
  turnKeyInput.placeholder = 'Bearer API key (optional)'
  turnKeyInput.value = turnKeyVal
  turnKeyInput.dataset.testid = 'mp-turn-key-input'
  turnKeyInput.addEventListener('input', () => {
    turnKeyVal = turnKeyInput.value
  })
  turnKeyInput.addEventListener('change', () => persistConnectSettings())
  advBody.appendChild(labeledField('TURN API Key', turnKeyInput, undefined, 'nw-mp-turn-key'))

  advanced.appendChild(advBody)
  form.appendChild(advanced)

  const connectActions = el('div', 'nw-mp-connect-actions')
  const joinBtn = el('button', 'nw-btn nw-btn-hi', mp.connecting ? 'CONNECTING…' : 'JOIN ROOM')
  joinBtn.type = 'submit'
  joinBtn.disabled = mp.connecting
  joinBtn.dataset.testid = 'mp-join-btn'
  connectActions.appendChild(joinBtn)

  const randomBtn = el('button', 'nw-btn', 'NEW RANDOM ROOM')
  randomBtn.type = 'button'
  randomBtn.disabled = mp.connecting
  randomBtn.dataset.menuUtility = 'true'
  randomBtn.dataset.testid = 'mp-random-room-btn'
  randomBtn.addEventListener('click', () => {
    const next = ctx.callbacks.onMpRandomizeDraft()
    draftRoomVal = next.draftRoom
    draftPasswordVal = next.draftPassword
    draftPrivateTopicVal = next.draftPrivateTopic
    roomInput.value = next.draftRoom
    passInput.value = next.draftPassword
    syncPrivateTopicBtn()
  })
  connectActions.appendChild(randomBtn)
  form.appendChild(connectActions)

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    if (mp.connecting) return
    persistConnectSettings()
    const cleanPass = draftPasswordVal.trim()
    const effectivePrivateTopic = Boolean(
      canUseWebCrypto() && cleanPass.length > 0 && draftPrivateTopicVal
    )
    ctx.callbacks.onMpJoinRoom(draftRoomVal.trim(), cleanPass, effectivePrivateTopic)
  })

  screen.appendChild(form)
  ctx.root.appendChild(screen)

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    showStars: true,
    flushPendingInputs: persistConnectSettings,
    handleMenuKey(code) {
      if (code === 'F1') {
        ctx.openModal('controls')
        return true
      }
      return false
    },
    syncMultiplayer(kind, nextMp) {
      if (kind !== 'room') return true
      // Preserve form edits; transition to 3D Lobby once snapshot arrives and no input is focused
      if (!nextMp.snapshot || ctx.isEditingOverlayInput()) return true
      return false
    }
  }
}

/** Step 2: Authentic 3D Multiplayer Lobby (lobby_select_slot, src/players.c L249-373). */
export function mountMultiplayerLobbyView(ctx: UiViewContext, mp: MultiplayerUiState): MountedView {
  const snap = mp.snapshot
  if (!snap) {
    return mountMultiplayerConnectView(ctx, mp)
  }

  const slotElements: HTMLElement[] = []
  const slotCells: HTMLElement[] = []
  const peerVoiceEls = new Map<string, HTMLElement>()
  const peerAudioHandles = new Map<string, PeerAudioControlsHandle>()
  const peerCardEls = new Map<
    string,
    { roleEl: HTMLElement; netEl: HTMLElement; clockEl: HTMLElement }
  >()
  let claimPromptBtn: HTMLButtonElement | null = null

  const structureKey = computeMpLobbyStructureKey(mp, snap, ctx.state.mpPeersExpanded)

  const setMpSlotSelection = (next: number): void => {
    const clamped = ((next % 4) + 4) % 4
    if (ctx.state.mpSlotSelection === clamped) return
    ctx.state.mpSlotSelection = clamped
    for (let i = 0; i < slotCells.length; i++) {
      const cell = slotCells[i]!
      const selected = i === clamped
      cell.classList.toggle('selected', selected)
      cell.setAttribute('aria-current', selected ? 'true' : 'false')
    }
    const curSnap = ctx.getMpState()?.snapshot
    if (claimPromptBtn && curSnap) {
      claimPromptBtn.disabled = !curSnap.discoveryReady || curSnap.slots[clamped] !== null
    }
  }

  const screen = el('div', 'nw-retro-screen nw-retro-mp-lobby')

  const menubar = el('div', 'nw-retro-menubar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton('← Leave', () => ctx.callbacks.onMpLeaveRoom(), 'mp-leave-btn')
  )
  left.appendChild(makeCopyInviteButton(mp.inviteUrl))
  const specBtn = makeUtilityButton(
    snap.selfRole === 'spectator' ? 'Spectating ✓' : 'Spectate',
    () => ctx.callbacks.onMpStartSpectating(),
    'mp-spectate-btn'
  )
  specBtn.classList.add('nw-spectate-btn')
  if (snap.selfRole === 'spectator') specBtn.classList.add('active')
  left.appendChild(specBtn)

  const micBtn = makeUtilityButton(
    formatMicLabel(snap.voice.micStatus),
    () => ctx.callbacks.onMpToggleMic(),
    'mp-mic-btn'
  )
  micBtn.classList.add('nw-mic-toggle-btn')
  if (snap.voice.micStatus === 'live') micBtn.classList.add('active')
  micBtn.disabled = snap.voice.micStatus === 'requesting'
  left.appendChild(micBtn)
  left.appendChild(makeUtilityButton('Settings', () => ctx.openModal('settings')))

  const right = el('div', 'nw-topbar-right')
  right.appendChild(
    makeUtilityButton(
      'Controls',
      () => ctx.openModal('controls'),
      undefined,
      'Controls & Help (F1)'
    )
  )
  menubar.appendChild(left)
  menubar.appendChild(right)
  screen.appendChild(menubar)

  const statusWrap = el('div', 'nw-mp-status-wrap')
  statusWrap.appendChild(el('h2', 'nw-retro-heading nw-mp-lobby-heading', 'MULTIPLAYER LOBBY'))
  const badges = el('div', 'nw-badges nw-badges-center')
  const roomBadge = el('span', 'nw-badge', `ROOM: ${snap.roomName}`)
  roomBadge.title = `Room: ${snap.roomName}`
  badges.appendChild(roomBadge)

  const signalInfo = formatSignalingBadge(snap.signalingState, snap.signalingTransports)
  const signalBadge = el(
    'span',
    `nw-badge ${snap.signalingState === 'online' ? 'nw-badge-ok' : 'nw-badge-warn'}`,
    signalInfo.text
  )
  signalBadge.dataset.testid = 'mp-signal-badge'
  signalBadge.title = signalInfo.title
  badges.appendChild(signalBadge)

  const encBadgeText =
    snap.signalingMode === 'tab'
      ? 'LOCAL TABS'
      : snap.encrypted && snap.privateTopic
        ? 'E2E STEALTH'
        : snap.encrypted
          ? 'E2E ENCRYPTED'
          : 'UNENCRYPTED'
  const encBadgeOk = snap.signalingMode === 'tab' || snap.encrypted
  badges.appendChild(
    el('span', `nw-badge ${encBadgeOk ? 'nw-badge-ok' : 'nw-badge-warn'}`, encBadgeText)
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
  statusWrap.appendChild(badges)
  if (mp.error) {
    const errEl = el('div', 'nw-notice', mp.error)
    errEl.setAttribute('role', 'alert')
    statusWrap.appendChild(errEl)
  }

  const noticeMsg = formatRoomNotice(snap)
  const noticeEl = el('div', 'nw-notice', noticeMsg)
  noticeEl.setAttribute('role', 'status')
  noticeEl.setAttribute('aria-live', 'polite')
  noticeEl.style.display = noticeMsg ? 'block' : 'none'
  statusWrap.appendChild(noticeEl)

  const unlockBtn = createVoiceUnlockButton(snap.voice.autoplayBlocked, () =>
    ctx.callbacks.onMpUnlockVoice()
  )
  statusWrap.appendChild(unlockBtn)
  screen.appendChild(statusWrap)

  // 4 Live Spinning 3D Ships (PLAYER 1..4)
  const shipGrid = el('div', 'nw-mp-ship-grid')
  for (let slot = 0; slot < 4; slot++) {
    const holder = snap.slots[slot]
    const selected = ctx.state.mpSlotSelection === slot
    const cell = el('div', `nw-mp-ship-cell${selected ? ' selected' : ''}`)
    cell.dataset.testid = `mp-slot-${slot}`
    cell.setAttribute('aria-current', selected ? 'true' : 'false')
    cell.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') setMpSlotSelection(slot)
    })

    cell.appendChild(el('div', 'nw-mp-player-label', `PLAYER ${slot + 1}`))

    const frame = el('div', 'nw-mp-ship-frame')
    frame.appendChild(
      createModelSlot(
        slotElements,
        SHIP_MODELS[slot]!,
        'tumble',
        'nw-model-slot nw-mp-ship-slot',
        1.1
      )
    )
    frame.addEventListener('click', () => {
      setMpSlotSelection(slot)
      const curSnap = ctx.getMpState()?.snapshot
      if (curSnap?.discoveryReady && curSnap.slots[slot] === null) {
        ctx.callbacks.onMpClaimSlot(slot)
      }
    })
    cell.appendChild(frame)

    const claimBtn = el(
      'button',
      `nw-mp-slot-btn${holder ? ' occupied' : ''}`,
      !snap.discoveryReady ? 'Discovering…' : holder ? `${holder.name} (OCCUPIED)` : 'Free'
    )
    claimBtn.type = 'button'
    claimBtn.disabled = !snap.discoveryReady || holder !== null
    claimBtn.dataset.testid = `mp-claim-${slot}`
    claimBtn.setAttribute(
      'aria-label',
      !snap.discoveryReady
        ? `Discovering Player ${slot + 1} ship status`
        : holder
          ? `${holder.name} (OCCUPIED) — Player ${slot + 1}`
          : `Free — Claim Player ${slot + 1} ship`
    )
    claimBtn.addEventListener('focus', () => setMpSlotSelection(slot))
    claimBtn.addEventListener('click', () => {
      setMpSlotSelection(slot)
      ctx.callbacks.onMpClaimSlot(slot)
    })
    cell.appendChild(claimBtn)

    slotCells.push(cell)
    shipGrid.appendChild(cell)
  }
  screen.appendChild(shipGrid)

  // Bottom CTA + collapsible Connected Peers strip
  const footer = el('div', 'nw-mp-lobby-footer')
  if (snap.selfRole === 'spectator') {
    const launchSpecBtn = el(
      'button',
      'nw-retro-prompt nw-retro-prompt-hi',
      'ENTER AS SPECTATOR (ENTER)'
    )
    launchSpecBtn.type = 'button'
    launchSpecBtn.dataset.testid = 'mp-launch-btn'
    launchSpecBtn.addEventListener('click', () => ctx.callbacks.onMpEnterFlight())
    footer.appendChild(launchSpecBtn)
  } else {
    const claimPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to select ship')
    claimPrompt.type = 'button'
    claimPrompt.disabled = !snap.discoveryReady || snap.slots[ctx.state.mpSlotSelection] !== null
    claimPrompt.addEventListener('click', () => {
      const curSnap = ctx.getMpState()?.snapshot
      if (curSnap?.discoveryReady && curSnap.slots[ctx.state.mpSlotSelection] === null) {
        ctx.callbacks.onMpClaimSlot(ctx.state.mpSlotSelection)
      }
    })
    claimPromptBtn = claimPrompt
    footer.appendChild(claimPrompt)
  }

  const peersBar = el('div', 'nw-mp-peers-bar')
  const peersToggle = makeUtilityButton(
    `Connected Peers (${snap.peers.length} / 31) ${ctx.state.mpPeersExpanded ? '▾' : '▸'}`,
    () => {
      ctx.state.mpPeersExpanded = !ctx.state.mpPeersExpanded
      ctx.render()
    },
    'mp-peers-toggle'
  )
  peersToggle.setAttribute('aria-expanded', ctx.state.mpPeersExpanded ? 'true' : 'false')
  peersBar.appendChild(peersToggle)

  if (ctx.state.mpPeersExpanded) {
    if (snap.peers.length === 0) {
      peersBar.appendChild(
        el(
          'div',
          'nw-hint',
          'No other pilots in this room yet. Use Copy Invite above to share the room link.'
        )
      )
    } else {
      const list = el('div', 'nw-mp-peer-list')
      for (const p of snap.peers) {
        const card = el('div', 'nw-mp-peer-card')
        card.dataset.peerId = p.peerId

        const main = el('div', 'nw-mp-peer-main')
        main.appendChild(el('span', 'nw-mp-peer-name', p.name))
        if (p.userId) {
          const verifiedBadge = el('span', 'nw-peer-verified', ' ✓')
          verifiedBadge.title = `Verified ECDSA P-256 ID: ${p.userId}`
          main.appendChild(verifiedBadge)
        }
        const voiceSpan = el('span', 'nw-peer-voice', formatPeerVoiceBadge(p.peerId, snap.voice))
        voiceSpan.dataset.voicePeer = p.peerId
        peerVoiceEls.set(p.peerId, voiceSpan)
        main.appendChild(voiceSpan)

        const roleEl = el('span', 'nw-mp-peer-role', formatPeerRoleLabel(p))
        main.appendChild(roleEl)
        card.appendChild(main)

        const meta = el('div', 'nw-mp-peer-meta')
        const clockEl = el('span', 'nw-badge nw-badge-warn nw-peer-clock-warn', '⚠ Clock')
        syncPeerClockBadge(clockEl, p.clockOffsetMs)
        meta.appendChild(clockEl)

        const netEl = el('span', 'nw-mp-peer-net', formatPeerNetLabel(p))
        meta.appendChild(netEl)

        const pingBtn = el('button', 'nw-btn nw-btn-sm nw-peer-ping-btn', 'Ping')
        pingBtn.type = 'button'
        pingBtn.dataset.menuUtility = 'true'
        pingBtn.dataset.testid = `mp-ping-${p.peerId}`
        pingBtn.addEventListener('click', () => {
          if (pingBtn.disabled) return
          pingBtn.disabled = true
          pingBtn.textContent = '...'
          void ctx.callbacks.onMpPingPeer(p.peerId).finally(() => {
            if (pingBtn.isConnected) {
              pingBtn.disabled = false
              pingBtn.textContent = 'Ping'
            }
          })
        })
        meta.appendChild(pingBtn)
        card.appendChild(meta)

        const audioControls = createPeerAudioControls({
          peerId: p.peerId,
          peerName: p.name,
          voice: snap.voice,
          containerClassName: 'nw-mp-peer-audio',
          testIdPrefix: 'mp',
          menuUtility: true,
          bindRangeDrag: (slider) => ctx.bindRangeDrag(slider),
          onSetPeerMuted: (id, muted) => ctx.callbacks.onMpSetPeerMuted(id, muted),
          onSetPeerVolume: (id, vol) => ctx.callbacks.onMpSetPeerVolume(id, vol)
        })
        card.appendChild(audioControls.container)

        peerCardEls.set(p.peerId, { roleEl, netEl, clockEl })
        peerAudioHandles.set(p.peerId, audioControls)
        list.appendChild(card)
      }
      peersBar.appendChild(list)
    }
  }
  footer.appendChild(peersBar)
  screen.appendChild(footer)
  ctx.root.appendChild(screen)

  const patchVoice = (curSnap: RoomUiSnapshot): void => {
    syncVoiceElements({
      snap: curSnap,
      micBtn,
      micUpper: false,
      unlockBtn,
      noticeEl,
      peerVoiceEls,
      peerAudioHandles,
      draggingRangeEl: ctx.getDraggingRangeEl()
    })
  }

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    showStars: false,
    handleMenuKey(code) {
      if (code === 'F1') {
        ctx.openModal('controls')
        return true
      }
      if (code === 'ArrowLeft' || code === 'KeyA') {
        setMpSlotSelection((ctx.state.mpSlotSelection + 3) % 4)
        return true
      }
      if (code === 'ArrowRight' || code === 'KeyD') {
        setMpSlotSelection((ctx.state.mpSlotSelection + 1) % 4)
        return true
      }
      return false
    },
    handleMenuConfirm() {
      const curSnap = ctx.getMpState()?.snapshot
      if (!curSnap) return false
      if (curSnap.selfRole === 'spectator') {
        ctx.callbacks.onMpEnterFlight()
        return true
      }
      if (curSnap.discoveryReady && curSnap.slots[ctx.state.mpSlotSelection] === null) {
        ctx.callbacks.onMpClaimSlot(ctx.state.mpSlotSelection)
        return true
      }
      return false
    },
    syncMultiplayer(kind, nextMp) {
      const curSnap = nextMp.snapshot
      if (!curSnap) return false
      if (kind === 'voice') {
        patchVoice(curSnap)
        return true
      }
      if (ctx.isEditingOverlayInput()) return true
      if (computeMpLobbyStructureKey(nextMp, curSnap, ctx.state.mpPeersExpanded) !== structureKey) {
        return false
      }
      const badge = formatSignalingBadge(curSnap.signalingState, curSnap.signalingTransports)
      signalBadge.className = `nw-badge ${curSnap.signalingState === 'online' ? 'nw-badge-ok' : 'nw-badge-warn'}`
      signalBadge.textContent = badge.text
      signalBadge.title = badge.title
      for (const p of curSnap.peers) {
        const card = peerCardEls.get(p.peerId)
        if (!card) continue
        card.roleEl.textContent = formatPeerRoleLabel(p)
        card.netEl.textContent = formatPeerNetLabel(p)
        syncPeerClockBadge(card.clockEl, p.clockOffsetMs)
      }
      patchVoice(curSnap)
      return true
    }
  }
}

/** Step 3: Authentic Multiplayer Name & Live Score Screen (name_entry_screen, src/namentry.c). */
export function mountMultiplayerNameEntryView(
  ctx: UiViewContext,
  mp: MultiplayerUiState
): MountedView {
  const snap = mp.snapshot
  if (!snap || snap.selfRole !== 'player' || snap.selfSlot < 0) {
    return mountMultiplayerLobbyView(ctx, mp)
  }

  const slotElements: HTMLElement[] = []
  const scoreNameEls: HTMLElement[] = []
  const scoreValEls: HTMLElement[] = []
  const mountedSlot = snap.selfSlot
  const s = ctx.getSettings()

  const screen = el('div', 'nw-retro-screen nw-retro-mp-name')

  screen.appendChild(
    createModelSlot(
      slotElements,
      SHIP_MODELS[mountedSlot] ?? 'player_ship_0',
      'tumble',
      'nw-model-slot nw-level-bg-slot',
      1.25
    )
  )

  const topbar = el('div', 'nw-topbar')
  const left = el('div', 'nw-topbar-left')
  left.appendChild(
    makeUtilityButton(
      '← Change Ship (ESC)',
      () => ctx.callbacks.onMpReleaseToLobby(),
      `mp-release-${mountedSlot}`
    )
  )
  const right = el('div', 'nw-topbar-right')
  const micBtn = makeUtilityButton(
    formatMicLabel(snap.voice.micStatus),
    () => ctx.callbacks.onMpToggleMic(),
    'mp-mic-btn'
  )
  micBtn.classList.add('nw-mic-toggle-btn')
  if (snap.voice.micStatus === 'live') micBtn.classList.add('active')
  micBtn.disabled = snap.voice.micStatus === 'requesting'
  right.appendChild(micBtn)
  right.appendChild(makeCopyInviteButton(mp.inviteUrl))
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

  const form = el('form', 'nw-mp-name-form')
  form.appendChild(el('h2', 'nw-retro-heading', 'Type your name'))

  const nameInput = document.createElement('input')
  nameInput.type = 'text'
  nameInput.maxLength = 16
  nameInput.setAttribute('autocomplete', 'nickname')
  nameInput.value = s.playerName || 'Pilot'
  nameInput.placeholder = 'Pilot'
  nameInput.setAttribute('aria-label', 'Pilot name')
  nameInput.className = 'nw-retro-underline-input'
  nameInput.dataset.testid = 'mp-name-entry-input'

  nameInput.addEventListener('input', () => {
    const clean = nameInput.value.trim().slice(0, 16)
    const selfNameEl = scoreNameEls[mountedSlot]
    if (selfNameEl) {
      selfNameEl.textContent = clean || `PLAYER ${mountedSlot + 1}`
    }
  })
  nameInput.addEventListener('change', () => {
    ctx.callbacks.onMpSetPlayerName(nameInput.value)
  })
  form.appendChild(nameInput)

  const scoreTable = el('div', 'nw-mp-score-table')
  for (let i = 0; i < 4; i++) {
    const holder = snap.slots[i]
    const row = el('div', `nw-mp-score-row${i === mountedSlot ? ' self' : ''}`)
    row.dataset.testid = `mp-score-row-${i}`
    const nameEl = el('span', 'nw-mp-score-name', holder?.name || `PLAYER ${i + 1}`)
    const valEl = el('span', 'nw-mp-score-val', String(snap.slotScores[i] ?? 0))
    row.appendChild(nameEl)
    row.appendChild(valEl)
    scoreNameEls.push(nameEl)
    scoreValEls.push(valEl)
    scoreTable.appendChild(row)
  }
  form.appendChild(scoreTable)

  const noticeMsg = formatRoomNotice(snap)
  const noticeEl = el('div', 'nw-notice', noticeMsg)
  noticeEl.dataset.testid = 'mp-name-notice'
  noticeEl.style.display = noticeMsg ? 'block' : 'none'
  form.appendChild(noticeEl)

  const unlockBtn = createVoiceUnlockButton(snap.voice.autoplayBlocked, () =>
    ctx.callbacks.onMpUnlockVoice()
  )
  form.appendChild(unlockBtn)

  const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start')
  startPrompt.type = 'submit'
  startPrompt.dataset.testid = 'mp-launch-btn'
  form.appendChild(startPrompt)

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    ctx.callbacks.onMpSetPlayerName(nameInput.value)
    ctx.callbacks.onMpEnterFlight()
  })

  screen.appendChild(form)
  ctx.root.appendChild(screen)

  const patchVoice = (curSnap: RoomUiSnapshot): void => {
    syncVoiceElements({
      snap: curSnap,
      micBtn,
      micUpper: false,
      unlockBtn,
      noticeEl,
      draggingRangeEl: ctx.getDraggingRangeEl()
    })
  }

  return {
    rootClassName: 'nw-overlay-root active nw-retro-root',
    slotElements,
    showStars: false,
    flushPendingInputs() {
      ctx.callbacks.onMpSetPlayerName(nameInput.value)
    },
    handleMenuKey(code) {
      if (code === 'F1') {
        ctx.openModal('controls')
        return true
      }
      return false
    },
    handleMenuConfirm() {
      ctx.callbacks.onMpSetPlayerName(nameInput.value)
      ctx.callbacks.onMpEnterFlight()
      return true
    },
    syncMultiplayer(kind, nextMp) {
      const curSnap = nextMp.snapshot
      if (!curSnap) return false
      if (kind === 'voice') {
        patchVoice(curSnap)
        return true
      }
      if (curSnap.selfRole !== 'player' || curSnap.selfSlot !== mountedSlot) {
        return false
      }
      for (let i = 0; i < 4; i++) {
        const holder = curSnap.slots[i]
        const nameEl = scoreNameEls[i]!
        const valEl = scoreValEls[i]!
        const liveInputName = i === mountedSlot ? nameInput.value.trim().slice(0, 16) : ''
        nameEl.textContent = liveInputName || holder?.name || `PLAYER ${i + 1}`
        valEl.textContent = String(curSnap.slotScores[i] ?? 0)
      }
      patchVoice(curSnap)
      return true
    }
  }
}

/** Step 4: Multiplayer In-Flight ESC Menu (simulation continues live underneath). */
export function mountMultiplayerFlightMenuView(
  ctx: UiViewContext,
  mp: MultiplayerUiState
): MountedView {
  let latestSnap: RoomUiSnapshot | null = mp.snapshot
  const structureKey = latestSnap ? computeMpFlightMenuStructureKey(latestSnap) : null
  const peerVoiceEls = new Map<string, HTMLElement>()
  const peerAudioHandles = new Map<string, PeerAudioControlsHandle>()

  let micBtnEl: HTMLButtonElement | null = null
  let releaseMicBtnEl: HTMLButtonElement | null = null
  let deviceRowEl: HTMLElement | null = null
  let micPicker: MicDeviceSelectHandle | null = null

  const syncFlightMicVisibility = (curSnap: RoomUiSnapshot | null, deviceCount: number): void => {
    const status = curSnap?.voice.micStatus ?? 'off'
    const micActive = status === 'live' || status === 'muted' || status === 'requesting'
    if (releaseMicBtnEl) {
      releaseMicBtnEl.style.display = micActive ? 'inline-block' : 'none'
    }
    if (deviceRowEl) {
      deviceRowEl.style.display = micActive || deviceCount >= 2 ? 'flex' : 'none'
    }
  }

  const card = el('div', 'nw-card nw-card-flight-menu')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-labelledby', 'nw-mp-flight-title')
  card.tabIndex = -1
  const flightTitle = el('h2', 'nw-heading', 'MULTIPLAYER MENU')
  flightTitle.id = 'nw-mp-flight-title'
  card.appendChild(flightTitle)
  card.appendChild(
    el('p', 'nw-subtitle', `ROOM: ${latestSnap?.roomName ?? ''} · LIVE SIMULATION CONTINUES`)
  )

  const noticeMsg = latestSnap ? formatRoomNotice(latestSnap) : ''
  const noticeEl = el('div', 'nw-notice', noticeMsg)
  noticeEl.style.display = noticeMsg ? 'block' : 'none'
  card.appendChild(noticeEl)

  const unlockBtn = createVoiceUnlockButton(Boolean(latestSnap?.voice.autoplayBlocked), () =>
    ctx.callbacks.onMpUnlockVoice()
  )
  card.appendChild(unlockBtn)

  const actions = el('div', 'nw-actions nw-mp-flight-actions')
  const resumeBtn = el('button', 'nw-btn nw-btn-hi nw-mp-flight-resume', 'RESUME FLIGHT')
  resumeBtn.type = 'button'
  resumeBtn.addEventListener('click', () => ctx.callbacks.onMpResumeFlight())
  actions.appendChild(resumeBtn)

  if (latestSnap) {
    const micRow = el('div', 'nw-mp-flight-mic-actions')
    const micBtn = el(
      'button',
      `nw-btn${latestSnap.voice.micStatus === 'live' ? ' nw-btn-hi active' : ''}`,
      formatMicLabel(latestSnap.voice.micStatus, true)
    )
    micBtn.type = 'button'
    micBtn.dataset.testid = 'mp-mic-btn'
    micBtn.disabled = latestSnap.voice.micStatus === 'requesting'
    micBtn.addEventListener('click', () => ctx.callbacks.onMpToggleMic())
    micBtnEl = micBtn
    micRow.appendChild(micBtn)

    const releaseBtn = el('button', 'nw-btn nw-btn-sm nw-mp-release-mic-btn', 'RELEASE MIC')
    releaseBtn.type = 'button'
    releaseBtn.dataset.testid = 'mp-release-mic-btn'
    releaseBtn.addEventListener('click', () => ctx.callbacks.onMpStopMic())
    releaseMicBtnEl = releaseBtn
    micRow.appendChild(releaseBtn)
    actions.appendChild(micRow)

    micPicker = createMicDeviceSelect({
      testId: 'mp-flight-mic-device',
      devices: ctx.getAudioInputDevices(),
      getSelectedId: () => ctx.getSettings().voiceDeviceId,
      onChange: (deviceId) => ctx.callbacks.onMpSwitchMicDevice(deviceId)
    })
    const deviceRow = labeledField('Microphone', micPicker.select, undefined, 'nw-mp-flight-mic')
    deviceRow.classList.add('nw-mp-flight-mic-row')
    deviceRowEl = deviceRow
    actions.appendChild(deviceRow)
    syncFlightMicVisibility(latestSnap, ctx.getAudioInputDevices().length)
  }

  const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
  settingsBtn.type = 'button'
  settingsBtn.addEventListener('click', () => ctx.openModal('settings'))
  actions.appendChild(settingsBtn)

  const lobbyBtn = el('button', 'nw-btn', 'RETURN TO LOBBY')
  lobbyBtn.type = 'button'
  lobbyBtn.addEventListener('click', () => ctx.callbacks.onMpReturnToLobby())
  actions.appendChild(lobbyBtn)

  const leaveBtn = el('button', 'nw-btn nw-btn-primary', 'LEAVE ROOM')
  leaveBtn.type = 'button'
  const disarmLeave = bindTwoStepConfirm(leaveBtn, 'LEAVE ROOM', 'CONFIRM LEAVE?', () =>
    ctx.callbacks.onMpLeaveRoom()
  )
  actions.appendChild(leaveBtn)

  card.appendChild(actions)

  if (latestSnap && latestSnap.peers.length > 0) {
    const pilotsSection = el('div', 'nw-mp-flight-pilots-wrap')
    pilotsSection.appendChild(
      el('div', 'nw-section-label', `Room Pilots (${latestSnap.peers.length})`)
    )
    const pilotsList = el('div', 'nw-mp-flight-pilots')
    for (const p of latestSnap.peers) {
      const row = el('div', 'nw-mp-flight-pilot-row')
      const info = el('div', 'nw-mp-flight-pilot-info')
      info.appendChild(el('span', 'nw-mp-peer-name', p.name))
      const voiceSpan = el(
        'span',
        'nw-peer-voice',
        formatPeerVoiceBadge(p.peerId, latestSnap.voice)
      )
      voiceSpan.dataset.voicePeer = p.peerId
      peerVoiceEls.set(p.peerId, voiceSpan)
      info.appendChild(voiceSpan)
      row.appendChild(info)

      const audioControls = createPeerAudioControls({
        peerId: p.peerId,
        peerName: p.name,
        voice: latestSnap.voice,
        containerClassName: 'nw-mp-flight-pilot-controls',
        testIdPrefix: 'mp-flight',
        menuUtility: false,
        bindRangeDrag: (slider) => ctx.bindRangeDrag(slider),
        onSetPeerMuted: (id, muted) => ctx.callbacks.onMpSetPeerMuted(id, muted),
        onSetPeerVolume: (id, vol) => ctx.callbacks.onMpSetPeerVolume(id, vol)
      })
      row.appendChild(audioControls.container)
      peerAudioHandles.set(p.peerId, audioControls)
      pilotsList.appendChild(row)
    }
    pilotsSection.appendChild(pilotsList)
    card.appendChild(pilotsSection)
  }

  ctx.root.appendChild(card)

  const patchVoice = (curSnap: RoomUiSnapshot): void => {
    latestSnap = curSnap
    syncVoiceElements({
      snap: curSnap,
      micBtn: micBtnEl,
      micUpper: true,
      toggleMicHighlightClass: true,
      unlockBtn,
      noticeEl,
      peerVoiceEls,
      peerAudioHandles,
      draggingRangeEl: ctx.getDraggingRangeEl()
    })
    syncFlightMicVisibility(curSnap, ctx.getAudioInputDevices().length)
  }

  return {
    rootClassName: 'nw-overlay-root active',
    beforeUnmount: disarmLeave,
    syncMultiplayer(kind, nextMp) {
      const curSnap = nextMp.snapshot
      if (!curSnap) return false
      if (kind === 'voice') {
        patchVoice(curSnap)
        return true
      }
      if (structureKey === null || computeMpFlightMenuStructureKey(curSnap) !== structureKey) {
        return false
      }
      patchVoice(curSnap)
      return true
    },
    syncMicDevices(devices, selectedId) {
      micPicker?.populate(devices, selectedId)
      syncFlightMicVisibility(latestSnap, devices.length)
    }
  }
}
