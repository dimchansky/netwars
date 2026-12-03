/**
 * Injectable RNG interface for deterministic simulation and oracle parity.
 *
 * Default implementation matches Borland C++ 2.0's rand() LCG:
 *   seed = (seed * 0x015A4E35 + 1) mod 2^32
 *   return (seed >>> 16) & 0x7FFF
 * Source: docs/how-netwars-works/ch20-modes.html
 */

export interface Rng {
  /** Return next integer in 0..32767 (15-bit, matching C rand()). */
  nextInt15(): number
  /** Count of draws consumed so far. */
  readonly drawCount: number
}

export class BorlandLcgRng implements Rng {
  private state: number
  private draws = 0

  constructor(seed = 1) {
    this.state = seed >>> 0
  }

  nextInt15(): number {
    this.state = (Math.imul(this.state, 0x015a4e35) + 1) >>> 0
    this.draws += 1
    return (this.state >>> 16) & 0x7fff
  }

  get drawCount(): number {
    return this.draws
  }
}

export class SequenceRng implements Rng {
  private readonly values: readonly number[]
  private index = 0

  constructor(values: readonly number[]) {
    this.values = values
  }

  nextInt15(): number {
    const value = this.values[this.index] ?? 0
    this.index += 1
    return value & 0x7fff
  }

  get drawCount(): number {
    return this.index
  }
}
