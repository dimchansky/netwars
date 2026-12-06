/**
 * Shared UI types, pure formatters, and deduplicated interactive DOM primitives
 * for NetWars mounted views (SP screens, MP screens, and Modals).
 */

import type { SinglePlayerCampaign } from '../app/campaign'
import type { UserSettings } from '../app/settings'
import type { ModelName } from '../assets/models'
import type { GyroPermissionState } from '../input/gyro'
import type { BindableAction } from '../input/keyboard'
import type { SignalingState } from '@dimchansky/meshpost/signaling'
import type { AudioInputDevice, MicStatus } from '@dimchansky/meshpost/voice'
import type { PeerInfo, RoomUiSnapshot } from '../net/room'
import type { VoiceView } from '../net/room-voice'
import type { SignalingTransportStatus } from '../net/signaling'

export type ModalView = 'none' | 'settings' | 'high_scores' | 'controls'
export type SettingsTab = 'general' | 'controls' | 'mobile' | 'network'

export const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'controls', label: 'Controls' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'network', label: 'Network' }
]

export const ACTION_LABELS: Record<BindableAction, string> = {
  up: 'Pitch Up',
  down: 'Pitch Down',
  left: 'Yaw Left',
  right: 'Yaw Right',
  shift: 'Accelerate',
  ctrl: 'Decelerate',
  fire: 'Fire Laser',
  missile: 'Launch Missile / Cloak',
  zoom_in: 'Radar Zoom In',
  zoom_out: 'Radar Zoom Out',
  voice: 'Toggle Microphone'
}

export const BINDABLE_ACTIONS = Object.keys(ACTION_LABELS) as BindableAction[]

export interface MultiplayerDraftPatch {
  draftRoom?: string
  draftPassword?: string
  draftPrivateTopic?: boolean
}

export interface MultiplayerUiState {
  readonly view: 'lobby' | 'name_entry' | 'flight' | 'flight_menu'
  readonly snapshot: RoomUiSnapshot | null
  readonly connecting: boolean
  readonly error: string | null
  readonly inviteUrl: string
  readonly draftRoom: string
  readonly draftPassword: string
  readonly draftPrivateTopic: boolean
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
  onMpDraftChange(patch: MultiplayerDraftPatch): void
  onMpRandomizeDraft(): { draftRoom: string; draftPassword: string; draftPrivateTopic: boolean }
  onMpJoinRoom(room: string, password: string, privateTopic: boolean): void
  onMpLeaveRoom(): void
  onMpSetPlayerName(name: string): void
  onMpClaimSlot(slot: number): void
  onMpReleaseToLobby(): void
  onMpStartSpectating(): void
  onMpEnterFlight(): void
  onMpResumeFlight(): void
  onMpReturnToLobby(): void
  onMpToggleMic(): void
  onMpStopMic(): void
  onMpUnlockVoice(): void
  onMpSetPeerMuted(peerId: string, muted: boolean): void
  onMpSetPeerVolume(peerId: string, volume: number): void
  onMpSwitchMicDevice(deviceId: string): void
  onMpPingPeer(peerId: string): Promise<number | null>
  onRegeneratePilotIdentity(): Promise<void>
  // Mobile / Gyroscope callbacks
  onRequestGyroPermission(): void
  getGyroPermissionState(): GyroPermissionState
}

export interface AudioInputDeviceEntry {
  deviceId: string
  label: string
}

export interface SettingsModalState {
  tab: SettingsTab
  scrollTop: number
  listeningKey: BindableAction | null
  remapNotice: string | null
  regeneratingPilotId: boolean
}

export interface UiPersistentState {
  titleSelection: 0 | 1
  startLevel: number
  mpSlotSelection: number
  mpPeersExpanded: boolean
  readonly settings: SettingsModalState
}

export interface MountedView {
  readonly rootClassName: string
  readonly slotElements?: readonly HTMLElement[]
  readonly showStars?: boolean
  beforeUnmount?(): void
  flushPendingInputs?(): void
  handleMenuKey?(code: string): boolean
  handleMenuConfirm?(): boolean
  handleMenuEscape?(): boolean
  /**
   * Attempt an in-place live update on room/voice events.
   * Returns `true` if patched in-place (or intentionally skipped while editing),
   * or `false` if a full re-render is required.
   */
  syncMultiplayer?(kind: 'room' | 'voice', mp: MultiplayerUiState): boolean
  /** Sync microphone dropdown options / selected value and visibility on device changes. */
  syncMicDevices?(devices: readonly AudioInputDeviceEntry[], selectedId: string): void
}

