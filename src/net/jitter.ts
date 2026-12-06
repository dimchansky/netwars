/**
 * Adaptive snapshot interpolation buffer for remote multiplayer peers.
 *
 * Eliminates visible back-and-forth jitter under variable internet RTT by:
 * 1. Buffering incoming MSG_STATE snapshots indexed by sender step (18.2065 Hz).
 * 2. Estimating per-peer arrival jitter (fast-rise / slow-decay EWMA) to pick a minimal
 *    adaptive playback delay (~1.25 steps on LAN, ~2.0–3.0 steps on 60–150 ms internet P2P).
 * 3. Advancing a strictly monotonic continuous `renderStep` once per rAF frame with bounded
 *    PLL rate adjustment (±15%) and sawtooth-free clamping during long packet dropouts.
 * 4. Providing a pure read-only `sample()` for both simulation hitbox sync and 60–240 FPS
 *    rendering, with bounded velocity extrapolation (`pos + vel * dtSteps`) on brief gaps.
 */

import { SINGLE_PLAYER_HZ } from '../core/constants'
import type { Orientation, Vec3 } from '../core/types'
import type { WireActiveShot, WireStateSnapshot } from './protocol'

export const DEFAULT_STEP_MS = 1000 / SINGLE_PLAYER_HZ // ~54.9254 ms
export const MAX_BUFFER_SIZE = 16
export const MIN_DELAY_STEPS = 1.25
export const MAX_DELAY_STEPS = 4.0
export const MAX_EXTRAP_STEPS = 2.5
export const SNAP_ERROR_STEPS = 6.0
export const MAX_INTERP_DIST = 8192

export interface BufferedPeerSnapshot {
  step: number
  arrivedMs: number
  peerId: string
  name: string
  slot: number
  status: number
  hasSat: boolean
  satExploding: boolean
  lifeId: number
  score: number
  pos: Vec3
  vel: Vec3
  ori: Orientation
  satKind: number
  satId: number
  satPos: Vec3
  shots: WireActiveShot[]
}

export interface SampledRemoteShot {
  shotId: number
  powered: boolean
  exploding: boolean
  lifeOrAge: number
  pos: Vec3
  vel: Vec3
}

export interface SampledPeerState {
  peerId: string
  name: string
  slot: number
  status: number
  lifeId: number
  score: number
  pos: Vec3
  vel: Vec3
  oriA: Orientation
  oriB: Orientation
  oriT: number
  hasSat: boolean
  satExploding: boolean
  satKind: number
  satId: number
  satPos: Vec3
  shots: SampledRemoteShot[]
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]]
}

