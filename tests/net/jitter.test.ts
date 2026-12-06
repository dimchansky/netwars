import { describe, expect, it } from 'vitest'
import type { Orientation } from '../../src/core/types'
import {
  DEFAULT_STEP_MS,
  MAX_EXTRAP_STEPS,
  MIN_DELAY_STEPS,
  PeerInterpolationManager,
  PeerSnapshotBuffer
} from '../../src/net/jitter'
import type { WireStateSnapshot } from '../../src/net/protocol'

const IDENTITY_ORI: Orientation = {
  right: [1, 0, 0],
  up: [0, 1, 0],
  fwd: [0, 0, 1]
}

function makeStateMsg(overrides: Partial<WireStateSnapshot> & { step: number }): WireStateSnapshot {
  return {
    slot: 1,
    status: 0,
    hasSat: false,
    satExploding: false,
    lifeId: 1,
    score: 0,
    pos: [0, 0, overrides.step * 100],
    vel: [0, 0, 100],
    ori: IDENTITY_ORI,
    satKind: 0,
    satId: 0,
    satPos: [0, 0, 0],
    shots: [],
    ...overrides
  }
}

describe('net/jitter PeerSnapshotBuffer & PeerInterpolationManager', () => {
  it('produces strictly monotonic forward motion with zero backward jumps under ±45ms arrival jitter', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    // Deterministic alternating jitter pattern simulating 60-150ms cross-country RTT
    const jitterPatternMs = [0, 42, -35, 38, -28, 45, -40, 25, -20, 40, -30, 15, 0, 35, -30, 20]

    // Schedule packet arrivals
    const arrivals = jitterPatternMs.map((j, i) => ({
      step: i + 1,
      arrivedMs: Math.max(0, 1000 + i * DEFAULT_STEP_MS + j)
    }))
    // Ensure arrivals are monotonically processed in arrival time order (like real network)
    arrivals.sort((a, b) => a.arrivedMs - b.arrivedMs)

    let nextArrivalIdx = 0
    const sampledZ: number[] = []
    const frameDt = 16.6667 // 60 FPS

    for (let t = 1000; t <= 1000 + 14 * DEFAULT_STEP_MS; t += frameDt) {
      while (nextArrivalIdx < arrivals.length && arrivals[nextArrivalIdx]!.arrivedMs <= t) {
        const a = arrivals[nextArrivalIdx]!
        buf.push('peer-it', 'Daughter', makeStateMsg({ step: a.step }), a.arrivedMs)
        nextArrivalIdx += 1
      }
      buf.advance(t)
      const s = buf.sample()
      if (s) sampledZ.push(s.pos[2])
    }

    expect(sampledZ.length).toBeGreaterThan(25)
    // Strictly non-decreasing Z (zero backward micro-jitter!)
    for (let i = 1; i < sampledZ.length; i++) {
      expect(sampledZ[i]!).toBeGreaterThanOrEqual(sampledZ[i - 1]! - 1e-6)
    }
    // Adaptive delay grew above MIN_DELAY_STEPS due to the ±45ms jitter
    expect(buf.currentTargetDelaySteps).toBeGreaterThan(MIN_DELAY_STEPS + 0.3)
  })

  it('keeps targetDelaySteps near MIN_DELAY_STEPS under clean 55ms cadence', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    for (let step = 1; step <= 12; step++) {
      buf.push('peer-lan', 'Lan', makeStateMsg({ step }), 1000 + step * DEFAULT_STEP_MS)
    }
    expect(buf.currentTargetDelaySteps).toBeCloseTo(MIN_DELAY_STEPS, 2)
  })

  it('clamps extrapolation at MAX_EXTRAP_STEPS during >600ms packet dropout with zero sawtooth backward snap', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    for (let step = 1; step <= 6; step++) {
      buf.push('peer-drop', 'Drop', makeStateMsg({ step }), 1000 + step * DEFAULT_STEP_MS)
    }

    const startMs = 1000 + 6 * DEFAULT_STEP_MS
    let prevZ = -Infinity
    // Simulate 800ms dropout at 60 FPS
    for (let dt = 16; dt <= 800; dt += 16) {
      buf.advance(startMs + dt)
      const s = buf.sample()!
      expect(s.pos[2]).toBeGreaterThanOrEqual(prevZ - 1e-6)
      expect(s.pos[2]).toBeLessThanOrEqual(600 + MAX_EXTRAP_STEPS * 100 + 1e-3)
      prevZ = s.pos[2]
    }
    expect(prevZ).toBeCloseTo(600 + MAX_EXTRAP_STEPS * 100, 1)
  })

  it('keeps advance() strictly monotonic against earlier timestamps and sample() 100% read-only', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 1 }), 1000)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 2 }), 1055)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 3 }), 1110)

    buf.advance(1120)
    const stepBefore = buf.currentRenderStep
    const sample1 = buf.sample()
    const sample2 = buf.sample()
    expect(sample1?.pos).toEqual(sample2?.pos)
    expect(buf.currentRenderStep).toBe(stepBefore)

    // Passing an earlier timestamp (e.g. rAF vsync < performance.now()) must be ignored
    buf.advance(1105)
    expect(buf.currentRenderStep).toBe(stepBefore)
  })

  it('snaps cleanly across lifeId respawn, death (status=1), and large teleports without interpolating', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 1, lifeId: 1, pos: [0, 0, 100] }), 1000)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 2, lifeId: 2, pos: [5000, 0, 5000] }), 1055)
    buf.push('peer-1', 'P1', makeStateMsg({ step: 3, lifeId: 2, pos: [5000, 0, 5100] }), 1110)

    // Advance into bracket [1, 2] -> must snap to step 2 (not halfway between 100 and 5000)
    buf.advance(1140)
    const s = buf.sample()!
    expect(s.lifeId).toBe(2)
    expect(s.pos[0]).toBe(5000)

    // Death (status = 1) snaps cleanly without interpolating
    const bufDeath = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    bufDeath.push('p', 'P', makeStateMsg({ step: 1, status: 0, pos: [0, 0, 100] }), 1000)
    bufDeath.push('p', 'P', makeStateMsg({ step: 2, status: 1, pos: [0, 0, 300] }), 1055)
    bufDeath.push('p', 'P', makeStateMsg({ step: 3, status: 1, pos: [0, 0, 300] }), 1110)
    bufDeath.advance(1140)
    expect(bufDeath.sample()!.status).toBe(1)
    expect(bufDeath.sample()!.pos[2]).toBe(300)

    // Large teleport (> 8192 units, same lifeId) snaps cleanly
    const bufTp = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    bufTp.push('p', 'P', makeStateMsg({ step: 1, pos: [0, 0, 100] }), 1000)
    bufTp.push('p', 'P', makeStateMsg({ step: 2, pos: [20000, 0, 100] }), 1055)
    bufTp.push('p', 'P', makeStateMsg({ step: 3, pos: [20000, 0, 200] }), 1110)
    bufTp.advance(1140)
    expect(bufTp.sample()!.pos[0]).toBe(20000)
  })

  it('interpolates remote shots by shotId, skips exploding shots, and drops duplicate/old steps', () => {
    const mgr = new PeerInterpolationManager(DEFAULT_STEP_MS)
    const ok1 = mgr.pushSnapshot(
      'p1',
      'Ace',
      makeStateMsg({
        step: 10,
        shots: [
          {
            shotId: 7,
            powered: true,
            exploding: false,
            lifeOrAge: 20,
            pos: [0, 0, 1000],
            vel: [0, 0, 200]
          },
          {
            shotId: 8,
            powered: false,
            exploding: true,
            lifeOrAge: 2,
            pos: [10, 0, 500],
            vel: [0, 0, 0]
          }
        ]
      }),
      2000
    )
    const dup = mgr.pushSnapshot('p1', 'Ace', makeStateMsg({ step: 10 }), 2010)
    const old = mgr.pushSnapshot('p1', 'Ace', makeStateMsg({ step: 9 }), 2020)
    expect(ok1).toBe(true)
    expect(dup).toBe(false)
    expect(old).toBe(false)

    mgr.pushSnapshot(
      'p1',
      'Ace',
      makeStateMsg({
        step: 11,
        shots: [
          {
            shotId: 7,
            powered: true,
            exploding: false,
            lifeOrAge: 19,
            pos: [0, 0, 1200],
            vel: [0, 0, 200]
          },
          {
            shotId: 8,
            powered: false,
            exploding: true,
            lifeOrAge: 3,
            pos: [10, 0, 500],
            vel: [0, 0, 0]
          }
        ]
      }),
      2055
    )
    mgr.pushSnapshot(
      'p1',
      'Ace',
      makeStateMsg({
        step: 12,
        shots: [
          {
            shotId: 7,
            powered: true,
            exploding: false,
            lifeOrAge: 18,
            pos: [0, 0, 1400],
            vel: [0, 0, 200]
          }
        ]
      }),
      2110
    )

    mgr.advance(2082) // ~midpoint between step 10 and 11
    const sampled = mgr.samplePeer('p1')!
    const shot7 = sampled.shots.find((s) => s.shotId === 7)!
    expect(shot7.pos[2]).toBeGreaterThan(1000)
    expect(shot7.pos[2]).toBeLessThan(1200)

    mgr.removePeer('p1')
    expect(mgr.samplePeer('p1')).toBeNull()
  })

  it('clamps transient pause jitter spikes so brief <5s tab hides do not peg delay at MAX_DELAY_STEPS', () => {
    const buf = new PeerSnapshotBuffer(DEFAULT_STEP_MS)
    let t = 1000
    for (let step = 1; step <= 10; step++) {
      buf.push('p', 'P', makeStateMsg({ step }), t)
      t += DEFAULT_STEP_MS
    }
    // Simulate a 4-second pause followed by step 11 (stepDelta = 1, actualMs = 4000)
    t += 4000
    buf.push('p', 'P', makeStateMsg({ step: 11 }), t)

    // After 25 clean frames (~1.4s), targetDelaySteps should already have decayed well below MAX_DELAY_STEPS (4.0)
    for (let step = 12; step <= 36; step++) {
      t += DEFAULT_STEP_MS
      buf.push('p', 'P', makeStateMsg({ step }), t)
    }
    expect(buf.currentTargetDelaySteps).toBeLessThan(2.5)
  })
})
