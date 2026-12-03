import { describe, expect, it } from 'vitest'
import { identityOrientation } from '../../src/core/constants'
import {
  canInterpolateAlienShot,
  canInterpolatePlayerShot,
  interpolateTransform,
  lerpVec3
} from '../../src/render/interp'

describe('Snapshot interpolation (src/render/interp.ts)', () => {
  it('lerps Vec3 smoothly across alpha', () => {
    expect(lerpVec3([0, 10, -20], [100, 30, 20], 0.25)).toEqual([25, 15, -10])
  })

  it('falls back to curr transform when prev is null', () => {
    const ori = identityOrientation()
    const out = interpolateTransform(null, null, [10, 20, 30], ori, 0.5)
    expect(out.pos).toEqual([10, 20, 30])
    expect(out.quat.length()).toBeCloseTo(1, 6)
  })

  it('prevents shot slot-reuse teleport streaks when life did not decrease or shot is exploding', () => {
    const ori = identityOrientation()
    expect(
      canInterpolatePlayerShot(
        { pos: [0, 0, 0], vel: [0, 0, 1024], ori, life: 10 },
        { pos: [0, 0, 1024], vel: [0, 0, 1024], ori, life: 9 }
      )
    ).toBe(true)
    // New shot reused same slot (life jumped back to 23)
    expect(
      canInterpolatePlayerShot(
        { pos: [0, 0, 0], vel: [0, 0, 1024], ori, life: 1 },
        { pos: [100, 0, 0], vel: [0, 0, 1024], ori, life: 23 }
      )
    ).toBe(false)
    // Exploding hit ring
    expect(
      canInterpolatePlayerShot(
        { pos: [0, 0, 0], vel: [0, 0, 1024], ori, life: 10 },
        { pos: [0, 0, 1024], vel: [0, 0, 1024], ori, explosion: -8 }
      )
    ).toBe(false)
    // Alien shot slot reuse guard
    expect(
      canInterpolateAlienShot({ pos: [0, 0, 0], ori, life: 1 }, { pos: [500, 0, 0], ori, life: 23 })
    ).toBe(false)
  })
})
