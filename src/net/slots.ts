/**
 * Pure serverless P2P slot registry with Lamport logical clock + lexicographical peerId tie-break.
 *
 * Conflict resolution rule:
 * - Smaller `claimSeq` (Lamport clock) wins.
 * - On equal `claimSeq` (simultaneous claim or split-brain heal), lexicographically smaller `peerId` wins.
 * - Because newcomers update their Lamport clock from peers' HELLO messages before claiming,
 *   they always receive a strictly higher `claimSeq` and never evict an active holder.
 */

export interface SlotHolder {
  peerId: string
  userId: string | null
  name: string
  claimSeq: number
}

const MAX_OBSERVED_CLOCK = 0x7fff_ffff

export class SlotRegistry {
  private readonly slots: (SlotHolder | null)[] = [null, null, null, null]
  private lamportSeq = 0

  constructor(private readonly selfPeerId: string) {}

  get clock(): number {
    return this.lamportSeq
  }

  observeClock(incomingSeq: number): void {
    if (!Number.isFinite(incomingSeq)) return
    // Cap remote-observed clocks at 2^31-1 so a poisoned 0xffff_ffff payload cannot saturate Lamport ordering.
    const clamped = Math.min(MAX_OBSERVED_CLOCK, Math.max(0, Math.floor(incomingSeq)))
    if (clamped > this.lamportSeq) {
      this.lamportSeq = clamped
    }
  }

  getSlot(slot: number): SlotHolder | null {
    return this.slots[slot] ?? null
  }

  getAllSlots(): (SlotHolder | null)[] {
    return this.slots.map((s) => (s ? { ...s } : null))
  }

  getSlotOfPeer(peerId: string): number {
    return this.slots.findIndex((s) => s?.peerId === peerId)
  }

  /** Attempt to claim a free slot locally. Returns the assigned claimSeq or null if taken. */
  claimLocal(slot: number, name: string, userId: string | null = null): number | null {
    if (slot < 0 || slot > 3) return null
    const existing = this.slots[slot]
    if (existing && existing.peerId !== this.selfPeerId) {
      return null
    }
    // Release any previous slot held by self
    this.releasePeer(this.selfPeerId)
    this.lamportSeq = Math.min(0xffff_ffff, this.lamportSeq + 1)
    this.slots[slot] = { peerId: this.selfPeerId, userId, name, claimSeq: this.lamportSeq }
    return this.lamportSeq
  }

  /**
   * Apply a remote peer's slot claim or HELLO announcement.
   * Returns `{ selfEvicted: true }` if the local peer lost a slot conflict and must yield.
   */
  applyRemoteClaim(
    peerId: string,
    slot: number,
    claimSeq: number,
    name: string,
    userId: string | null = null
  ): { selfEvicted: boolean; winnerPeerId: string } {
    this.observeClock(claimSeq)
    if (slot < 0 || slot > 3 || !Number.isInteger(claimSeq) || claimSeq < 1) {
      return { selfEvicted: false, winnerPeerId: '' }
    }

    // Clear any other slot previously held by this peer
    for (let i = 0; i < 4; i++) {
      if (i !== slot && this.slots[i]?.peerId === peerId) {
        this.slots[i] = null
      }
    }

    const current = this.slots[slot]
    if (!current || current.peerId === peerId) {
      this.slots[slot] = { peerId, userId, name, claimSeq }
      return { selfEvicted: false, winnerPeerId: peerId }
    }

    const remoteWins =
      claimSeq < current.claimSeq || (claimSeq === current.claimSeq && peerId < current.peerId)

    if (remoteWins) {
      const selfEvicted = current.peerId === this.selfPeerId
      this.slots[slot] = { peerId, userId, name, claimSeq }
      return { selfEvicted, winnerPeerId: peerId }
    }

    return { selfEvicted: false, winnerPeerId: current.peerId }
  }

  updateHolderName(peerId: string, name: string): void {
    for (let i = 0; i < 4; i++) {
      const s = this.slots[i]
      if (s && s.peerId === peerId) {
        s.name = name
      }
    }
  }

  releaseSlot(peerId: string, slot: number): void {
    if (slot >= 0 && slot <= 3 && this.slots[slot]?.peerId === peerId) {
      this.slots[slot] = null
    }
  }

  releasePeer(peerId: string): void {
    for (let i = 0; i < 4; i++) {
      if (this.slots[i]?.peerId === peerId) {
        this.slots[i] = null
      }
    }
  }
}
