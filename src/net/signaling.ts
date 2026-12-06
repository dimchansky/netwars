/**
 * Resilient multi-transport signaling resolver and transport diagnostics tracker
 * built on @dimchansky/meshpost/public and @dimchansky/meshpost/signaling.
 */

import {
  publicSignaling,
  type PublicTransportEvent,
  type PublicTransportKind
} from '@dimchansky/meshpost/public'
import {
  observeSignaling,
  type Signaling,
  type SignalingState,
  type WebSocketConstructor
} from '@dimchansky/meshpost/signaling'
import { tabSignaling } from '@dimchansky/meshpost/tabs'
import {
  HOSTED_ORIGIN,
  HOSTED_WS_RELAYS,
  validateWsRelayUrl,
  type SignalingMode
} from './invite'

export { HOSTED_ORIGIN, HOSTED_WS_RELAYS, validateWsRelayUrl }
export type { PublicTransportEvent }

export interface SignalingTransportStatus {
  readonly transport: PublicTransportKind
  readonly host?: string
  readonly state: SignalingState
  readonly reason?: string
}

export interface SignalingTransportTracker {
  record(ev: PublicTransportEvent): void
  list(): SignalingTransportStatus[]
  clear(): void
}

/** Track per-transport health keyed by transport(+url), stripping URL query secrets to host-only. */
export function createTransportTracker(): SignalingTransportTracker {
  const entries = new Map<string, SignalingTransportStatus>()
  return {
    record(ev) {
      const key = ev.url ? `${ev.transport}:${ev.url}` : ev.transport
      let host: string | undefined
      if (ev.url) {
        try {
          host = new URL(ev.url).host
        } catch {
          host = undefined
        }
      }
      entries.set(key, {
        transport: ev.transport,
        ...(host ? { host } : {}),
        state: ev.state,
        ...(ev.reason ? { reason: ev.reason } : {})
      })
    },
    list() {
      return Array.from(entries.values())
    },
    clear() {
      entries.clear()
    }
  }
}

export interface ResolveSignalingInput {
  mode: SignalingMode
  customWsUrl?: string
  currentOrigin?: string
  privateTopic?: boolean
  WebSocket?: WebSocketConstructor
  injectedSignaling?: Signaling
  onTransportChange?: (event: PublicTransportEvent) => void
}

export interface ResolvedSignaling {
  signaling: Signaling
  warning: string | null
}

export function resolveNetWarsSignaling(input: ResolveSignalingInput): ResolvedSignaling {
  if (input.injectedSignaling) {
    return { signaling: input.injectedSignaling, warning: null }
  }
  if (input.mode === 'tab') {
    const adapter = input.onTransportChange
      ? observeSignaling(tabSignaling(), (state, reason) => {
          input.onTransportChange?.({
            transport: 'tabs',
            state,
            ...(reason ? { reason } : {})
          })
        })
      : tabSignaling()
    return { signaling: adapter, warning: null }
  }

  let warning: string | null = null
  let validCustomWs: string | null = null
  const trimmedCustom = input.customWsUrl?.trim() ?? ''
  if (trimmedCustom.length > 0) {
    validCustomWs = validateWsRelayUrl(trimmedCustom)
    if (!validCustomWs) {
      warning = 'Ignored invalid Signaling WS URL in Settings — using public relays.'
    }
  }

  const effectiveOrigin = input.currentOrigin ?? globalThis.location?.origin ?? ''
  const wsUrls: string[] = effectiveOrigin === HOSTED_ORIGIN ? [...HOSTED_WS_RELAYS] : []
  if (validCustomWs && !wsUrls.includes(validCustomWs)) {
    wsUrls.unshift(validCustomWs)
  }

  return {
    signaling: publicSignaling({
      wsUrls,
      localTabs: true,
      ...(input.privateTopic ? { privateTopic: true } : {}),
      ...(input.WebSocket ? { WebSocket: input.WebSocket } : {}),
      ...(input.onTransportChange ? { onTransportChange: input.onTransportChange } : {})
    }),
    warning
  }
}
