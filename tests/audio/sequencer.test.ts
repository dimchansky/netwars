import { describe, expect, it } from 'vitest'
import { SOUND_TABLES } from '../../src/assets/sounds'
import { SoundSequencer } from '../../src/audio/sequencer'

describe('SoundSequencer (ch10-sound.html)', () => {
  it('plays an effect and switches off when exhausted', () => {
    const seq = new SoundSequencer()
    seq.start(2, 32, true) // pick-up: 4 entries
    const out = [seq.tick(true), seq.tick(true), seq.tick(true), seq.tick(true), seq.tick(true)]
    expect(out).toEqual([...SOUND_TABLES[2]!, null])
  })

  it('replaces running effect immediately (cut-and-restart)', () => {
    const seq = new SoundSequencer()
    seq.start(0, 32, true)
    expect(seq.tick(true)).toBe(SOUND_TABLES[0]![0])
    seq.start(2, 32, true)
    expect(seq.tick(true)).toBe(SOUND_TABLES[2]![0])
  })

  it('ignores start requests when shields === 0 but finishes already-playing effect', () => {
    const seq = new SoundSequencer()
    seq.start(2, 1, true)
    expect(seq.tick(true)).toBe(SOUND_TABLES[2]![0])
    seq.start(5, 0, true) // dead: ignored
    expect(seq.tick(true)).toBe(SOUND_TABLES[2]![1])
  })
})
