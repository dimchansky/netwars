/**
 * Resilient multi-transport signaling resolver built on @dimchansky/meshpost/public.
 *
 * Combines:
 * - Same-browser instant local tab discovery (`withLocalTabs`)
 * - Opportunistic Cloudflare Durable Object WebSocket fast-path on `https://dimchansky.github.io`
 *   (`wss://meshpost-ws-relay.dimchansky.workers.dev/ws`, omitted on other origins to avoid 403)
 * - Optional user-configured custom WebSocket relay (`Settings -> Network` or `#c=` `ws`)
 * - Public MQTT + port-443 Nostr (`kind: 25050` ephemeral events) relays for firewall traversal
 */

import { publicSignaling } from '@dimchansky/meshpost/public'
import type { Signaling, WebSocketConstructor } from '@dimchansky/meshpost/signaling'
import { tabSignaling } from '@dimchansky/meshpost/tabs'
import {
  HOSTED_ORIGIN,
  HOSTED_WS_RELAYS,
  validateWsRelayUrl,
  type SignalingMode
} from './invite'

export { HOSTED_ORIGIN, HOSTED_WS_RELAYS, validateWsRelayUrl }

export interface ResolveSignalingInput {
  mode: SignalingMode
  customWsUrl?: string
  currentOrigin?: string
  privateTopic?: boolean
  WebSocket?: WebSocketConstructor
  injectedSignaling?: Signaling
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
    return { signaling: tabSignaling(), warning: null }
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
      ...(input.WebSocket ? { WebSocket: input.WebSocket } : {})
    }),
    warning
  }
}
