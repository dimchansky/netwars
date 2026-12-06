import { describe, expect, it } from 'vitest'
import { SlotRegistry } from '../../src/net/slots'

describe('net/slots Lamport slot arbitration', () => {
  it('converges deterministically on simultaneous claims via lexicographical peerId tie-break', () => {
    const regA = new SlotRegistry('peer-aaa')
    const regB = new SlotRegistry('peer-zzz')

    // Both claim slot 0 simultaneously with claimSeq = 1
    const seqA = regA.claimLocal(0, 'Alice')
    const seqB = regB.claimLocal(0, 'Bob')
    expect(seqA).toBe(1)
    expect(seqB).toBe(1)

    // Cross-deliver claims
    const resAtA = regA.applyRemoteClaim('peer-zzz', 0, seqB!, 'Bob')
    const resAtB = regB.applyRemoteClaim('peer-aaa', 0, seqA!, 'Alice')

    // Lower peerId ('peer-aaa') wins deterministically at both peers
    expect(resAtA.winnerPeerId).toBe('peer-aaa')
    expect(resAtA.selfEvicted).toBe(false)
    expect(resAtB.winnerPeerId).toBe('peer-aaa')
    expect(resAtB.selfEvicted).toBe(true)

    expect(regA.getSlot(0)?.peerId).toBe('peer-aaa')
    expect(regB.getSlot(0)?.peerId).toBe('peer-aaa')
  })

  it('prefers lower Lamport claimSeq over lexicographical peerId', () => {
    const regA = new SlotRegistry('peer-aaa')
    const regB = new SlotRegistry('peer-zzz')

    // Peer B claims first (seq 1)
    const seqB = regB.claimLocal(2, 'Bob')
    // Peer A observes clock 5 before claiming (seq 6)
    regA.observeClock(5)
    const seqA = regA.claimLocal(2, 'Alice')
    expect(seqB).toBe(1)
    expect(seqA).toBe(6)

    const resAtA = regA.applyRemoteClaim('peer-zzz', 2, seqB!, 'Bob')
    expect(resAtA.winnerPeerId).toBe('peer-zzz')
    expect(resAtA.selfEvicted).toBe(true)
  })

  it('releases slot on explicit release or peer disconnect', () => {
    const reg = new SlotRegistry('peer-1')
    reg.claimLocal(1, 'Pilot1')
    expect(reg.getSlot(1)?.peerId).toBe('peer-1')

    reg.releaseSlot('peer-1', 1)
    expect(reg.getSlot(1)).toBeNull()

    reg.applyRemoteClaim('peer-2', 3, 1, 'Pilot2')
    expect(reg.getSlot(3)?.peerId).toBe('peer-2')
    reg.updateHolderName('peer-2', 'AcePilot')
    expect(reg.getSlot(3)?.name).toBe('AcePilot')
    reg.releasePeer('peer-2')
    expect(reg.getSlot(3)).toBeNull()
  })

  it('rejects remote claimSeq < 1 and caps observeClock so 0xffff_ffff cannot saturate Lamport ordering', () => {
    const reg = new SlotRegistry('peer-zzz')
    expect(reg.claimLocal(0, 'Incumbent')).toBe(1)

    // Forged claimSeq: 0 must NOT evict incumbent
    const forged = reg.applyRemoteClaim('peer-aaa', 0, 0, 'Attacker')
    expect(forged.selfEvicted).toBe(false)
    expect(reg.getSlot(0)?.peerId).toBe('peer-zzz')

    // Poisoned observeClock(0xffff_ffff) caps at 0x7fff_ffff so subsequent claims stay strictly monotonic
    reg.observeClock(0xffff_ffff)
    expect(reg.clock).toBe(0x7fff_ffff)
    expect(reg.claimLocal(1, 'Incumbent')).toBe(0x8000_0000)
    expect(reg.claimLocal(2, 'Incumbent')).toBe(0x8000_0001)
  })
})