export interface UiViewContext {
  readonly root: HTMLElement
  readonly campaign: SinglePlayerCampaign
  readonly callbacks: UiCallbacks
  readonly state: UiPersistentState
  getSettings(): UserSettings
  getMpState(): MultiplayerUiState | null
  getModal(): ModalView
  openModal(modal: ModalView): void
  closeModal(opts?: { restoreFocus?: boolean }): void
  render(): void
  bindRangeDrag(slider: HTMLInputElement): void
  getDraggingRangeEl(): HTMLInputElement | null
  getAudioInputDevices(): readonly AudioInputDeviceEntry[]
  isEditingOverlayInput(): boolean
}

/** Format KeyboardEvent.code strings into concise retro key labels (side-aware for Shift/Ctrl). */
export function formatKeyCodes(codes: readonly string[]): string {
  if (codes.length === 0) return 'UNBOUND'
  const hasBothShift = codes.includes('ShiftLeft') && codes.includes('ShiftRight')
  const hasBothCtrl = codes.includes('ControlLeft') && codes.includes('ControlRight')
  const labels: string[] = []
  for (const code of codes) {
    let label: string
    if (code === 'ArrowUp') label = 'UP'
    else if (code === 'ArrowDown') label = 'DOWN'
    else if (code === 'ArrowLeft') label = 'LEFT'
    else if (code === 'ArrowRight') label = 'RIGHT'
    else if (code === 'ShiftLeft') label = hasBothShift ? 'SHIFT' : 'L-SHIFT'
    else if (code === 'ShiftRight') label = hasBothShift ? 'SHIFT' : 'R-SHIFT'
    else if (code === 'ControlLeft') label = hasBothCtrl ? 'CTRL' : 'L-CTRL'
    else if (code === 'ControlRight') label = hasBothCtrl ? 'CTRL' : 'R-CTRL'
    else if (code === 'Space') label = 'SPACE'
    else if (code === 'Enter') label = 'ENTER'
    else if (code === 'NumpadAdd') label = 'NUM +'
    else if (code === 'NumpadSubtract') label = 'NUM -'
    else if (code === 'Equal') label = '='
    else if (code === 'Minus') label = '-'
    else if (code.startsWith('Key')) label = code.slice(3)
    else if (code.startsWith('Digit')) label = code.slice(5)
    else if (code.startsWith('Numpad')) label = `NUM ${code.slice(6)}`
    else label = code.toUpperCase()
    if (!labels.includes(label)) labels.push(label)
  }
  return labels.join(' / ')
}

export function formatMicLabel(status: MicStatus, upper = false): string {
  const prefix = upper ? 'MIC' : 'Mic'
  if (status === 'live') return `${prefix}: LIVE`
  if (status === 'muted') return `${prefix}: MUTED`
  if (status === 'requesting') return `${prefix}: ...`
  return `${prefix}: OFF`
}

/** Format the highest-priority room/voice notice (distinguishing unexpected mic disconnect from manual stop). */
export function formatRoomNotice(snap: Pick<RoomUiSnapshot, 'notice' | 'voice'>): string {
  if (snap.notice) return snap.notice
  if (snap.voice.micError?.message) return snap.voice.micError.message
  if (snap.voice.micStatus === 'off' && snap.voice.micStopReason === 'ended') {
    return 'Microphone disconnected — click Mic to reconnect.'
  }
  return ''
}

/** Format a peer's inline voice badge using the authoritative VoiceView projection. */
export function formatPeerVoiceBadge(peerId: string, voice: VoiceView): string {
  if (voice.mutedPeerSet.has(peerId)) return ' 🔇 MUTED'
  if (voice.audibleSpeakingSet.has(peerId)) return ' ● SPEAKING'
  if (voice.remotePeerSet.has(peerId)) return ' 🎤'
  return ''
}