function cloneOrientation(o: Orientation): Orientation {
  return {
    right: cloneVec3(o.right),
    up: cloneVec3(o.up),
    fwd: cloneVec3(o.fwd)
  }
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function extrapVec3(pos: Vec3, vel: Vec3, dtSteps: number): Vec3 {
  return [pos[0] + vel[0] * dtSteps, pos[1] + vel[1] * dtSteps, pos[2] + vel[2] * dtSteps]
}

function isNear(a: Vec3, b: Vec3, maxDist = MAX_INTERP_DIST): boolean {
  return (
    Math.abs(a[0] - b[0]) < maxDist &&
    Math.abs(a[1] - b[1]) < maxDist &&
    Math.abs(a[2] - b[2]) < maxDist
  )
}

function toSampledSnapshot(snap: BufferedPeerSnapshot, dtExtrapSteps = 0): SampledPeerState {
  const canExtrap = dtExtrapSteps > 0 && snap.status <= 0
  const pos = canExtrap ? extrapVec3(snap.pos, snap.vel, dtExtrapSteps) : cloneVec3(snap.pos)
  const shots: SampledRemoteShot[] = snap.shots.map((s) => ({
    shotId: s.shotId,
    powered: s.powered,
    exploding: s.exploding,
    lifeOrAge: s.lifeOrAge,
    pos: canExtrap && !s.exploding ? extrapVec3(s.pos, s.vel, dtExtrapSteps) : cloneVec3(s.pos),
    vel: cloneVec3(s.vel)
  }))
  return {
    peerId: snap.peerId,
    name: snap.name,
    slot: snap.slot,
    status: snap.status,
    lifeId: snap.lifeId,
    score: snap.score,
    pos,
    vel: cloneVec3(snap.vel),
    oriA: snap.ori,
    oriB: snap.ori,
    oriT: 0,
    hasSat: snap.hasSat,
    satExploding: snap.satExploding,
    satKind: snap.satKind,
    satId: snap.satId,
    satPos: cloneVec3(snap.satPos),
    shots
  }
}

export class PeerSnapshotBuffer {
  private readonly stepMs: number
  private readonly snaps: BufferedPeerSnapshot[] = []
  private lastStep = 0
  private lastArrivedMs = 0
  private jitterSteps = 0
  private targetDelaySteps = MIN_DELAY_STEPS
  private renderStep = 0
  private lastSampleMs = 0
  private initialized = false

  constructor(stepMs = DEFAULT_STEP_MS) {
    this.stepMs = stepMs
  }

  get currentTargetDelaySteps(): number {
    return this.targetDelaySteps
  }

  get currentRenderStep(): number {
    return this.renderStep
  }

  get size(): number {
    return this.snaps.length
  }

  push(peerId: string, name: string, msg: WireStateSnapshot, nowMs: number): boolean {
    if (msg.step <= this.lastStep) return false

    if (this.initialized) {
      const stepDelta = msg.step - this.lastStep
      if (stepDelta > 0 && stepDelta <= 8) {
        const expectedMs = stepDelta * this.stepMs
        const actualMs = Math.max(0, nowMs - this.lastArrivedMs)
        const instJitterSteps = Math.min(
          MAX_DELAY_STEPS,
          Math.abs(actualMs - expectedMs) / this.stepMs
        )
        const alpha = instJitterSteps > this.jitterSteps ? 0.25 : 0.03
        this.jitterSteps += (instJitterSteps - this.jitterSteps) * alpha
        this.targetDelaySteps = clamp(
          MIN_DELAY_STEPS + 1.5 * this.jitterSteps,
          MIN_DELAY_STEPS,
          MAX_DELAY_STEPS
        )
      }
    }

    const entry: BufferedPeerSnapshot = {
      step: msg.step,
      arrivedMs: nowMs,
      peerId,
      name,
      slot: msg.slot,
      status: msg.status,
      hasSat: msg.hasSat,
      satExploding: msg.satExploding,
      lifeId: msg.lifeId,
      score: msg.score,
      pos: cloneVec3(msg.pos),
      vel: cloneVec3(msg.vel),
      ori: cloneOrientation(msg.ori),
      satKind: msg.satKind,
      satId: msg.satId,
      satPos: cloneVec3(msg.satPos),
      shots: msg.shots.map((s) => ({
        shotId: s.shotId,
        powered: s.powered,
        exploding: s.exploding,
        lifeOrAge: s.lifeOrAge,
        pos: cloneVec3(s.pos),
        vel: cloneVec3(s.vel)
      }))
    }

    this.snaps.push(entry)
    if (this.snaps.length > MAX_BUFFER_SIZE) {
      this.snaps.splice(0, this.snaps.length - MAX_BUFFER_SIZE)
    }

    this.lastStep = msg.step
    this.lastArrivedMs = nowMs

    if (!this.initialized) {
      this.initialized = true
      this.renderStep = msg.step - MIN_DELAY_STEPS
      this.lastSampleMs = nowMs
    }

    return true
  }

  /**
   * Advance the continuous playback clock once per rAF frame using `performance.now()`.
   * Strictly monotonic: ignores timestamps <= `lastSampleMs` and clamps against sawtooth
   * backward teleports during long packet dropouts.
   */
  advance(nowMs: number): void {
    if (!this.initialized || this.snaps.length === 0) return
    if (nowMs <= this.lastSampleMs) return

    const dtMs = Math.min(nowMs - this.lastSampleMs, 200)
    this.lastSampleMs = nowMs

    const latest = this.snaps[this.snaps.length - 1]!
    const headStep =
      latest.step + clamp((nowMs - latest.arrivedMs) / this.stepMs, 0, MAX_EXTRAP_STEPS)
    const desiredRenderStep = headStep - this.targetDelaySteps
    const err = desiredRenderStep - this.renderStep

    if (Math.abs(err) > SNAP_ERROR_STEPS) {
      this.renderStep = desiredRenderStep
    } else {
      const rate = clamp(1 + err * 0.15, 0.85, 1.15)
      this.renderStep += (dtMs / this.stepMs) * rate
    }

    // Never advance past bounded extrapolation horizon; prevents sawtooth backward snaps on dropouts
    const maxStep = latest.step + MAX_EXTRAP_STEPS
    if (this.renderStep > maxStep) {
      this.renderStep = maxStep
    }

    // Trim snapshots strictly before the active interpolation bracket (keep at least 2)
    while (this.snaps.length > 2 && this.snaps[1]!.step <= this.renderStep) {
      this.snaps.shift()
    }
  }

  /** Pure read-only sample at the current `renderStep`. Never mutates buffer or clock state. */
  sample(): SampledPeerState | null {
    if (!this.initialized || this.snaps.length === 0) return null

    const first = this.snaps[0]!
    const latest = this.snaps[this.snaps.length - 1]!

    if (this.renderStep <= first.step) {
      return toSampledSnapshot(first, 0)
    }

    if (this.renderStep >= latest.step) {
      const dtSteps = Math.min(this.renderStep - latest.step, MAX_EXTRAP_STEPS)
      return toSampledSnapshot(latest, dtSteps)
    }

    // Find bracket [a, b] where a.step <= renderStep < b.step
    let a = first
    let b = latest
    for (let i = 0; i < this.snaps.length - 1; i++) {
      const cur = this.snaps[i]!
      const next = this.snaps[i + 1]!
      if (cur.step <= this.renderStep && this.renderStep <= next.step) {
        a = cur
        b = next
        break
      }
    }

    const span = b.step - a.step
    const t = span > 0 ? clamp((this.renderStep - a.step) / span, 0, 1) : 1

    const canInterpShip =
      a.lifeId === b.lifeId && a.status <= 0 && b.status <= 0 && isNear(a.pos, b.pos)

    if (!canInterpShip) {
      return toSampledSnapshot(b, 0)
    }

    const pos = lerpVec3(a.pos, b.pos, t)
    const canInterpSat =
      a.hasSat &&
      b.hasSat &&
      a.satId === b.satId &&
      !a.satExploding &&
      !b.satExploding &&
      isNear(a.satPos, b.satPos)
    const satPos = canInterpSat ? lerpVec3(a.satPos, b.satPos, t) : cloneVec3(b.satPos)

    const shots: SampledRemoteShot[] = b.shots.map((sb) => {
      if (sb.exploding) {
        return {
          shotId: sb.shotId,
          powered: sb.powered,
          exploding: true,
          lifeOrAge: sb.lifeOrAge,
          pos: cloneVec3(sb.pos),
          vel: cloneVec3(sb.vel)
        }
      }
      const sa = a.shots.find(
        (x) => x.shotId === sb.shotId && !x.exploding && isNear(x.pos, sb.pos, 4096)
      )
      return {
        shotId: sb.shotId,
        powered: sb.powered,
        exploding: false,
        lifeOrAge: sb.lifeOrAge,
        pos: sa ? lerpVec3(sa.pos, sb.pos, t) : cloneVec3(sb.pos),
        vel: cloneVec3(sb.vel)
      }
    })

    return {
      peerId: b.peerId,
      name: b.name,
      slot: b.slot,
      status: b.status,
      lifeId: b.lifeId,
      score: b.score,
      pos,
      vel: lerpVec3(a.vel, b.vel, t),
      oriA: a.ori,
      oriB: b.ori,
      oriT: t,
      hasSat: b.hasSat,
      satExploding: b.satExploding,
      satKind: b.satKind,
      satId: b.satId,
      satPos,
      shots
    }
  }
}

export class PeerInterpolationManager {
  private readonly stepMs: number
  private readonly buffers = new Map<string, PeerSnapshotBuffer>()

  constructor(stepMs = DEFAULT_STEP_MS) {
    this.stepMs = stepMs
  }

  pushSnapshot(peerId: string, name: string, msg: WireStateSnapshot, nowMs: number): boolean {
    let buf = this.buffers.get(peerId)
    if (!buf) {
      buf = new PeerSnapshotBuffer(this.stepMs)
      this.buffers.set(peerId, buf)
    }
    return buf.push(peerId, name, msg, nowMs)
  }

  advance(nowMs: number): void {
    for (const buf of this.buffers.values()) {
      buf.advance(nowMs)
    }
  }

  samplePeer(peerId: string): SampledPeerState | null {
    return this.buffers.get(peerId)?.sample() ?? null
  }

  removePeer(peerId: string): void {
    this.buffers.delete(peerId)
  }

  clear(): void {
    this.buffers.clear()
  }
}
