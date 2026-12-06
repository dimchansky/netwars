/**
 * Thin GameUi shell orchestrating mounted Single-Player, Multiplayer, and Modal views.
 *
 * All per-screen DOM references and in-place patching live inside the active MountedView;
 * replacing `activeView` on render() automatically releases every previous screen's DOM refs.
 */

import { MIN_START_LEVEL, type CampaignPhase, type SinglePlayerCampaign } from '../app/campaign'
import type { MenuRenderState } from '../app/loop'
import type { UserSettings } from '../app/settings'
import type { ModelName } from '../assets/models'
import { PAUSE_CODES, remapAllBindings } from '../input/keyboard'
import {
  listAudioInputs,
  onAudioInputsChange,
  type AudioInputDevice
} from '@dimchansky/meshpost/voice'
import type { MenuModelSlot } from '../render/renderer'
import {
  ACTION_LABELS,
  filterAudioInputDevices,
  formatKeyCodes,
  type AudioInputDeviceEntry,
  type ModalView,
  type MountedView,
  type MultiplayerUiState,
  type UiCallbacks,
  type UiPersistentState,
  type UiViewContext
} from './dom'
import { mountControlsModal, mountHighScoresModal, mountSettingsModal } from './modals'
import {
  mountMultiplayerFlightMenuView,
  mountMultiplayerLobbyView,
  mountMultiplayerNameEntryView
} from './mp-views'
import {
  mountBriefingView,
  mountHighScoreEntryView,
  mountLevelCompleteView,
  mountLevelIntroView,
  mountLevelSelectView,
  mountPauseView,
  mountTitleView
} from './sp-views'

export {
  filterAudioInputDevices,
  formatKeyCodes,
  formatPeerVoiceBadge,
  formatRoomNotice,
  formatSignalingBadge,
  type MultiplayerDraftPatch,
  type MultiplayerUiState,
  type UiCallbacks
} from './dom'

export interface UiPlatformPort {
  listAudioInputs(): Promise<readonly AudioInputDevice[]>
  onAudioInputsChange(
    cb: (devices: readonly AudioInputDevice[]) => void,
    opts?: { immediate?: boolean; signal?: AbortSignal }
  ): () => void
}

const DEFAULT_UI_PLATFORM: UiPlatformPort = {
  listAudioInputs,
  onAudioInputsChange
}

export class GameUi {
  private readonly root: HTMLElement
  private readonly banner: HTMLDivElement
  private readonly uiAbort = new AbortController()
  private readonly platform: UiPlatformPort

  private readonly state: UiPersistentState = {
    titleSelection: 0,
    startLevel: MIN_START_LEVEL,
    mpSlotSelection: 0,
    mpPeersExpanded: false,
    settings: {
      tab: 'general',
      scrollTop: 0,
      listeningKey: null,
      remapNotice: null,
      regeneratingPilotId: false
    }
  }

  private modal: ModalView = 'none'
  private modalTriggerEl: HTMLElement | null = null
  private modalTriggerHint: { testId?: string; tagName: string; text: string } | null = null
  private lastRenderedPhase: CampaignPhase | null = null
  private activeView: MountedView | null = null
  private draggingRangeEl: HTMLInputElement | null = null
  private pendingRenderAfterDrag = false
  private audioInputDevices: AudioInputDeviceEntry[] = []
  private audioDeviceEpoch = 0
  private pointerLockBanner = false
  private contextLostBanner = false

  private readonly viewCtx: UiViewContext

  constructor(
    container: HTMLElement,
    private readonly campaign: SinglePlayerCampaign,
    private readonly getSettings: () => UserSettings,
    private readonly getMpState: () => MultiplayerUiState | null,
    private readonly callbacks: UiCallbacks,
    platform?: Partial<UiPlatformPort>
  ) {
    this.platform = { ...DEFAULT_UI_PLATFORM, ...platform }
    this.root = document.createElement('main')
    this.root.className = 'nw-overlay-root'
    container.appendChild(this.root)

    this.banner = document.createElement('div')
    this.banner.className = 'nw-banner'
    this.banner.setAttribute('role', 'status')
    this.banner.setAttribute('aria-live', 'polite')
    this.banner.style.display = 'none'
    container.appendChild(this.banner)

    this.viewCtx = {
      root: this.root,
      campaign: this.campaign,
      callbacks: this.callbacks,
      state: this.state,
      getSettings: this.getSettings,
      getMpState: this.getMpState,
      getModal: () => this.modal,
      openModal: (modal) => this.openModal(modal),
      closeModal: (opts) => this.closeModal(opts),
      render: () => this.render(),
      bindRangeDrag: (slider) => {
        slider.addEventListener('pointerdown', () => {
          this.draggingRangeEl = slider
        })
      },
      getDraggingRangeEl: () => this.draggingRangeEl,
      getAudioInputDevices: () => this.audioInputDevices,
      isEditingOverlayInput: () => this.isEditingOverlayInput()
    }

    const { signal } = this.uiAbort
    const handleRemapKey = (e: KeyboardEvent) => {
      const listening = this.state.settings.listeningKey
      if (!listening) return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat || !e.code || e.code === 'Unidentified') return
      if (e.code === 'Escape') {
        this.state.settings.listeningKey = null
        this.render()
        return
      }
      if (PAUSE_CODES.has(e.code) || e.code === 'F1') {
        this.state.settings.remapNotice = `${formatKeyCodes([e.code])} is reserved`
        this.render()
        return
      }
      const settings = structuredClone(this.getSettings())
      const { keyBindings, voiceKeyCodes, clearedFrom } = remapAllBindings(
        settings.keyBindings,
        settings.voiceKeyCodes,
        listening,
        e.code
      )
      settings.keyBindings = keyBindings
      settings.voiceKeyCodes = voiceKeyCodes
      if (clearedFrom.length > 0) {
        const keyLabel = formatKeyCodes([e.code])
        const parts = clearedFrom.map(
          (c) => `${ACTION_LABELS[c.action]}${c.becameUnbound ? ' (now Unbound)' : ''}`
        )
        this.state.settings.remapNotice = `${keyLabel} moved from ${parts.join(', ')}`
      } else {
        this.state.settings.remapNotice = null
      }
      this.state.settings.listeningKey = null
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

    this.platform.onAudioInputsChange(
      (devices) => {
        if (signal.aborted) return
        this.audioDeviceEpoch += 1
        this.applyAudioInputDevices(devices)
      },
      { immediate: true, signal }
    )
  }