export function formatPeerRoleLabel(p: PeerInfo): string {
  if (p.role === 'player' && p.slot >= 0) {
    return p.away ? `Ship ${p.slot + 1} (Away)` : `Ship ${p.slot + 1}`
  }
  if (p.role === 'spectator') {
    return p.away ? 'Spectator (Away)' : 'Spectator'
  }
  return 'Lobby'
}

export function formatPeerNetLabel(p: PeerInfo): string {
  const route = p.route === 'relay' ? 'Relay' : p.route === 'direct' ? 'Direct' : '…'
  const rtt = p.rttMs !== null ? `${p.rttMs} ms` : '—'
  return `${route} · ${rtt}`
}

export function syncPeerClockBadge(clockEl: HTMLElement, clockOffsetMs: number | null): void {
  const skew = clockOffsetMs !== null && Math.abs(clockOffsetMs) > 30_000
  clockEl.style.display = skew ? 'inline-block' : 'none'
  if (skew && clockOffsetMs !== null) {
    const secs = Math.round(Math.abs(clockOffsetMs) / 1000)
    clockEl.title = `Peer clock offset is ~${secs}s relative to yours; encrypted signaling anti-replay window is ±60s.`
  } else {
    clockEl.title = ''
  }
}

/**
 * Filter OS pseudo-aliases (`'default'`, `'communications'`) and blank deviceIds from
 * `@dimchansky/meshpost/voice`'s `listAudioInputs()` / `onAudioInputsChange()` so the UI's
 * own explicit "System Default" `<option value="">` never duplicates OS aliases.
 */
