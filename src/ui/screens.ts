/**
 * Modern HTML/CSS UI overlays for NetWars (Single-Player + P2P Multiplayer).
 * Screens: Title, Settings, High Scores, Controls Help, Level Intro,
 * Pause, Level Complete, High Score Initials Entry, Multiplayer Lobby,
 * and Multiplayer In-Flight Menu.
 */

import {
  getHighScoreRank,
  getLevelIntroRows,
  MAX_START_LEVEL,
  MIN_START_LEVEL,
  type CampaignPhase,
  type SinglePlayerCampaign
} from '../app/campaign'
import type { MenuRenderState } from '../app/loop'
import {
  isFullscreen,
  isFullscreenSupported,
  isStandalonePwa,
  isTouchDeviceDefault,
  toggleFullscreen
} from '../app/mobile'
import { defaultSettings, type UserSettings } from '../app/settings'
import type { ModelName } from '../assets/models'
import type { GyroPermissionState } from '../input/gyro'
import {
  PAUSE_CODES,
  remapAllBindings,
  type BindableAction
} from '../input/keyboard'
import {
  formatShortUserId,
  pilotIdentityStore
} from '../net/identity'
import {
  canUseWebCrypto,
  generateRoomName,
  generateRoomPassword
} from '../net/invite'
import type { SignalingState } from '@dimchansky/meshpost/signaling'
import {
  listAudioInputs,
  onAudioInputsChange,
  type AudioInputDevice,
  type MicStatus
} from '@dimchansky/meshpost/voice'
import type { PeerInfo, RoomUiSnapshot } from '../net/room'
import type { VoiceView } from '../net/room-voice'
import type { SignalingTransportStatus } from '../net/signaling'
import type { MenuModelSlot } from '../render/renderer'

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

export type ModalView = 'none' | 'settings' | 'high_scores' | 'controls'
type SettingsTab = 'general' | 'controls' | 'mobile' | 'network'

const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'controls', label: 'Controls' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'network', label: 'Network' }
]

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

