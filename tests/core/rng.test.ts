import { describe, expect, it } from 'vitest'
import { BorlandLcgRng, SequenceRng } from '../../src/core/rng'

describe('RNG implementations', () => {
  it('BorlandLcgRng matches Borland C++ 2.0 rand() LCG sequence', () => {
    const rng = new BorlandLcgRng(1)
    // Borland C++ 2.0 srand(1): seed = (seed * 0x015A4E35 + 1) >>> 0; (seed >>> 16) & 0x7FFF
    const first = rng.nextInt15()
    const second = rng.nextInt15()
    expect(first).toBe(346)
    expect(second).toBe(130)
    expect(rng.drawCount).toBe(2)
  })

  it('SequenceRng plays back fixed 15-bit values and tracks drawCount', () => {
    const rng = new SequenceRng([10, 32767, 0x8005])
    expect(rng.nextInt15()).toBe(10)
    expect(rng.nextInt15()).toBe(32767)
    expect(rng.nextInt15()).toBe(5)
    expect(rng.nextInt15()).toBe(0)
    expect(rng.drawCount).toBe(4)
  })
})
