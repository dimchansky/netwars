/**
 * Multiplayer peer hit-event application (src/net.c lines 369-396, ch08-multiplayer.html).
 * Verified against doccheck `apply_peer_events`.
 */

import { MSG_CLOAK_DESTROYED } from './constants'
import type { FlashKind, PeerHitReport, PeerMeResult, PeerMeState } from './types'

export function applyPeerEvents(me: PeerMeState, events: readonly PeerHitReport[]): PeerMeResult {
  let shields = me.shields
  let cloakTime = me.cloakTime
  let deathCountdown = me.deathCountdown
  let killer = me.killer
  let statusOut = me.statusOut
  let flash: FlashKind = null
  const sounds: number[] = []
  let message: string | null = null

  if (!me.spectator) {
    const myTargetId = me.slot + 1
    for (const [peerSlot, hitWords] of events) {
      for (let j = 0; j < 3; j++) {
        const word = hitWords[j] ?? 0
        if ((word & 0xff) === myTargetId) {
          sounds.push(1)
          if (word & 0x100) {
            shields -= 2
            flash = 'powered'
          } else {
            flash = 'hit'
            shields -= 1
          }
          if (shields <= 0) {
            shields = 0
            statusOut = 1
            killer = peerSlot
            deathCountdown = 0x40
          }
          if (cloakTime > 0) {
            cloakTime = 0
            message = MSG_CLOAK_DESTROYED
          }
        }
      }
    }
  }

  return {
    slot: me.slot,
    shields,
    cloakTime,
    spectator: me.spectator,
    deathCountdown,
    killer,
    statusOut,
    flash,
    sounds,
    message
  }
}