  get hasOpenModal(): boolean {
    return this.modal !== 'none'
  }

  isMenuUtilityFocused(): boolean {
    if (typeof document === 'undefined') return false
    const activeEl = document.activeElement
    return activeEl instanceof HTMLElement && activeEl.dataset.menuUtility === 'true'
  }

  setPointerLockBanner(show: boolean): void {
    this.pointerLockBanner = show
    this.syncBanner()
  }

  setContextLostBanner(lost: boolean): void {
    this.contextLostBanner = lost
    this.syncBanner()
  }

  openModal(modal: ModalView, opts?: { restoreFocus?: boolean }): void {
    const prevModal = this.modal
    if (prevModal === 'none' && modal !== 'none' && typeof document !== 'undefined') {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      this.modalTriggerEl = active
      this.modalTriggerHint = active
        ? {
            testId: active.dataset.testid,
            tagName: active.tagName,
            text: (active.textContent ?? '').trim()
          }
        : null
    }
    this.activeView?.flushPendingInputs?.()
    this.modal = modal
    this.state.settings.listeningKey = null
    this.state.settings.remapNotice = null
    this.state.settings.scrollTop = 0
    this.render()
    if (modal !== 'none') {
      const dialog = this.root.querySelector<HTMLElement>('[role="dialog"]')
      if (prevModal === 'none' && dialog?.classList.contains('nw-card')) {
        dialog.dataset.animateEnter = 'true'
      }
      dialog?.focus({ preventScroll: true })
    } else if (prevModal !== 'none') {
      const trigger = this.modalTriggerEl
      const hint = this.modalTriggerHint
      this.modalTriggerEl = null
      this.modalTriggerHint = null
      if (opts?.restoreFocus !== false) {
        if (trigger && trigger.isConnected) {
          trigger.focus({ preventScroll: true })
        } else if (hint) {
          let restored: HTMLElement | null = null
          if (hint.testId) {
            restored = this.root.querySelector<HTMLElement>(`[data-testid="${hint.testId}"]`)
          }
          if (!restored && hint.text) {
            for (const candidate of this.root.querySelectorAll<HTMLElement>(
              hint.tagName.toLowerCase()
            )) {
              if ((candidate.textContent ?? '').trim() === hint.text) {
                restored = candidate
                break
              }
            }
          }
          restored?.focus({ preventScroll: true })
        }
      }
    }
    if (modal === 'settings') {
      void this.refreshAudioInputDevices()
    }
  }

  closeModal(opts?: { restoreFocus?: boolean }): void {
    this.openModal('none', opts)
  }

  /** Close retro Help or High Scores modals when Enter is pressed (src/screens.c L238). */
  closeRetroModalOnEnter(): boolean {
    if (this.modal === 'controls' || this.modal === 'high_scores') {
      this.closeModal()
      return true
    }
    return false
  }

  /**
   * Synchronize live multiplayer room/voice updates into the active mounted view,
   * patching in-place whenever structure is unchanged and deferring rebuilds while dragging sliders.
   */
  syncMultiplayer(kind: 'room' | 'voice', opts?: { micJustWentLive?: boolean }): void {
    if (kind === 'voice' && opts?.micJustWentLive) {
      void this.refreshAudioInputDevices()
    }
    if (this.modal !== 'none') return
    const mp = this.getMpState()
    if (!mp || mp.view === 'flight') return
    const handled = this.activeView?.syncMultiplayer?.(kind, mp)
    if (kind === 'room' && handled === false) {
      this.requestRenderOrDefer()
    }
  }