export function filterAudioInputDevices(
  devices: readonly AudioInputDevice[]
): AudioInputDeviceEntry[] {
  const result: AudioInputDeviceEntry[] = []
  for (const d of devices) {
    if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue
    result.push({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${result.length + 1}`
    })
  }
  return result
}

const NETWORK_TRANSPORT_ORDER = ['ws', 'mqtt', 'nostr'] as const

/** Format the Lobby signaling badge text and hover tooltip from Meshpost's transport diagnostics. */
export function formatSignalingBadge(
  state: SignalingState,
  transports: readonly SignalingTransportStatus[]
): { text: string; title: string } {
  const networkTransports = transports.filter((t) => t.transport !== 'tabs')
  let text = `SIGNAL: ${state.toUpperCase()}`
  if (state === 'online') {
    if (networkTransports.length > 0) {
      const onlineKinds = NETWORK_TRANSPORT_ORDER.filter((kind) =>
        networkTransports.some((t) => t.transport === kind && t.state === 'online')
      )
      if (onlineKinds.length > 0) {
        text = `SIGNAL: ONLINE (${onlineKinds.map((k) => k.toUpperCase()).join('·')})`
      }
    } else if (transports.some((t) => t.transport === 'tabs' && t.state === 'online')) {
      text = 'SIGNAL: ONLINE (TABS)'
    }
  }
  const title = transports
    .map((t) => {
      const label = t.host ? `${t.transport.toUpperCase()} (${t.host})` : t.transport.toUpperCase()
      return t.reason ? `${label}: ${t.state} — ${t.reason}` : `${label}: ${t.state}`
    })
    .join('\n')
  return { text, title }
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export function makeUtilityButton(
  label: string,
  onClick: () => void,
  testId?: string,
  title?: string
): HTMLButtonElement {
  const btn = el('button', 'nw-topbar-btn', label)
  btn.type = 'button'
  btn.dataset.menuUtility = 'true'
  if (testId) btn.dataset.testid = testId
  if (title) btn.title = title
  btn.addEventListener('click', onClick)
  return btn
}

export function bindTwoStepConfirm(
  btn: HTMLButtonElement,
  idleLabel: string,
  confirmLabel: string,
  onConfirm: () => void,
  timeoutMs = 4000
): () => void {
  let armed = false
  let timer: number | null = null

  const disarm = (): void => {
    armed = false
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
    if (btn.isConnected) {
      btn.textContent = idleLabel
      btn.classList.remove('nw-btn-confirming')
      btn.removeAttribute('data-confirming')
    }
  }

  btn.addEventListener('click', () => {
    if (!armed) {
      armed = true
      btn.textContent = confirmLabel
      btn.classList.add('nw-btn-confirming')
      btn.dataset.confirming = 'true'
      timer = window.setTimeout(disarm, timeoutMs)
      return
    }
    disarm()
    onConfirm()
  })

  return disarm
}

export function makeCopyInviteButton(inviteUrl: string): HTMLButtonElement {
  const btn = makeUtilityButton('Copy Invite', () => {
    const showFeedback = (label: string, hint?: string): void => {
      if (!btn.isConnected) return
      btn.textContent = label
      if (hint) btn.title = hint
      window.setTimeout(() => {
        if (btn.isConnected) {
          btn.textContent = 'Copy Invite'
          btn.title = ''
        }
      }, 1500)
    }
    const clipboard = navigator.clipboard
    if (!clipboard?.writeText) {
      showFeedback('Copy Failed', 'Clipboard unavailable — copy the URL from your address bar')
      return
    }
    void clipboard.writeText(inviteUrl).then(
      () => showFeedback('Copied!'),
      () =>
        showFeedback(
          'Copy Failed',
          'Clipboard permission denied — copy the URL from your address bar'
        )
    )
  })
  btn.classList.add('nw-copy-invite-btn')
  return btn
}

export function createModelSlot(
  slotList: HTMLElement[],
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
  slotList.push(slot)
  return slot
}

export function createVoiceUnlockButton(
  autoplayBlocked: boolean,
  onUnlock: () => void
): HTMLButtonElement {
  const unlockBtn = el('button', 'nw-btn nw-btn-hi', 'Click to enable incoming voice audio')
  unlockBtn.type = 'button'
  unlockBtn.dataset.menuUtility = 'true'
  unlockBtn.dataset.testid = 'mp-voice-unlock-btn'
  unlockBtn.style.display = autoplayBlocked ? 'inline-block' : 'none'
  unlockBtn.addEventListener('click', onUnlock)
  return unlockBtn
}

export interface PeerAudioControlsHandle {
  readonly container: HTMLDivElement
  sync(voice: VoiceView, draggingRangeEl: HTMLInputElement | null): void
}

export function createPeerAudioControls(opts: {
  peerId: string
  peerName: string
  voice: VoiceView
  containerClassName: string
  testIdPrefix: 'mp' | 'mp-flight'
  menuUtility: boolean
  bindRangeDrag: (slider: HTMLInputElement) => void
  onSetPeerMuted: (peerId: string, muted: boolean) => void
  onSetPeerVolume: (peerId: string, volume: number) => void
}): PeerAudioControlsHandle {
  const isMuted = opts.voice.mutedPeerSet.has(opts.peerId)
  const container = el('div', opts.containerClassName)

  const muteBtn = el(
    'button',
    `nw-btn nw-btn-sm nw-peer-mute-btn${isMuted ? ' nw-btn-hi' : ''}`,
    isMuted ? 'Unmute' : 'Mute'
  )
  muteBtn.type = 'button'
  if (opts.menuUtility) muteBtn.dataset.menuUtility = 'true'
  muteBtn.dataset.testid = `${opts.testIdPrefix}-mute-${opts.peerId}`
  muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false')
  muteBtn.addEventListener('click', () => {
    const curMuted = muteBtn.getAttribute('aria-pressed') === 'true'
    opts.onSetPeerMuted(opts.peerId, !curMuted)
  })

  const volInput = document.createElement('input')
  volInput.type = 'range'
  volInput.min = '0'
  volInput.max = '1'
  volInput.step = '0.05'
  volInput.value = String(opts.voice.peerVolumes[opts.peerId] ?? 1)
  volInput.setAttribute('aria-label', `Volume for ${opts.peerName}`)
  volInput.dataset.testid = `${opts.testIdPrefix}-vol-${opts.peerId}`
  opts.bindRangeDrag(volInput)
  volInput.addEventListener('input', () => {
    opts.onSetPeerVolume(opts.peerId, Number(volInput.value))
  })

  container.appendChild(muteBtn)
  container.appendChild(volInput)

  return {
    container,
    sync(voice, draggingRangeEl) {
      const nextMuted = voice.mutedPeerSet.has(opts.peerId)
      muteBtn.textContent = nextMuted ? 'Unmute' : 'Mute'
      muteBtn.classList.toggle('nw-btn-hi', nextMuted)
      muteBtn.setAttribute('aria-pressed', nextMuted ? 'true' : 'false')
      if (volInput !== draggingRangeEl) {
        volInput.value = String(voice.peerVolumes[opts.peerId] ?? 1)
      }
    }
  }
}

export interface MicDeviceSelectHandle {
  readonly select: HTMLSelectElement
  populate(devices: readonly AudioInputDeviceEntry[], selectedId: string, force?: boolean): void
}

export function createMicDeviceSelect(opts: {
  testId: string
  devices: readonly AudioInputDeviceEntry[]
  getSelectedId: () => string
  onChange: (deviceId: string) => void
}): MicDeviceSelectHandle {
  const select = document.createElement('select')
  select.className = 'nw-mic-select'
  select.dataset.testid = opts.testId

  let latestDevices = opts.devices
  let deferred = false

  const populate = (
    nextDevices: readonly AudioInputDeviceEntry[],
    selectedId: string,
    force = false
  ): void => {
    latestDevices = nextDevices
    if (!force && typeof document !== 'undefined' && document.activeElement === select) {
      deferred = true
      if (Array.from(select.options).some((opt) => opt.value === selectedId)) {
        select.value = selectedId
      }
      return
    }
    deferred = false
    const options: HTMLOptionElement[] = []
    const defOpt = document.createElement('option')
    defOpt.value = ''
    defOpt.textContent = 'System Default'
    options.push(defOpt)

    let hasSelected = selectedId === ''
    for (const d of nextDevices) {
      const opt = document.createElement('option')
      opt.value = d.deviceId
      opt.textContent = d.label
      if (d.deviceId === selectedId) hasSelected = true
      options.push(opt)
    }
    if (!hasSelected && selectedId) {
      const savedOpt = document.createElement('option')
      savedOpt.value = selectedId
      savedOpt.textContent = 'Saved Microphone'
      options.push(savedOpt)
    }
    select.replaceChildren(...options)
    select.value = selectedId
  }

  populate(opts.devices, opts.getSelectedId(), true)

  select.addEventListener('change', () => {
    opts.onChange(select.value)
  })
  select.addEventListener('blur', () => {
    if (deferred) {
      populate(latestDevices, opts.getSelectedId(), true)
    }
  })

  return { select, populate }
}

let fieldIdCounter = 0

export function nextFieldId(prefix = 'nw-field'): string {
  fieldIdCounter += 1
  return `${prefix}-${fieldIdCounter}`
}

export function labeledField(
  label: string,
  control: HTMLInputElement | HTMLSelectElement,
  controlWrapper?: HTMLElement,
  prefix = 'nw-field'
): HTMLDivElement {
  const row = el('div', 'nw-field')
  const id = control.id || nextFieldId(prefix)
  control.id = id
  const lbl = el('label', '', label)
  lbl.htmlFor = id
  row.appendChild(lbl)
  row.appendChild(controlWrapper ?? control)
  return row
}

export function selectField(
  label: string,
  value: string,
  options: [string, string][],
  onChange: (v: string) => void
): HTMLElement {
  const sel = document.createElement('select')
  for (const [val, text] of options) {
    const opt = document.createElement('option')
    opt.value = val
    opt.textContent = text
    opt.selected = val === value
    sel.appendChild(opt)
  }
  sel.addEventListener('change', () => onChange(sel.value))
  return labeledField(label, sel, undefined, 'nw-select')
}

export function rangeField(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  onChange: (v: number) => void
): HTMLElement {
  const inp = document.createElement('input')
  inp.type = 'range'
  inp.min = String(min)
  inp.max = String(max)
  inp.step = String(step)
  inp.value = String(value)
  inp.addEventListener('change', () => onChange(Number(inp.value)))
  return labeledField(`${label} (${Math.round(value * 100)}%)`, inp, undefined, 'nw-range')
}

export function textField(
  label: string,
  value: string,
  placeholder: string,
  onChange: (v: string) => void,
  type: 'text' | 'password' = 'text'
): HTMLElement {
  const inp = document.createElement('input')
  inp.type = type
  inp.value = value
  inp.placeholder = placeholder
  inp.addEventListener('input', () => onChange(inp.value))
  inp.addEventListener('change', () => onChange(inp.value))
  return labeledField(label, inp, undefined, 'nw-text')
}