const ACTION_LABELS: Record<BindableAction, string> = {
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

const BINDABLE_ACTIONS = Object.keys(ACTION_LABELS) as BindableAction[]

function formatMicLabel(status: MicStatus, upper = false): string {
  const prefix = upper ? 'MIC' : 'Mic'
  if (status === 'live') return `${prefix}: LIVE`
  if (status === 'muted') return `${prefix}: MUTED`
  if (status === 'requesting') return `${prefix}: ...`
  return `${prefix}: OFF`
}

/** Format a peer's inline voice badge using the authoritative VoiceView projection. */
export function formatPeerVoiceBadge(peerId: string, voice: VoiceView): string {
  if (voice.mutedPeerSet.has(peerId)) return ' 🔇 MUTED'
  if (voice.audibleSpeakingSet.has(peerId)) return ' ● SPEAKING'
  if (voice.remotePeerSet.has(peerId)) return ' 🎤'
  return ''
}

function formatPeerRoleLabel(p: PeerInfo): string {
  return !p.compatible
    ? `Incompatible (${p.incompatibleReason ?? 'mismatch'})`
    : p.role === 'player'
      ? `Ship ${p.slot + 1}${p.away ? ' (Away)' : ''}`
      : p.role === 'spectator'
        ? 'Spectator'
        : 'Lobby'
}

function formatPeerNetLabel(p: PeerInfo): string {
  const rttLabel = p.rttMs !== null ? `${p.rttMs} ms` : '…'
  const routeLabel = p.route === 'relay' ? 'Relay' : p.route === 'direct' ? 'Direct' : '—'
  return `${routeLabel} · ${rttLabel}`
}

function syncPeerClockBadge(clockEl: HTMLElement, clockOffsetMs: number | null): void {
  const skewed = clockOffsetMs !== null && Math.abs(clockOffsetMs) > 45_000
  clockEl.style.display = skewed ? 'inline-block' : 'none'
  if (skewed && clockOffsetMs !== null) {
    const secs = Math.round(Math.abs(clockOffsetMs) / 1000)
    clockEl.title = `Peer clock differs by ~${secs}s (may prevent encrypted room decryption)`
  } else {
    clockEl.title = ''
  }
}

/** Filter synthetic browser default aliases so our dedicated System Default option is never duplicated. */
export function filterAudioInputDevices(
  devices: readonly AudioInputDevice[]
): { deviceId: string; label: string }[] {
  const inputs: { deviceId: string; label: string }[] = []
  let idx = 0
  for (const d of devices) {
    if (d.deviceId === 'default' || d.deviceId === 'communications') continue
    idx += 1
    inputs.push({
      deviceId: d.deviceId,
      label: d.label || `Microphone ${idx}`
    })
  }
  return inputs
}

const NETWORK_TRANSPORT_ORDER = ['ws', 'mqtt', 'nostr'] as const

/** Format Lobby SIGNAL badge text and multi-line transport diagnostics tooltip (host-only, no query secrets). */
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

export class GameUi {
  private readonly root: HTMLDivElement
  private readonly banner: HTMLDivElement
  private titleSelection: 0 | 1 = 0
  private startLevel = 1
  private mpSlotSelection = 0
  private mpPeersExpanded = false
  private lastRenderedPhase: CampaignPhase | null = null
  private slotElements: HTMLElement[] = []
  private titleOptionBtns: HTMLButtonElement[] = []
  private levelOptionBtns: HTMLButtonElement[] = []
  private mpSlotCells: HTMLElement[] = []
  private mpScoreNameEls: HTMLElement[] = []
  private mpScoreValEls: HTMLElement[] = []
  private mpNameInputEl: HTMLInputElement | null = null
  private mpNameNoticeEl: HTMLDivElement | null = null
  private mpSignalBadgeEl: HTMLSpanElement | null = null
  private mpNoticeEl: HTMLDivElement | null = null
  private mpMicBtnEl: HTMLButtonElement | null = null
  private mpMicBtnUpper = false
  private mpReleaseMicBtnEl: HTMLButtonElement | null = null
  private mpFlightMicRowEl: HTMLElement | null = null
  private mpFlightMicSelectEl: HTMLSelectElement | null = null
  private mpSettingsMicSelectEl: HTMLSelectElement | null = null
  private mpVoiceUnlockBtnEl: HTMLButtonElement | null = null
  private mpPeerVoiceEls = new Map<string, HTMLElement>()
  private mpPeerAudioEls = new Map<
    string,
    {
      muteBtn: HTMLButtonElement
      volInput: HTMLInputElement
    }
  >()
  private mpLobbyStructureKey: string | null = null
  private mpFlightMenuStructureKey: string | null = null
  private mpPeerCardEls = new Map<
    string,
    {
      roleEl: HTMLElement
      netEl: HTMLElement
      clockEl: HTMLElement
    }
  >()
  private mpClaimPromptBtn: HTMLButtonElement | null = null
  private draggingRangeEl: HTMLInputElement | null = null
  private pendingRenderAfterDrag = false
  private audioInputDevices: { deviceId: string; label: string }[] = []
  private readonly deferredSelectRefresh = new Set<HTMLSelectElement>()
  private modal: ModalView = 'none'
  private settingsTab: SettingsTab = 'general'
  private settingsScrollTop = 0
  private flushPendingInputs: (() => void) | null = null
  private regeneratingPilotId = false
  private listeningKey: BindableAction | null = null
  private remapNotice: string | null = null
  private pointerLockBanner = false
  private contextLostBanner = false
  private readonly uiAbort = new AbortController()
  private audioDeviceEpoch = 0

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

    const { signal } = this.uiAbort
    const handleRemapKey = (e: KeyboardEvent) => {
      if (!this.listeningKey) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat || !e.code || e.code === 'Unidentified') return
      if (e.code === 'Escape') {
        this.listeningKey = null
        this.render()
        return
      }
      if (PAUSE_CODES.has(e.code) || e.code === 'F1') {
        this.remapNotice = `${formatKeyCodes([e.code])} is reserved`
        this.render()
        return
      }
      const settings = structuredClone(this.getSettings())
      const { keyBindings, voiceKeyCodes, clearedFrom } = remapAllBindings(
        settings.keyBindings,
        settings.voiceKeyCodes,
        this.listeningKey,
        e.code
      )
      settings.keyBindings = keyBindings
      settings.voiceKeyCodes = voiceKeyCodes
      if (clearedFrom.length > 0) {
        const keyLabel = formatKeyCodes([e.code])
        const parts = clearedFrom.map(
          (c) => `${ACTION_LABELS[c.action]}${c.becameUnbound ? ' (now Unbound)' : ''}`
        )
        this.remapNotice = `${keyLabel} moved from ${parts.join(', ')}`
      } else {
        this.remapNotice = null
      }
      this.listeningKey = null
      this.callbacks.onUpdateSettings(settings)
      this.render()
    }
    window.addEventListener('keydown', handleRemapKey, { capture: true, signal })

    const handleDragEnd = () => {
      if (this.draggingRangeEl === null) return
      this.draggingRangeEl = null
      if (this.pendingRenderAfterDrag) {
        this.pendingRenderAfterDrag = false
        this.render()
      }
    }
    window.addEventListener('pointerup', handleDragEnd, { signal })
    window.addEventListener('pointercancel', handleDragEnd, { signal })
    window.addEventListener('blur', handleDragEnd, { signal })

    onAudioInputsChange(
      (devices) => {
        if (signal.aborted) return
        this.audioDeviceEpoch += 1
        this.applyAudioInputDevices(devices)
      },
      { immediate: true, signal }
    )
  }

  get isDraggingRange(): boolean {
    return this.draggingRangeEl !== null
  }

  requestRenderOrDefer(): void {
    if (this.draggingRangeEl !== null) {
      this.pendingRenderAfterDrag = true
      return
    }
    this.render()
  }

  private applyAudioInputDevices(devices: readonly AudioInputDevice[]): void {
    this.audioInputDevices = filterAudioInputDevices(devices)
    this.syncMicSelectValue(this.getSettings().voiceDeviceId)
    this.syncFlightMicVisibility(this.getMpState()?.snapshot ?? null)
  }

  syncMicSelectValue(deviceId: string): void {
    if (this.mpSettingsMicSelectEl?.isConnected) {
      this.populateMicSelect(this.mpSettingsMicSelectEl, deviceId)
    }
    if (this.mpFlightMicSelectEl?.isConnected) {
      this.populateMicSelect(this.mpFlightMicSelectEl, deviceId)
    }
  }

  async refreshAudioInputDevices(): Promise<void> {
    const myEpoch = ++this.audioDeviceEpoch
    const devices = await listAudioInputs()
    if (this.uiAbort.signal.aborted || myEpoch !== this.audioDeviceEpoch) return
    this.applyAudioInputDevices(devices)
  }

  private populateMicSelect(sel: HTMLSelectElement, selectedId: string): void {
    if (document.activeElement === sel) {
      this.deferredSelectRefresh.add(sel)
      if (Array.from(sel.options).some((opt) => opt.value === selectedId)) {
        sel.value = selectedId
      }
      return
    }
    this.deferredSelectRefresh.delete(sel)
    const opts: HTMLOptionElement[] = []
    const defOpt = document.createElement('option')
    defOpt.value = ''
    defOpt.textContent = 'System Default'
    opts.push(defOpt)

    let hasSelected = selectedId === ''
    for (const d of this.audioInputDevices) {
      const opt = document.createElement('option')
      opt.value = d.deviceId
      opt.textContent = d.label
      if (d.deviceId === selectedId) hasSelected = true
      opts.push(opt)
    }
    if (!hasSelected && selectedId) {
      const savedOpt = document.createElement('option')
      savedOpt.value = selectedId
      savedOpt.textContent = 'Saved Microphone'
      opts.push(savedOpt)
    }
    sel.replaceChildren(...opts)
    sel.value = selectedId
  }

  private syncFlightMicVisibility(snap: RoomUiSnapshot | null): void {
    const status = snap?.voice.micStatus ?? 'off'
    const micActive = status === 'live' || status === 'muted' || status === 'requesting'
    if (this.mpReleaseMicBtnEl) {
      this.mpReleaseMicBtnEl.style.display = micActive ? 'inline-block' : 'none'
    }
    if (this.mpFlightMicRowEl) {
      this.mpFlightMicRowEl.style.display =
        micActive || this.audioInputDevices.length >= 2 ? 'flex' : 'none'
    }
  }

  private bindRangeDrag(slider: HTMLInputElement): void {
    slider.addEventListener('pointerdown', () => {
      this.draggingRangeEl = slider
    })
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
    this.flushPendingInputs?.()
    this.flushPendingInputs = null
    this.modal = modal
    this.listeningKey = null
    this.remapNotice = null
    this.settingsScrollTop = 0
    this.render()
    if (modal === 'settings') {
      void this.refreshAudioInputDevices()
    }
  }

  closeModal(): void {
    this.flushPendingInputs?.()
    this.flushPendingInputs = null
    this.modal = 'none'
    this.listeningKey = null
    this.remapNotice = null
    this.settingsScrollTop = 0
    this.render()
  }

  get hasOpenModal(): boolean {
    return this.modal !== 'none'
  }

  /** Close retro Help or High Scores modals when Enter is pressed (src/screens.c L238). */
  closeRetroModalOnEnter(): boolean {
    if (this.modal === 'controls' || this.modal === 'high_scores') {
      this.closeModal()
      return true
    }
    return false
  }

  private readSlotRects(): MenuModelSlot[] {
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

  /** Return live 3D menu slots and starfield flag for GameLoop.renderMenuFrame(). */
  getMenuRenderState(): MenuRenderState {
    if (this.modal !== 'none') {
      return { slots: [], showStars: false }
    }
    const mp = this.getMpState()
    if (mp) {
      if (mp.view === 'lobby' && !mp.snapshot) {
        return { slots: this.readSlotRects(), showStars: true }
      }
      if ((mp.view === 'lobby' && mp.snapshot) || mp.view === 'name_entry') {
        return { slots: this.readSlotRects(), showStars: false }
      }
      return { slots: [], showStars: false }
    }
    return {
      slots: this.readSlotRects(),
      showStars: this.campaign.phase === 'title'
    }
  }

  /**
   * Update the 4-slot live score/name rows on MP Name Entry in-place so incoming
   * peer updates never rebuild DOM or disturb the focused name `<input>`.
   */
  updateMpNameEntryScores(snap: RoomUiSnapshot): boolean {
    if (
      snap.selfRole !== 'player' ||
      snap.selfSlot < 0 ||
      this.mpScoreNameEls.length !== 4 ||
      this.mpScoreValEls.length !== 4
    ) {
      return false
    }
    for (let i = 0; i < 4; i++) {
      const holder = snap.slots[i]
      const nameEl = this.mpScoreNameEls[i]!
      const valEl = this.mpScoreValEls[i]!
      const isSelf = snap.selfRole === 'player' && snap.selfSlot === i
      const liveInputName = isSelf && this.mpNameInputEl ? this.mpNameInputEl.value.trim() : ''
      nameEl.textContent = liveInputName || holder?.name || `PLAYER ${i + 1}`
      valEl.textContent = String(snap.slotScores[i] ?? 0)
    }
    if (this.mpNameNoticeEl) {
      const msg = snap.notice || snap.voice.micError?.message || ''
      this.mpNameNoticeEl.textContent = msg
      this.mpNameNoticeEl.style.display = msg ? 'block' : 'none'
    }
    this.updateMpVoiceUi(snap)
    return true
  }

  private computeMpLobbyStructureKey(mp: MultiplayerUiState, snap: RoomUiSnapshot): string {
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
      this.mpPeersExpanded ? '1' : '0',
      peersKey
    ].join('\x1f')
  }

  /**
   * Patch Lobby signal badge, peer metrics (role, route/RTT, clock-skew badge), and voice UI
   * in-place when structural Lobby state has not changed, preventing 1 Hz DOM churn and preserving
   * active interactions such as clicking a peer's Ping button.
   */
  updateMpPeersUi(snap: RoomUiSnapshot): boolean {
    const mp = this.getMpState()
    if (!mp || mp.view !== 'lobby' || this.modal !== 'none' || this.mpLobbyStructureKey === null) {
      return false
    }
    if (this.computeMpLobbyStructureKey(mp, snap) !== this.mpLobbyStructureKey) {
      return false
    }
    if (this.mpSignalBadgeEl) {
      const badge = formatSignalingBadge(snap.signalingState, snap.signalingTransports)
      this.mpSignalBadgeEl.className = `nw-badge ${snap.signalingState === 'online' ? 'nw-badge-ok' : 'nw-badge-warn'}`
      this.mpSignalBadgeEl.textContent = badge.text
      this.mpSignalBadgeEl.title = badge.title
    }
    for (const p of snap.peers) {
      const card = this.mpPeerCardEls.get(p.peerId)
      if (!card) continue
      card.roleEl.textContent = formatPeerRoleLabel(p)
      card.netEl.textContent = formatPeerNetLabel(p)
      syncPeerClockBadge(card.clockEl, p.clockOffsetMs)
    }
    this.updateMpVoiceUi(snap)
    return true
  }

  private computeMpFlightMenuStructureKey(snap: RoomUiSnapshot): string {
    const peersKey = snap.peers.map((p) => `${p.peerId}:${p.name}`).join('|')
    return `${snap.roomName}\x1f${peersKey}`
  }

  /**
   * Patch Multiplayer Flight Menu pilot badges, mute buttons, volume sliders, and mic controls
   * in-place without clobbering active range drags or open microphone dropdowns.
   */
  updateMpFlightMenuUi(snap: RoomUiSnapshot): boolean {
    const mp = this.getMpState()
    if (
      !mp ||
      mp.view !== 'flight_menu' ||
      this.modal !== 'none' ||
      this.mpFlightMenuStructureKey === null
    ) {
      return false
    }
    if (this.computeMpFlightMenuStructureKey(snap) !== this.mpFlightMenuStructureKey) {
      return false
    }
    this.updateMpVoiceUi(snap)
    return true
  }

  /**
   * Patch multiplayer voice controls, notices, and peer speaking badges in-place across
   * Lobby, Name Entry, and Flight Menu so 180 ms speaking updates never rebuild DOM nodes.
   */
  updateMpVoiceUi(snap: RoomUiSnapshot): void {
    const v = snap.voice
    if (this.mpMicBtnEl) {
      this.mpMicBtnEl.textContent = formatMicLabel(v.micStatus, this.mpMicBtnUpper)
      this.mpMicBtnEl.classList.toggle('active', v.micStatus === 'live')
      this.mpMicBtnEl.classList.toggle('nw-btn-hi', this.mpMicBtnUpper && v.micStatus === 'live')
      this.mpMicBtnEl.disabled = v.micStatus === 'requesting'
    }
    this.syncFlightMicVisibility(snap)
    if (this.mpVoiceUnlockBtnEl) {
      this.mpVoiceUnlockBtnEl.style.display = v.autoplayBlocked ? 'inline-block' : 'none'
    }
    const noticeMsg = snap.notice || v.micError?.message || ''
    if (this.mpNoticeEl) {
      this.mpNoticeEl.textContent = noticeMsg
      this.mpNoticeEl.style.display = noticeMsg ? 'block' : 'none'
    }
    if (this.mpNameNoticeEl) {
      this.mpNameNoticeEl.textContent = noticeMsg
      this.mpNameNoticeEl.style.display = noticeMsg ? 'block' : 'none'
    }
    if (this.mpPeerVoiceEls.size > 0) {
      for (const [peerId, badge] of this.mpPeerVoiceEls.entries()) {
        badge.textContent = formatPeerVoiceBadge(peerId, v)
      }
    }
    if (this.mpPeerAudioEls.size > 0) {
      for (const [peerId, controls] of this.mpPeerAudioEls.entries()) {
        const isMuted = v.mutedPeerSet.has(peerId)
        controls.muteBtn.textContent = isMuted ? 'Unmute' : 'Mute'
        controls.muteBtn.classList.toggle('nw-btn-hi', isMuted)
        controls.muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false')
        if (controls.volInput !== this.draggingRangeEl) {
          const vol = v.peerVolumes[peerId] ?? 1
          controls.volInput.value = String(vol)
        }
      }
    }
  }

  /** Handle keyboard navigation keys on authentic retro menus (SP & MP). */
  handleMenuKey(code: string): boolean {
    if (this.modal !== 'none') return false
    const mp = this.getMpState()

    if (mp) {
      if (code === 'F1' && (mp.view === 'lobby' || mp.view === 'name_entry')) {
        this.openModal('controls')
        return true
      }
      if (mp.view === 'lobby' && mp.snapshot) {
        if (code === 'ArrowLeft' || code === 'KeyA') {
          this.setMpSlotSelection((this.mpSlotSelection + 3) % 4)
          return true
        }
        if (code === 'ArrowRight' || code === 'KeyD') {
          this.setMpSlotSelection((this.mpSlotSelection + 1) % 4)
          return true
        }
      }
      return false
    }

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
    if (this.modal !== 'none') return false
    const active = document.activeElement
    if (active instanceof HTMLElement && active.dataset.menuUtility === 'true') {
      return false
    }

    const mp = this.getMpState()
    if (mp) {
      if (mp.view === 'lobby' && mp.snapshot) {
        if (mp.snapshot.selfRole === 'spectator') {
          this.callbacks.onMpEnterFlight()
          return true
        }
        if (mp.snapshot.discoveryReady && mp.snapshot.slots[this.mpSlotSelection] === null) {
          this.callbacks.onMpClaimSlot(this.mpSlotSelection)
          return true
        }
        return false
      }
      if (mp.view === 'name_entry') {
        if (this.mpNameInputEl) {
          this.callbacks.onMpSetPlayerName(this.mpNameInputEl.value)
        }
        this.callbacks.onMpEnterFlight()
        return true
      }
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

  private setMpSlotSelection(next: number): void {
    const clamped = ((next % 4) + 4) % 4
    if (this.mpSlotSelection === clamped) return
    this.mpSlotSelection = clamped
    for (let i = 0; i < this.mpSlotCells.length; i++) {
      const cell = this.mpSlotCells[i]!
      const selected = i === clamped
      cell.classList.toggle('selected', selected)
      cell.setAttribute('aria-current', selected ? 'true' : 'false')
    }
    const snap = this.getMpState()?.snapshot
    if (this.mpClaimPromptBtn && snap) {
      this.mpClaimPromptBtn.disabled = !snap.discoveryReady || snap.slots[clamped] !== null
    }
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
    this.mpSlotCells = []
    this.mpScoreNameEls = []
    this.mpScoreValEls = []
    this.mpNameInputEl = null
    this.mpNameNoticeEl = null
    this.mpSignalBadgeEl = null
    this.mpNoticeEl = null
    this.mpMicBtnEl = null
    this.mpMicBtnUpper = false
    this.mpReleaseMicBtnEl = null
    this.mpFlightMicRowEl = null
    this.mpFlightMicSelectEl = null
    this.mpSettingsMicSelectEl = null
    this.mpVoiceUnlockBtnEl = null
    this.mpPeerVoiceEls.clear()
    this.mpPeerAudioEls.clear()
    this.mpLobbyStructureKey = null
    this.mpFlightMenuStructureKey = null
    this.mpPeerCardEls.clear()
    this.mpClaimPromptBtn = null
    this.draggingRangeEl = null
    this.pendingRenderAfterDrag = false
    this.deferredSelectRefresh.clear()

    if (this.modal === 'settings') {
      this.root.className = 'nw-overlay-root active'
      this.renderSettings()
      return
    }
    if (this.modal === 'high_scores') {
      this.root.className = 'nw-overlay-root active nw-retro-root'
      this.renderHighScores()
      return
    }
    if (this.modal === 'controls') {
      this.root.className = 'nw-overlay-root active nw-retro-root'
      this.renderControls()
      return
    }

    const mp = this.getMpState()
    if (mp) {
      if (mp.view === 'flight') {
        this.root.className = 'nw-overlay-root'
        return
      }
      if (mp.view === 'lobby') {
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderMultiplayerLobby(mp)
      } else if (mp.view === 'name_entry') {
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderMultiplayerNameEntry(mp)
      } else {
        this.root.className = 'nw-overlay-root active'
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
        this.root.className = 'nw-overlay-root active nw-retro-root'
        this.renderHighScoreEntry()
        break
    }
  }

  dispose(): void {
    this.uiAbort.abort()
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
    right.appendChild(this.makeUtilityButton('Press F1 for help', () => this.openModal('controls')))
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

  private makeCopyInviteButton(inviteUrl: string): HTMLButtonElement {
    const btn = this.makeUtilityButton('Copy Invite', () => {
      void navigator.clipboard?.writeText(inviteUrl).catch(() => undefined)
      btn.textContent = 'Copied!'
      window.setTimeout(() => {
        if (btn.isConnected) btn.textContent = 'Copy Invite'
      }, 1500)
    })
    return btn
  }

  private renderMultiplayerLobby(mp: MultiplayerUiState): void {
    const s = this.getSettings()
    const snap = mp.snapshot

    // Step 1: Compact Retro Room Connect (skipped automatically on #c=... / #room=... links)
    if (!snap) {
      const screen = el('div', 'nw-retro-screen nw-retro-mp-connect')

      const topbar = el('div', 'nw-topbar')
      const left = el('div', 'nw-topbar-left')
      left.appendChild(
        this.makeUtilityButton('← Back (ESC)', () => this.callbacks.onMpLeaveRoom(), 'mp-leave-btn')
      )
      const right = el('div', 'nw-topbar-right')
      right.appendChild(this.makeUtilityButton('Settings', () => this.openModal('settings')))
      right.appendChild(
        this.makeUtilityButton('Press F1 for help', () => this.openModal('controls'))
      )
      topbar.appendChild(left)
      topbar.appendChild(right)
      screen.appendChild(topbar)

      screen.appendChild(el('h2', 'nw-retro-heading', 'MULTIPLAYER LOBBY'))
      screen.appendChild(
        this.registerSlot('player_ship_0', 'title', 'nw-model-slot nw-mp-connect-slot', 1.1)
      )

      const form = el('form', 'nw-mp-connect-form')
      if (mp.error) {
        form.appendChild(el('div', 'nw-notice', mp.error))
      }

      let nameVal = s.playerName || 'Pilot'
      let turnUrlVal = s.turnBrokerUrl
      let turnKeyVal = s.turnAccessKey

      const persistConnectSettings = (): void => {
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
      }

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
      form.appendChild(nameRow)

      let draftRoomVal = mp.draftRoom
      let draftPasswordVal = mp.draftPassword
      let draftPrivateTopicVal = mp.draftPrivateTopic

      const roomRow = el('div', 'nw-field')
      roomRow.appendChild(el('span', '', 'Room Name'))
      const roomInput = document.createElement('input')
      roomInput.type = 'text'
      roomInput.maxLength = 64
      roomInput.value = draftRoomVal
      roomInput.dataset.testid = 'mp-room-input'
      roomInput.addEventListener('input', () => {
        draftRoomVal = roomInput.value
        this.callbacks.onMpDraftChange({ draftRoom: draftRoomVal })
      })
      roomRow.appendChild(roomInput)
      form.appendChild(roomRow)

      const passRow = el('div', 'nw-field')
      passRow.appendChild(el('span', '', 'Room Password'))
      const passWrap = el('div', 'nw-input-with-btn')
      const passInput = document.createElement('input')
      passInput.type = 'password'
      passInput.autocomplete = 'off'
      passInput.maxLength = 64
      passInput.placeholder = 'Empty = unencrypted'
      passInput.value = draftPasswordVal
      passInput.dataset.testid = 'mp-password-input'
      passInput.addEventListener('input', () => {
        draftPasswordVal = passInput.value
        this.callbacks.onMpDraftChange({ draftPassword: draftPasswordVal })
      })
      const togglePassBtn = el('button', 'nw-btn nw-btn-sm nw-pass-toggle', 'Show') as HTMLButtonElement
      togglePassBtn.type = 'button'
      togglePassBtn.dataset.menuUtility = 'true'
      togglePassBtn.dataset.testid = 'mp-password-toggle'
      togglePassBtn.setAttribute('aria-pressed', 'false')
      togglePassBtn.addEventListener('click', () => {
        const revealed = passInput.type === 'password'
        passInput.type = revealed ? 'text' : 'password'
        togglePassBtn.textContent = revealed ? 'Hide' : 'Show'
        togglePassBtn.setAttribute('aria-pressed', revealed ? 'true' : 'false')
      })
      passWrap.appendChild(passInput)
      passWrap.appendChild(togglePassBtn)
      passRow.appendChild(passWrap)
      form.appendChild(passRow)

      const privateRow = el('div', 'nw-field')
      privateRow.appendChild(el('span', '', 'Private Topic'))
      const privateBtn = el(
        'button',
        'nw-btn nw-btn-sm nw-private-topic-btn',
        'Off — Standard'
      ) as HTMLButtonElement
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
        syncPrivateTopicBtn()
      })
      privateBtn.addEventListener('click', () => {
        if (privateBtn.disabled) return
        draftPrivateTopicVal = !draftPrivateTopicVal
        this.callbacks.onMpDraftChange({ draftPrivateTopic: draftPrivateTopicVal })
        syncPrivateTopicBtn()
      })
      privateRow.appendChild(privateBtn)
      form.appendChild(privateRow)

      const turnRow = el('div', 'nw-field')
      turnRow.appendChild(el('span', '', 'TURN Broker URL'))
      const turnInput = document.createElement('input')
      turnInput.type = 'url'
      turnInput.placeholder = 'https://turn.example.workers.dev'
      turnInput.value = turnUrlVal
      turnInput.dataset.testid = 'mp-turn-url-input'
      turnInput.addEventListener('input', () => {
        turnUrlVal = turnInput.value
      })
      turnInput.addEventListener('change', () => persistConnectSettings())
      turnRow.appendChild(turnInput)
      form.appendChild(turnRow)

      const turnKeyRow = el('div', 'nw-field')
      turnKeyRow.appendChild(el('span', '', 'TURN API Key'))
      const turnKeyInput = document.createElement('input')
      turnKeyInput.type = 'password'
      turnKeyInput.placeholder = 'Bearer API key (optional)'
      turnKeyInput.value = turnKeyVal
      turnKeyInput.dataset.testid = 'mp-turn-key-input'
      turnKeyInput.addEventListener('input', () => {
        turnKeyVal = turnKeyInput.value
      })
      turnKeyInput.addEventListener('change', () => persistConnectSettings())
      turnKeyRow.appendChild(turnKeyInput)
      form.appendChild(turnKeyRow)

      this.flushPendingInputs = () => persistConnectSettings()

      const connectActions = el('div', 'nw-mp-connect-actions')
      const joinBtn = el(
        'button',
        'nw-btn nw-btn-hi',
        mp.connecting ? 'CONNECTING...' : 'JOIN ROOM'
      ) as HTMLButtonElement
      joinBtn.type = 'submit'
      joinBtn.disabled = mp.connecting
      joinBtn.dataset.testid = 'mp-join-btn'
      connectActions.appendChild(joinBtn)

      const randomBtn = el('button', 'nw-btn', 'NEW RANDOM ROOM') as HTMLButtonElement
      randomBtn.type = 'button'
      randomBtn.disabled = mp.connecting
      randomBtn.dataset.menuUtility = 'true'
      randomBtn.dataset.testid = 'mp-random-room-btn'
      randomBtn.addEventListener('click', () => {
        const nextRoom = generateRoomName()
        const nextPass = canUseWebCrypto() ? generateRoomPassword() : ''
        draftRoomVal = nextRoom
        draftPasswordVal = nextPass
        draftPrivateTopicVal = false
        this.callbacks.onMpDraftChange({
          draftRoom: nextRoom,
          draftPassword: nextPass,
          draftPrivateTopic: false
        })
        roomInput.value = nextRoom
        passInput.value = nextPass
        syncPrivateTopicBtn()
        const cur = this.getSettings()
        this.callbacks.onUpdateSettings({
          ...cur,
          lastRoomName: nextRoom,
          lastRoomPassword: nextPass,
          lastPrivateTopic: false
        })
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
        this.callbacks.onMpJoinRoom(draftRoomVal.trim(), cleanPass, effectivePrivateTopic)
      })

      screen.appendChild(form)
      screen.appendChild(el('div', 'nw-topbar-right'))
      this.root.appendChild(screen)
      return
    }

    // Step 2: Authentic 3D Multiplayer Lobby (lobby_select_slot, src/players.c L249-373)
    this.mpLobbyStructureKey = this.computeMpLobbyStructureKey(mp, snap)
    const screen = el('div', 'nw-retro-screen nw-retro-mp-lobby')

    const menubar = el('div', 'nw-retro-menubar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(
      this.makeUtilityButton('← Leave', () => this.callbacks.onMpLeaveRoom(), 'mp-leave-btn')
    )
    left.appendChild(this.makeCopyInviteButton(mp.inviteUrl))
    const specBtn = this.makeUtilityButton(
      snap.selfRole === 'spectator' ? 'Spectating ✓' : 'Spectate',
      () => this.callbacks.onMpStartSpectating(),
      'mp-spectate-btn'
    )
    if (snap.selfRole === 'spectator') specBtn.classList.add('active')
    left.appendChild(specBtn)
    const micBtn = this.makeUtilityButton(
      formatMicLabel(snap.voice.micStatus),
      () => this.callbacks.onMpToggleMic(),
      'mp-mic-btn'
    )
    if (snap.voice.micStatus === 'live') micBtn.classList.add('active')
    micBtn.disabled = snap.voice.micStatus === 'requesting'
    this.mpMicBtnEl = micBtn
    this.mpMicBtnUpper = false
    left.appendChild(micBtn)
    left.appendChild(this.makeUtilityButton('Settings', () => this.openModal('settings')))

    const right = el('div', 'nw-topbar-right')
    right.appendChild(
      this.makeUtilityButton('Press F1 for help', () => this.openModal('controls'))
    )
    menubar.appendChild(left)
    menubar.appendChild(right)
    screen.appendChild(menubar)

    // Compact room header + status badges
    const statusWrap = el('div', 'nw-mp-status-wrap')
    statusWrap.appendChild(el('h2', 'nw-retro-heading nw-mp-lobby-heading', 'MULTIPLAYER LOBBY'))
    const badges = el('div', 'nw-badges nw-badges-center')
    badges.appendChild(el('span', 'nw-badge', `ROOM: ${snap.roomName}`))
    const signalInfo = formatSignalingBadge(snap.signalingState, snap.signalingTransports)
    const signalBadge = el(
      'span',
      `nw-badge ${snap.signalingState === 'online' ? 'nw-badge-ok' : 'nw-badge-warn'}`,
      signalInfo.text
    )
    signalBadge.dataset.testid = 'mp-signal-badge'
    signalBadge.title = signalInfo.title
    this.mpSignalBadgeEl = signalBadge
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
    if (mp.error) statusWrap.appendChild(el('div', 'nw-notice', mp.error))
    const noticeMsg = snap.notice || snap.voice.micError?.message || ''
    const noticeEl = el('div', 'nw-notice', noticeMsg)
    noticeEl.style.display = noticeMsg ? 'block' : 'none'
    this.mpNoticeEl = noticeEl
    statusWrap.appendChild(noticeEl)

    const unlockBtn = el(
      'button',
      'nw-btn nw-btn-hi',
      'Click to enable incoming voice audio'
    ) as HTMLButtonElement
    unlockBtn.type = 'button'
    unlockBtn.dataset.testid = 'mp-voice-unlock-btn'
    unlockBtn.style.display = snap.voice.autoplayBlocked ? 'inline-block' : 'none'
    unlockBtn.addEventListener('click', () => this.callbacks.onMpUnlockVoice())
    this.mpVoiceUnlockBtnEl = unlockBtn
    statusWrap.appendChild(unlockBtn)
    screen.appendChild(statusWrap)

    // 4 Live Spinning 3D Ships (PLAYER 1..4)
    const shipGrid = el('div', 'nw-mp-ship-grid')
    const shipModels: readonly ModelName[] = [
      'player_ship_0',
      'player_ship_1',
      'player_ship_2',
      'player_ship_3'
    ]
    for (let slot = 0; slot < 4; slot++) {
      const holder = snap.slots[slot]
      const selected = this.mpSlotSelection === slot
      const cell = el('div', `nw-mp-ship-cell${selected ? ' selected' : ''}`)
      cell.dataset.testid = `mp-slot-${slot}`
      cell.setAttribute('aria-current', selected ? 'true' : 'false')
      cell.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') this.setMpSlotSelection(slot)
      })

      const title = el('div', 'nw-mp-player-label', `PLAYER ${slot + 1}`)
      cell.appendChild(title)

      const frame = el('div', 'nw-mp-ship-frame')
      frame.appendChild(
        this.registerSlot(shipModels[slot]!, 'tumble', 'nw-model-slot nw-mp-ship-slot', 1.1)
      )
      frame.addEventListener('click', () => {
        this.setMpSlotSelection(slot)
        if (snap.discoveryReady && holder === null) {
          this.callbacks.onMpClaimSlot(slot)
        }
      })
      cell.appendChild(frame)

      const claimBtn = el(
        'button',
        `nw-mp-slot-btn${holder ? ' occupied' : ''}`,
        !snap.discoveryReady
          ? 'Discovering...'
          : holder
            ? `${holder.name} (OCCUPIED)`
            : 'Free'
      ) as HTMLButtonElement
      claimBtn.type = 'button'
      claimBtn.disabled = !snap.discoveryReady || holder !== null
      claimBtn.dataset.testid = `mp-claim-${slot}`
      claimBtn.addEventListener('focus', () => this.setMpSlotSelection(slot))
      claimBtn.addEventListener('click', () => {
        this.setMpSlotSelection(slot)
        this.callbacks.onMpClaimSlot(slot)
      })
      cell.appendChild(claimBtn)

      this.mpSlotCells.push(cell)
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
      ) as HTMLButtonElement
      launchSpecBtn.type = 'button'
      launchSpecBtn.dataset.testid = 'mp-launch-btn'
      launchSpecBtn.addEventListener('click', () => this.callbacks.onMpEnterFlight())
      footer.appendChild(launchSpecBtn)
    } else {
      const claimPrompt = el(
        'button',
        'nw-retro-prompt',
        'Press ENTER to select ship'
      ) as HTMLButtonElement
      claimPrompt.type = 'button'
      claimPrompt.disabled = !snap.discoveryReady || snap.slots[this.mpSlotSelection] !== null
      claimPrompt.addEventListener('click', () => {
        if (snap.discoveryReady && snap.slots[this.mpSlotSelection] === null) {
          this.callbacks.onMpClaimSlot(this.mpSlotSelection)
        }
      })
      this.mpClaimPromptBtn = claimPrompt
      footer.appendChild(claimPrompt)
    }

    const peersBar = el('div', 'nw-mp-peers-bar')
    const peersToggle = this.makeUtilityButton(
      `Connected Peers (${snap.peers.length} / 31) ${this.mpPeersExpanded ? '▾' : '▸'}`,
      () => {
        this.mpPeersExpanded = !this.mpPeersExpanded
        this.render()
      },
      'mp-peers-toggle'
    )
    peersBar.appendChild(peersToggle)

    if (this.mpPeersExpanded) {
      if (snap.peers.length === 0) {
        peersBar.appendChild(
          el('div', 'nw-hint', 'No other pilots in this room yet. Share the invite link!')
        )
      } else {
        const list = el('div', 'nw-mp-peer-list')
        for (const p of snap.peers) {
          const card = el('div', 'nw-mp-peer-card')
          card.dataset.peerId = p.peerId

          const main = el('div', 'nw-mp-peer-main')
          const nameSpan = el('span', 'nw-mp-peer-name', p.name)
          main.appendChild(nameSpan)
          if (p.userId) {
            const verifiedBadge = el('span', 'nw-peer-verified', ' ✓')
            verifiedBadge.title = `Verified ECDSA P-256 ID: ${p.userId}`
            main.appendChild(verifiedBadge)
          }
          const voiceSpan = el('span', 'nw-peer-voice', formatPeerVoiceBadge(p.peerId, snap.voice))
          voiceSpan.dataset.voicePeer = p.peerId
          this.mpPeerVoiceEls.set(p.peerId, voiceSpan)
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

          const pingBtn = el('button', 'nw-btn nw-btn-sm nw-peer-ping-btn', 'Ping') as HTMLButtonElement
          pingBtn.type = 'button'
          pingBtn.dataset.menuUtility = 'true'
          pingBtn.dataset.testid = `mp-ping-${p.peerId}`
          pingBtn.addEventListener('click', () => {
            if (pingBtn.disabled) return
            pingBtn.disabled = true
            pingBtn.textContent = '...'
            void this.callbacks.onMpPingPeer(p.peerId).finally(() => {
              if (pingBtn.isConnected) {
                pingBtn.disabled = false
                pingBtn.textContent = 'Ping'
              }
            })
          })
          meta.appendChild(pingBtn)
          card.appendChild(meta)

          const isMuted = snap.voice.mutedPeerSet.has(p.peerId)
          const audioRow = el('div', 'nw-mp-peer-audio')
          const muteBtn = el(
            'button',
            `nw-btn nw-btn-sm nw-peer-mute-btn${isMuted ? ' nw-btn-hi' : ''}`,
            isMuted ? 'Unmute' : 'Mute'
          ) as HTMLButtonElement
          muteBtn.type = 'button'
          muteBtn.dataset.menuUtility = 'true'
          muteBtn.dataset.testid = `mp-mute-${p.peerId}`
          muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false')
          muteBtn.addEventListener('click', () => {
            const curMuted = muteBtn.getAttribute('aria-pressed') === 'true'
            this.callbacks.onMpSetPeerMuted(p.peerId, !curMuted)
          })

          const volInput = document.createElement('input')
          volInput.type = 'range'
          volInput.min = '0'
          volInput.max = '1'
          volInput.step = '0.05'
          volInput.value = String(snap.voice.peerVolumes[p.peerId] ?? 1)
          volInput.setAttribute('aria-label', `Volume for ${p.name}`)
          volInput.dataset.testid = `mp-vol-${p.peerId}`
          this.bindRangeDrag(volInput)
          volInput.addEventListener('input', () => {
            this.callbacks.onMpSetPeerVolume(p.peerId, Number(volInput.value))
          })

          audioRow.appendChild(muteBtn)
          audioRow.appendChild(volInput)
          card.appendChild(audioRow)

          this.mpPeerCardEls.set(p.peerId, { roleEl, netEl, clockEl })
          this.mpPeerAudioEls.set(p.peerId, { muteBtn, volInput })
          list.appendChild(card)
        }
        peersBar.appendChild(list)
      }
    }
    footer.appendChild(peersBar)
    screen.appendChild(footer)

    this.root.appendChild(screen)
  }

  /** Step 3: Authentic Multiplayer Name & Live Score Screen (name_entry_screen, src/namentry.c). */
  private renderMultiplayerNameEntry(mp: MultiplayerUiState): void {
    const snap = mp.snapshot
    if (!snap || snap.selfRole !== 'player' || snap.selfSlot < 0) {
      this.renderMultiplayerLobby(mp)
      return
    }
    const s = this.getSettings()
    const shipModels: readonly ModelName[] = [
      'player_ship_0',
      'player_ship_1',
      'player_ship_2',
      'player_ship_3'
    ]

    const screen = el('div', 'nw-retro-screen nw-retro-mp-name')

    // Large spinning 3D model of the claimed ship centered behind the score table
    screen.appendChild(
      this.registerSlot(
        shipModels[snap.selfSlot] ?? 'player_ship_0',
        'tumble',
        'nw-model-slot nw-level-bg-slot',
        1.25
      )
    )

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(
      this.makeUtilityButton(
        '← Change Ship (ESC)',
        () => this.callbacks.onMpReleaseToLobby(),
        `mp-release-${snap.selfSlot}`
      )
    )
    const right = el('div', 'nw-topbar-right')
    const micBtn = this.makeUtilityButton(
      formatMicLabel(snap.voice.micStatus),
      () => this.callbacks.onMpToggleMic(),
      'mp-mic-btn'
    )
    if (snap.voice.micStatus === 'live') micBtn.classList.add('active')
    micBtn.disabled = snap.voice.micStatus === 'requesting'
    this.mpMicBtnEl = micBtn
    this.mpMicBtnUpper = false
    right.appendChild(micBtn)
    right.appendChild(this.makeCopyInviteButton(mp.inviteUrl))
    right.appendChild(this.makeUtilityButton('Settings', () => this.openModal('settings')))
    right.appendChild(
      this.makeUtilityButton('Press F1 for help', () => this.openModal('controls'))
    )
    topbar.appendChild(left)
    topbar.appendChild(right)
    screen.appendChild(topbar)

    const form = el('form', 'nw-mp-name-form')
    form.appendChild(el('h2', 'nw-retro-heading', 'Type your name'))

    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.maxLength = 16
    nameInput.value = s.playerName || 'Pilot'
    nameInput.placeholder = 'Pilot'
    nameInput.className = 'nw-retro-underline-input'
    nameInput.dataset.testid = 'mp-name-entry-input'
    this.mpNameInputEl = nameInput

    nameInput.addEventListener('input', () => {
      const clean = nameInput.value.trim().slice(0, 16)
      const selfNameEl = this.mpScoreNameEls[snap.selfSlot]
      if (selfNameEl) {
        selfNameEl.textContent = clean || `PLAYER ${snap.selfSlot + 1}`
      }
    })
    nameInput.addEventListener('change', () => {
      this.callbacks.onMpSetPlayerName(nameInput.value)
    })
    this.flushPendingInputs = () => {
      this.callbacks.onMpSetPlayerName(nameInput.value)
    }
    form.appendChild(nameInput)

    // 4-slot live score table (PLAYER 1..4 / pilot names + scores)
    const scoreTable = el('div', 'nw-mp-score-table')
    for (let i = 0; i < 4; i++) {
      const holder = snap.slots[i]
      const row = el('div', `nw-mp-score-row${i === snap.selfSlot ? ' self' : ''}`)
      row.dataset.testid = `mp-score-row-${i}`
      const nameEl = el('span', 'nw-mp-score-name', holder?.name || `PLAYER ${i + 1}`)
      const valEl = el('span', 'nw-mp-score-val', String(snap.slotScores[i] ?? 0))
      row.appendChild(nameEl)
      row.appendChild(valEl)
      this.mpScoreNameEls.push(nameEl)
      this.mpScoreValEls.push(valEl)
      scoreTable.appendChild(row)
    }
    form.appendChild(scoreTable)

    const noticeMsg = snap.notice || snap.voice.micError?.message || ''
    const noticeEl = el('div', 'nw-notice', noticeMsg)
    noticeEl.dataset.testid = 'mp-name-notice'
    noticeEl.style.display = noticeMsg ? 'block' : 'none'
    this.mpNameNoticeEl = noticeEl
    form.appendChild(noticeEl)

    const unlockBtn = el(
      'button',
      'nw-btn nw-btn-hi',
      'Click to enable incoming voice audio'
    ) as HTMLButtonElement
    unlockBtn.type = 'button'
    unlockBtn.dataset.testid = 'mp-voice-unlock-btn'
    unlockBtn.style.display = snap.voice.autoplayBlocked ? 'inline-block' : 'none'
    unlockBtn.addEventListener('click', () => this.callbacks.onMpUnlockVoice())
    this.mpVoiceUnlockBtnEl = unlockBtn
    form.appendChild(unlockBtn)

    const startPrompt = el('button', 'nw-retro-prompt', 'Press ENTER to start') as HTMLButtonElement
    startPrompt.type = 'submit'
    startPrompt.dataset.testid = 'mp-launch-btn'
    form.appendChild(startPrompt)

    form.addEventListener('submit', (e) => {
      e.preventDefault()
      this.callbacks.onMpSetPlayerName(nameInput.value)
      this.callbacks.onMpEnterFlight()
    })

    screen.appendChild(form)
    this.root.appendChild(screen)
  }

  private renderMultiplayerFlightMenu(mp: MultiplayerUiState): void {
    const snap = mp.snapshot
    const s = this.getSettings()
    if (snap) {
      this.mpFlightMenuStructureKey = this.computeMpFlightMenuStructureKey(snap)
    }
    const card = el('div', 'nw-card nw-card-flight-menu')
    card.appendChild(el('h2', 'nw-heading', 'MULTIPLAYER MENU'))
    card.appendChild(
      el(
        'p',
        'nw-subtitle',
        `ROOM: ${snap?.roomName ?? ''} · LIVE SIMULATION CONTINUES`
      )
    )

    const noticeMsg = snap ? snap.notice || snap.voice.micError?.message || '' : ''
    const noticeEl = el('div', 'nw-notice', noticeMsg)
    noticeEl.style.display = noticeMsg ? 'block' : 'none'
    this.mpNoticeEl = noticeEl
    card.appendChild(noticeEl)

    const unlockBtn = el(
      'button',
      'nw-btn nw-btn-hi',
      'Click to enable incoming voice audio'
    ) as HTMLButtonElement
    unlockBtn.type = 'button'
    unlockBtn.dataset.testid = 'mp-voice-unlock-btn'
    unlockBtn.style.display = snap?.voice.autoplayBlocked ? 'inline-block' : 'none'
    unlockBtn.addEventListener('click', () => this.callbacks.onMpUnlockVoice())
    this.mpVoiceUnlockBtnEl = unlockBtn
    card.appendChild(unlockBtn)

    const actions = el('div', 'nw-actions nw-mp-flight-actions')
    const resumeBtn = el('button', 'nw-btn nw-btn-hi nw-mp-flight-resume', 'RESUME FLIGHT')
    resumeBtn.type = 'button'
    resumeBtn.addEventListener('click', () => this.callbacks.onMpResumeFlight())
    actions.appendChild(resumeBtn)

    if (snap) {
      const micRow = el('div', 'nw-mp-flight-mic-actions')
      const micBtn = el(
        'button',
        `nw-btn${snap.voice.micStatus === 'live' ? ' nw-btn-hi active' : ''}`,
        formatMicLabel(snap.voice.micStatus, true)
      ) as HTMLButtonElement
      micBtn.type = 'button'
      micBtn.dataset.testid = 'mp-mic-btn'
      micBtn.disabled = snap.voice.micStatus === 'requesting'
      micBtn.addEventListener('click', () => this.callbacks.onMpToggleMic())
      this.mpMicBtnEl = micBtn
      this.mpMicBtnUpper = true
      micRow.appendChild(micBtn)

      const releaseBtn = el(
        'button',
        'nw-btn nw-btn-sm nw-mp-release-mic-btn',
        'RELEASE MIC'
      ) as HTMLButtonElement
      releaseBtn.type = 'button'
      releaseBtn.dataset.testid = 'mp-release-mic-btn'
      releaseBtn.addEventListener('click', () => this.callbacks.onMpStopMic())
      this.mpReleaseMicBtnEl = releaseBtn
      micRow.appendChild(releaseBtn)
      actions.appendChild(micRow)

      const deviceRow = el('div', 'nw-field nw-mp-flight-mic-row')
      deviceRow.appendChild(el('span', '', 'Microphone'))
      const deviceSel = document.createElement('select')
      deviceSel.className = 'nw-mic-select'
      deviceSel.dataset.testid = 'mp-flight-mic-device'
      this.populateMicSelect(deviceSel, s.voiceDeviceId)
      deviceSel.addEventListener('change', () => {
        this.callbacks.onMpSwitchMicDevice(deviceSel.value)
      })
      deviceSel.addEventListener('blur', () => {
        if (this.deferredSelectRefresh.has(deviceSel)) {
          this.populateMicSelect(deviceSel, this.getSettings().voiceDeviceId)
        }
      })
      deviceRow.appendChild(deviceSel)
      this.mpFlightMicRowEl = deviceRow
      this.mpFlightMicSelectEl = deviceSel
      actions.appendChild(deviceRow)
      this.syncFlightMicVisibility(snap)
    }

    const settingsBtn = el('button', 'nw-btn', 'SETTINGS')
    settingsBtn.type = 'button'
    settingsBtn.addEventListener('click', () => this.openModal('settings'))
    actions.appendChild(settingsBtn)

    const lobbyBtn = el('button', 'nw-btn', 'RETURN TO LOBBY')
    lobbyBtn.type = 'button'
    lobbyBtn.addEventListener('click', () => this.callbacks.onMpReturnToLobby())
    actions.appendChild(lobbyBtn)

    const leaveBtn = el('button', 'nw-btn nw-btn-primary', 'LEAVE ROOM')
    leaveBtn.type = 'button'
    leaveBtn.addEventListener('click', () => this.callbacks.onMpLeaveRoom())
    actions.appendChild(leaveBtn)

    card.appendChild(actions)

    if (snap && snap.peers.length > 0) {
      const pilotsSection = el('div', 'nw-mp-flight-pilots-wrap')
      pilotsSection.appendChild(el('div', 'nw-section-label', `Room Pilots (${snap.peers.length})`))
      const pilotsList = el('div', 'nw-mp-flight-pilots')
      for (const p of snap.peers) {
        const row = el('div', 'nw-mp-flight-pilot-row')
        const info = el('div', 'nw-mp-flight-pilot-info')
        info.appendChild(el('span', 'nw-mp-peer-name', p.name))
        const voiceSpan = el('span', 'nw-peer-voice', formatPeerVoiceBadge(p.peerId, snap.voice))
        voiceSpan.dataset.voicePeer = p.peerId
        this.mpPeerVoiceEls.set(p.peerId, voiceSpan)
        info.appendChild(voiceSpan)
        row.appendChild(info)

        const controls = el('div', 'nw-mp-flight-pilot-controls')
        const isMuted = snap.voice.mutedPeerSet.has(p.peerId)
        const muteBtn = el(
          'button',
          `nw-btn nw-btn-sm nw-peer-mute-btn${isMuted ? ' nw-btn-hi' : ''}`,
          isMuted ? 'Unmute' : 'Mute'
        ) as HTMLButtonElement
        muteBtn.type = 'button'
        muteBtn.dataset.testid = `mp-flight-mute-${p.peerId}`
        muteBtn.setAttribute('aria-pressed', isMuted ? 'true' : 'false')
        muteBtn.addEventListener('click', () => {
          const curMuted = muteBtn.getAttribute('aria-pressed') === 'true'
          this.callbacks.onMpSetPeerMuted(p.peerId, !curMuted)
        })

        const volInput = document.createElement('input')
        volInput.type = 'range'
        volInput.min = '0'
        volInput.max = '1'
        volInput.step = '0.05'
        volInput.value = String(snap.voice.peerVolumes[p.peerId] ?? 1)
        volInput.setAttribute('aria-label', `Volume for ${p.name}`)
        volInput.dataset.testid = `mp-flight-vol-${p.peerId}`
        this.bindRangeDrag(volInput)
        volInput.addEventListener('input', () => {
          this.callbacks.onMpSetPeerVolume(p.peerId, Number(volInput.value))
        })

        controls.appendChild(muteBtn)
        controls.appendChild(volInput)
        row.appendChild(controls)
        this.mpPeerAudioEls.set(p.peerId, { muteBtn, volInput })
        pilotsList.appendChild(row)
      }
      pilotsSection.appendChild(pilotsList)
      card.appendChild(pilotsSection)
    }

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
    const rank = getHighScoreRank(score, this.campaign.highScores)
    const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-initials')

    const form = el('form', 'nw-initials-form')
    form.appendChild(el('h2', 'nw-retro-heading', 'Congratulations!'))
    form.appendChild(el('div', 'nw-retro-heading', `Your score is ranked ${rank}`))
    form.appendChild(el('div', 'nw-briefing-label', `Score: ${score}`))

    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 3
    input.placeholder = 'ACE'
    input.className = 'nw-retro-underline-input nw-retro-initials-input'
    input.dataset.testid = 'hiscore-initials-input'
    form.appendChild(input)

    form.appendChild(el('div', 'nw-retro-heading', 'Enter your initials'))

    const saveBtn = el('button', 'nw-retro-prompt', 'Press ENTER to save') as HTMLButtonElement
    saveBtn.type = 'submit'
    saveBtn.dataset.testid = 'hiscore-save-btn'
    form.appendChild(saveBtn)

    form.addEventListener('submit', (e) => {
      e.preventDefault()
      this.callbacks.onSubmitHighScore(input.value)
    })

    screen.appendChild(form)
    this.root.appendChild(screen)
    window.setTimeout(() => input.focus(), 0)
  }

  private renderHighScores(): void {
    const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-hiscores')

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(this.makeUtilityButton('← Close (ESC)', () => this.closeModal()))
    topbar.appendChild(left)
    topbar.appendChild(el('div', 'nw-topbar-right'))
    screen.appendChild(topbar)

    screen.appendChild(el('h2', 'nw-retro-heading', 'High Score Table'))

    const list = el('div', 'nw-hiscores-list')
    for (const entry of this.campaign.highScores) {
      const row = el('div', 'nw-hiscores-row')
      row.appendChild(el('span', 'nw-hiscores-score', String(entry.score)))
      row.appendChild(el('span', 'nw-hiscores-dots', '................'))
      row.appendChild(el('span', 'nw-hiscores-initials', entry.initials))
      list.appendChild(row)
    }
    screen.appendChild(list)

    const closeBtn = el(
      'button',
      'nw-retro-prompt',
      'Press ESC or ENTER to close'
    ) as HTMLButtonElement
    closeBtn.type = 'button'
    closeBtn.dataset.testid = 'hiscores-close-btn'
    closeBtn.addEventListener('click', () => this.closeModal())
    screen.appendChild(closeBtn)

    this.root.appendChild(screen)
  }

  private renderControls(): void {
    const s = this.getSettings()
    const kb = s.keyBindings
    const isMp = this.getMpState() !== null
    const isTouch = isTouchDeviceDefault()
    const mouseActive = s.controlMode !== 'keyboard'
    const mouseReversed = s.controlMode === 'mouse_reversed'
    const screen = el('div', 'nw-retro-screen nw-retro-solid nw-retro-help')

    const topbar = el('div', 'nw-topbar')
    const left = el('div', 'nw-topbar-left')
    left.appendChild(this.makeUtilityButton('← Close (ESC)', () => this.closeModal()))
    topbar.appendChild(left)
    topbar.appendChild(el('div', 'nw-topbar-right'))
    screen.appendChild(topbar)

    const body = el('div', 'nw-help-body')
    const headingText = isTouch
      ? 'Controls & Flight Guide:'
      : mouseActive
        ? 'Keyboard & Mouse Controls:'
        : 'Keyboard Controls:'
    body.appendChild(el('h2', 'nw-help-heading', headingText))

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
    notes.appendChild(
      el('p', '', 'Collect SATELLITES to restore shields and customize ship.')
    )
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

    const closeBtn = el(
      'button',
      'nw-retro-prompt nw-help-close',
      'Press ESC or ENTER to close'
    ) as HTMLButtonElement
    closeBtn.type = 'button'
    closeBtn.dataset.testid = 'help-close-btn'
    closeBtn.addEventListener('click', () => this.closeModal())
    screen.appendChild(closeBtn)

    this.root.appendChild(screen)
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
      this.remapNotice = null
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

      const micRow = el('div', 'nw-field')
      micRow.appendChild(el('span', '', 'Microphone Input'))
      const micSel = document.createElement('select')
      micSel.className = 'nw-mic-select'
      micSel.dataset.testid = 'settings-mic-device'
      this.populateMicSelect(micSel, s.voiceDeviceId)
      micSel.addEventListener('change', () => update({ voiceDeviceId: micSel.value }))
      micSel.addEventListener('blur', () => {
        if (this.deferredSelectRefresh.has(micSel)) {
          this.populateMicSelect(micSel, this.getSettings().voiceDeviceId)
        }
      })
      this.mpSettingsMicSelectEl = micSel
      micRow.appendChild(micSel)
      body.appendChild(micRow)
    } else if (this.settingsTab === 'controls') {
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

      const keyHeading = el('div', 'nw-section-label', 'Key Bindings (click to rebind, ESC to cancel)')
      body.appendChild(keyHeading)

      if (this.remapNotice) {
        const noticeEl = el('div', 'nw-notice', this.remapNotice)
        noticeEl.dataset.testid = 'remap-notice'
        body.appendChild(noticeEl)
      }

      const keyGrid = el('div', 'nw-keybind-grid')
      for (const action of BINDABLE_ACTIONS) {
        const item = el('div', 'nw-keybind-item')
        item.appendChild(el('span', 'nw-keybind-label', ACTION_LABELS[action]))
        const isListening = this.listeningKey === action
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
          this.listeningKey = action
          this.remapNotice = null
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
        'nw-btn nw-btn-sm',
        this.regeneratingPilotId ? '...' : 'New ID'
      ) as HTMLButtonElement
      newIdBtn.type = 'button'
      newIdBtn.dataset.testid = 'settings-regenerate-id'
      newIdBtn.disabled = !cryptoOk || this.regeneratingPilotId
      newIdBtn.addEventListener('click', () => {
        if (newIdBtn.disabled || this.regeneratingPilotId) return
        this.flushPendingInputs?.()
        this.regeneratingPilotId = true
        newIdBtn.disabled = true
        newIdBtn.textContent = '...'
        void (async () => {
          try {
            await this.callbacks.onRegeneratePilotIdentity()
          } finally {
            this.regeneratingPilotId = false
            if (this.modal === 'settings') {
              this.render()
            }
          }
        })()
      })
      idWrap.appendChild(idBadge)
      idWrap.appendChild(newIdBtn)
      idRow.appendChild(idWrap)
      body.appendChild(idRow)

      const nameField = textField('Pilot Callsign', s.playerName, 'Pilot', (v) =>
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
          playerName: v.trim().slice(0, 16) || 'Pilot'
        })
      )
      const nameInp = nameField.querySelector('input')!
      nameInp.dataset.testid = 'settings-callsign'
      body.appendChild(nameField)

      const wsField = textField(
        'Signaling WS URL',
        s.wsRelayUrl,
        'wss://... (optional custom relay)',
        (v) =>
          this.callbacks.onUpdateSettings({
            ...this.getSettings(),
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
        this.callbacks.onUpdateSettings({
          ...this.getSettings(),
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
          wsRelayUrl: wsInp.value.trim().slice(0, 256),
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
      this.remapNotice = null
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