  /** Synchronize the selected microphone value across any mounted mic picker (Settings / Flight Menu). */
  syncVoiceDevice(deviceId: string): void {
    this.activeView?.syncMicDevices?.(this.audioInputDevices, deviceId)
  }

  /** Return live 3D menu slots and starfield flag for GameLoop.renderMenuFrame(). */
  getMenuRenderState(): MenuRenderState {
    if (this.modal !== 'none' || !this.activeView) {
      return { slots: [], showStars: false }
    }
    const slots: MenuModelSlot[] = []
    for (const node of this.activeView.slotElements ?? []) {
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
    return {
      slots,
      showStars: Boolean(this.activeView.showStars)
    }
  }

  /** Handle keyboard navigation keys on authentic retro menus (SP & MP). */
  handleMenuKey(code: string): boolean {
    if (this.modal !== 'none') return false
    return this.activeView?.handleMenuKey?.(code) ?? false
  }

  /** Handle Enter confirmation on retro menu screens (respecting focused utility buttons). */
  handleMenuConfirm(): boolean {
    if (this.modal !== 'none') return false
    if (this.isMenuUtilityFocused()) return false
    return this.activeView?.handleMenuConfirm?.() ?? false
  }

  /** Handle Escape navigation on retro menu screens. */
  handleMenuEscape(): boolean {
    if (this.modal !== 'none' || this.getMpState() !== null) return false
    return this.activeView?.handleMenuEscape?.() ?? false
  }

  render(): void {
    if (this.uiAbort.signal.aborted) return
    this.activeView?.beforeUnmount?.()
    this.root.innerHTML = ''
    this.activeView = null
    this.draggingRangeEl = null
    this.pendingRenderAfterDrag = false

    this.activeView = this.mountNextView()
    this.root.className = this.activeView ? this.activeView.rootClassName : 'nw-overlay-root'
  }

  dispose(): void {
    this.uiAbort.abort()
    this.activeView = null
    this.root.remove()
    this.banner.remove()
  }

  private mountNextView(): MountedView | null {
    if (this.modal === 'settings') return mountSettingsModal(this.viewCtx)
    if (this.modal === 'high_scores') return mountHighScoresModal(this.viewCtx)
    if (this.modal === 'controls') return mountControlsModal(this.viewCtx)

    const mp = this.getMpState()
    if (mp) {
      if (mp.view === 'flight') return null
      if (mp.view === 'lobby') return mountMultiplayerLobbyView(this.viewCtx, mp)
      if (mp.view === 'name_entry') return mountMultiplayerNameEntryView(this.viewCtx, mp)
      return mountMultiplayerFlightMenuView(this.viewCtx, mp)
    }

    const phase = this.campaign.phase
    if (phase === 'level_select' && this.lastRenderedPhase !== 'level_select') {
      // Match original start_level_menu (src/screens.c L66): always start at Level 1 on entry
      this.state.startLevel = MIN_START_LEVEL
    }
    this.lastRenderedPhase = phase

    switch (phase) {
      case 'playing':
        return null
      case 'title':
        return mountTitleView(this.viewCtx)
      case 'briefing':
        return mountBriefingView(this.viewCtx)
      case 'level_select':
        return mountLevelSelectView(this.viewCtx)
      case 'level_intro':
        return mountLevelIntroView(this.viewCtx)
      case 'paused':
        return mountPauseView(this.viewCtx)
      case 'level_complete':
        return mountLevelCompleteView(this.viewCtx)
      case 'high_score_entry':
        return mountHighScoreEntryView(this.viewCtx)
    }
  }

  private requestRenderOrDefer(): void {
    if (this.draggingRangeEl !== null) {
      this.pendingRenderAfterDrag = true
      return
    }
    this.render()
  }

  private isEditingOverlayInput(): boolean {
    const active = document.activeElement
    return (
      active instanceof HTMLInputElement &&
      (active.type === 'text' || active.type === 'password' || active.type === 'url') &&
      this.root.contains(active)
    )
  }

  private applyAudioInputDevices(devices: readonly AudioInputDevice[]): void {
    this.audioInputDevices = filterAudioInputDevices(devices)
    this.activeView?.syncMicDevices?.(this.audioInputDevices, this.getSettings().voiceDeviceId)
  }

  private async refreshAudioInputDevices(): Promise<void> {
    const myEpoch = ++this.audioDeviceEpoch
    const devices = await this.platform.listAudioInputs()
    if (this.uiAbort.signal.aborted || myEpoch !== this.audioDeviceEpoch) return
    this.applyAudioInputDevices(devices)
  }

  private syncBanner(): void {
    if (this.contextLostBanner) {
      this.banner.style.display = 'block'
      this.banner.textContent = 'WebGL context lost — restoring graphics…'
      return
    }
    if (this.pointerLockBanner) {
      this.banner.style.display = 'block'
      this.banner.textContent = 'Click viewport to lock mouse steering (ESC for menu)'
      return
    }
    this.banner.style.display = 'none'
  }
}
