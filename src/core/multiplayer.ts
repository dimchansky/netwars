/**
 * Pure NetWars 2.06 multiplayer simulation core (zero browser/DOM/meshpost imports).
 * Sources: src/players.c, src/shots.c, src/satellite.c, src/control.c, ch08/ch18.
 */

import { shotHits } from './combat'
import {
  addScore,
  cloneOrientation,
  cloneVec3,
  identityOrientation,
  MSG_CLOAK_DESTROYED,
  MSG_SHIELDS_RESTORED,
  PLAYER_SHOT_COOLDOWN,
  PLAYER_SHOT_LIFE,
  RADAR_ZOOM_DEFAULT,
  RADAR_ZOOM_MAX,
  RADAR_ZOOM_MIN,
  SHIELD_MAX
} from './constants'
import {
  lvec3Add,
  lvec3ToVec3,
  orientationToQ14,
  q14ToOrientation,
  toInt16,
  vec3CrossQ14,
  vec3RotateQ14,
  vec3ToLvec3,
  vec3ToLvec3Shl
} from './math'
import { playerBump, shipStep, type MouseSteeringInput } from './player'
import { computeRadarBlip } from './radar'
import type { Rng } from './rng'
import type {
  FlashKind,
  FrameKeyMap,
  Orientation,
  PlayerShot,
  PlayerState,
  RadarBlipResult,
  SatelliteState,
  ShipKeyName,
  Vec3
} from './types'
import { computeBodyVisibility } from './visibility'
import { spawnSatellite } from './world'

export interface SpawnCorner {
  readonly pos: Vec3
  readonly ori: Orientation
}

/** Exact 4-slot spawn corners & headings (src/players.c L438-477). */
export const MP_SPAWN_CORNERS: readonly SpawnCorner[] = [
  // Slot 0: origin, facing -x
  { pos: [0, 0, 0], ori: { fwd: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] } },
  // Slot 1: z = 2048, facing +z
  { pos: [0, 0, 2048], ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] } },
  // Slot 2: x = z = 2048, facing +x
  { pos: [2048, 0, 2048], ori: { fwd: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] } },
  // Slot 3: x = 2048, facing -z
  { pos: [2048, 0, 0], ori: { fwd: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] } }
]

/** Paired radar colors by slot (src/net.c L121-157): slots 0-1 light green (10), slots 2-3 light blue (9). */
export const MP_SLOT_RADAR_COLORS: readonly number[] = [10, 10, 9, 9]

export interface MpPlayerShot extends PlayerShot {
  shotId: number
}

export interface RemoteShotState {
  shotId: number
  pos: Vec3
  vel: Vec3
  powered: boolean
  exploding: boolean
  lifeOrAge: number
}

export interface RemotePeerState {
  peerId: string
  slot: number
  name: string
  lifeId: number
  status: number // 0 alive, -1 cloaked, 1 killed, 2 away
  score: number
  pos: Vec3
  vel: Vec3
  ori: Orientation
  exploding: boolean
  explosionAge: number
  hasSeenState: boolean
  lastKilledLifeId: number
  satellite: {
    kind: number
    satId: number
    exploding: boolean
    pos: Vec3
    ori: Orientation
    displayExponent: number
  } | null
  shots: RemoteShotState[]
}

export interface OutgoingHitEvent {
  victimPeerId: string
  victimSlot: number
  victimLifeId: number
  powered: boolean
}

export interface OutgoingSatEvent {
  ownerPeerId: string
  ownerSlot: number
  satId: number
  action: 'collected' | 'shot'
}

export interface IncomingHitEvent {
  senderPeerId: string
  senderName: string
  eventSeq: number
  victimPeerId: string
  victimSlot: number
  victimLifeId: number
  powered: boolean
}

export interface IncomingSatEvent {
  senderPeerId: string
  eventSeq: number
  ownerPeerId: string
  ownerSlot: number
  satId: number
  action: 'collected' | 'shot'
}

export interface MultiplayerWorldState {
  myPeerId: string
  mySlot: number // 0..3 (or -1 if spectator)
  spectator: boolean
  away: boolean
  name: string
  lifeId: number
  step: number
  frame: number
  player: PlayerState
  killerName: string | null
  playerShots: (MpPlayerShot | null)[]
  nextShotId: number
  satellite: (SatelliteState & { satId: number }) | null
  nextSatId: number
  satelliteCounter: number
  messageTimer: number
  activeMessage: string | null
  lastFlash: FlashKind
  peers: (RemotePeerState | null)[] // indexed by slot 0..3
  seenEvents: Record<string, number[]> // senderPeerId -> recent eventSeqs
  collectedPeerSats: Record<string, number[]> // ownerPeerId -> recent satIds
}

export function createMultiplayerWorld(
  myPeerId: string,
  slot: number,
  spectator: boolean,
  name: string
): MultiplayerWorldState {
  const corner = spectator
    ? { pos: [0, 0, 0] as Vec3, ori: identityOrientation() }
    : MP_SPAWN_CORNERS[slot & 3]!
  return {
    myPeerId,
    mySlot: spectator ? -1 : slot & 3,
    spectator,
    away: false,
    name: name.trim().slice(0, 16) || 'Pilot',
    lifeId: 1,
    step: 0,
    frame: 0,
    player: {
      pos: cloneVec3(corner.pos),
      vel: [0, 0, 0],
      ori: cloneOrientation(corner.ori),
      pitchRate: 0,
      yawRate: 0,
      rollRate: 0,
      throttle: 0,
      extraThrust: 0,
      tumble: 0,
      tumbleRates: [0, 0, 0],
      shields: SHIELD_MAX,
      missiles: 0,
      firePower: 0,
      fireCooldown: 0,
      bumpImmunity: 0,
      deathCountdown: 0,
      score: 0,
      radarZoom: RADAR_ZOOM_DEFAULT,
      slot: spectator ? -1 : slot & 3,
      cloakTime: 0,
      cloakOn: false,
      spectator,
      killer: null,
      statusOut: 0
    },
    killerName: null,
    playerShots: Array.from({ length: 8 }, () => null),
    nextShotId: 1,
    satellite: null,
    nextSatId: 1,
    satelliteCounter: 0,
    messageTimer: 0,
    activeMessage: null,
    lastFlash: null,
    peers: [null, null, null, null],
    seenEvents: {},
    collectedPeerSats: {}
  }
}

export function respawnMultiplayerPlayer(st: MultiplayerWorldState): void {
  if (st.spectator || st.mySlot < 0) return
  const corner = MP_SPAWN_CORNERS[st.mySlot & 3]!
  st.lifeId = (st.lifeId + 1) & 0xffff || 1
  st.player.pos = cloneVec3(corner.pos)
  st.player.vel = [0, 0, 0]
  st.player.ori = cloneOrientation(corner.ori)
  st.player.pitchRate = 0
  st.player.yawRate = 0
  st.player.rollRate = 0
  st.player.throttle = 0
  st.player.shields = SHIELD_MAX
  st.player.extraThrust = 0
  st.player.firePower = 0
  st.player.fireCooldown = 0
  st.player.bumpImmunity = 0
  st.player.tumble = 0
  st.player.tumbleRates = [0, 0, 0]
  st.player.deathCountdown = 0
  st.player.cloakTime = 0
  st.player.cloakOn = false
  st.player.statusOut = 0
  st.killerName = null
  st.activeMessage = null
  st.messageTimer = 0
  st.lastFlash = null
}

/** Clear all world state associated with a permanently departed remote peer. */
export function removePeerFromWorld(st: MultiplayerWorldState, peerId: string): void {
  for (let slot = 0; slot < 4; slot++) {
    if (st.peers[slot]?.peerId === peerId) {
      st.peers[slot] = null
    }
  }
  delete st.seenEvents[`hit:${peerId}`]
  delete st.seenEvents[`sat:${peerId}`]
  delete st.collectedPeerSats[peerId]
}

/** Clear a remote peer from a specific slot and reset its collected-satellite history on tenure change. */
export function clearPeerSlotInWorld(
  st: MultiplayerWorldState,
  peerId: string,
  slot: number
): void {
  if (slot >= 0 && slot < 4 && st.peers[slot]?.peerId === peerId) {
    st.peers[slot] = null
  }
  delete st.collectedPeerSats[peerId]
}

/** Synchronize local away/hidden state and satellite clearing on the simulation tick boundary. */
export function setMultiplayerAway(
  st: MultiplayerWorldState,
  away: boolean,
  clearSat = false
): void {
  if (clearSat) {
    st.satellite = null
  }
  if (st.away !== away) {
    st.away = away
    if (away) {
      st.satellite = null
      st.player.statusOut = 2
    } else {
      st.player.statusOut = st.player.shields > 0 ? 0 : 1
    }
  }
}

/** Remove any remote peer slot whose holder is no longer an active compatible player in that slot. */
export function pruneStaleWorldPeers(
  st: MultiplayerWorldState,
  isSlotValid: (peerId: string, slot: number) => boolean
): void {
  for (let slot = 0; slot < 4; slot++) {
    const existing = st.peers[slot]
    if (existing && !isSlotValid(existing.peerId, slot)) {
      st.peers[slot] = null
    }
  }
}

function recordSeen(map: Record<string, number[]>, key: string, value: number): boolean {
  let list = map[key]
  if (!list) {
    list = []
    map[key] = list
  }
  if (list.includes(value)) return false
  list.push(value)
  if (list.length > 128) list.shift()
  return true
}

function applyMpPickup(
  st: MultiplayerWorldState,
  kind: number,
  sounds: number[],
  setMessage: (text: string, timer: number) => void
): void {
  st.player.shields = SHIELD_MAX
  setMessage(MSG_SHIELDS_RESTORED, 0x20)
  switch (kind) {
    case 2:
      st.player.cloakTime = 0x200
      st.player.cloakOn = false
      break
    case 3:
      st.player.extraThrust = 0x400
      break
    case 4:
      st.player.firePower = 0x40
      break
  }
  sounds.push(2)
}

export interface MpStepOutput {
  sounds: number[]
  preStepShields: number
  flash: FlashKind
  outgoingHits: OutgoingHitEvent[]
  outgoingSats: OutgoingSatEvent[]
}

/**
 * Advance one multiplayer simulation step in-place on `st`.
 * Applies incoming reliable HIT/SAT events, updates player, shots, peer collisions/explosions,
 * remote shot extrapolation, and satellites.
 */
export function stepMultiplayer(
  st: MultiplayerWorldState,
  keys: FrameKeyMap,
  rng: Rng,
  incomingHits: readonly IncomingHitEvent[],
  incomingSats: readonly IncomingSatEvent[],
  mouse?: MouseSteeringInput
): MpStepOutput {
  const preStepShields = st.player.shields
  const sounds: number[] = []
  let flash: FlashKind = null
  const outgoingHits: OutgoingHitEvent[] = []
  const outgoingSats: OutgoingSatEvent[] = []

  const setMessage = (text: string, timer: number): void => {
    st.activeMessage = text
    st.messageTimer = timer
  }

  st.step = (st.step + 1) >>> 0
  st.frame = toInt16(st.frame + 1)
  if (st.player.bumpImmunity > 0) st.player.bumpImmunity -= 1
  if (st.player.tumble > 0) st.player.tumble -= 1

  // 1. Apply incoming reliable HIT events (deduplicated, victimPeerId + lifeId guarded)
  for (const hit of incomingHits) {
    if (!recordSeen(st.seenEvents, `hit:${hit.senderPeerId}`, hit.eventSeq)) continue
    if (st.spectator || st.away || st.player.shields <= 0) continue
    if (
      hit.victimPeerId !== st.myPeerId ||
      hit.victimSlot !== st.mySlot ||
      hit.victimLifeId !== st.lifeId
    ) {
      continue
    }
    sounds.push(1)
    if (hit.powered) {
      st.player.shields -= 2
      flash = 'powered'
    } else {
      st.player.shields -= 1
      flash = 'hit'
    }
    if (st.player.shields <= 0) {
      st.player.shields = 0
      st.player.statusOut = 1
      st.killerName = hit.senderName
      st.player.deathCountdown = 0x40
    }
    if ((st.player.cloakTime ?? 0) > 0) {
      st.player.cloakTime = 0
      st.player.cloakOn = false
      setMessage(MSG_CLOAK_DESTROYED, 0x30)
    }
  }

  // 2. Apply incoming reliable SAT events for our own satellite
  for (const ev of incomingSats) {
    if (!recordSeen(st.seenEvents, `sat:${ev.senderPeerId}`, ev.eventSeq)) continue
    if (
      st.satellite &&
      !st.satellite.exploding &&
      ev.ownerPeerId === st.myPeerId &&
      ev.ownerSlot === st.mySlot &&
      ev.satId === st.satellite.satId
    ) {
      if (ev.action === 'shot') {
        st.satellite.exploding = true
        st.satellite.displayExponent = 0
      } else {
        st.satellite = null
      }
    }
  }

  // 3. Player update (steering, radar zoom, fire, cloak, velocity, position)
  const heldShipKeys = new Set<ShipKeyName>()
  for (const k of ['up', 'down', 'left', 'right', 'shift', 'ctrl'] as const) {
    if (keys[k] === 'held') heldShipKeys.add(k)
  }
  if (keys.zoom_in !== undefined && st.player.radarZoom < RADAR_ZOOM_MAX) st.player.radarZoom += 1
  if (keys.zoom_out !== undefined && st.player.radarZoom > RADAR_ZOOM_MIN) st.player.radarZoom -= 1

  const nextShip = shipStep(st.player, heldShipKeys, mouse)
  const rotatedOri = nextShip.ori
  const preMovePos = cloneVec3(st.player.pos)
  const preMoveVel = cloneVec3(st.player.vel)

  if (st.player.shields > 0) {
    if (!st.spectator) {
      // Guns (suppressed while actively cloaked)
      if (keys.fire !== undefined) {
        if (st.player.fireCooldown === 0) {
          const cloakedNow = Boolean(st.player.cloakOn && (st.player.cloakTime ?? 0) > 0)
          if (!cloakedNow) {
            const freeSlot = st.playerShots.findIndex((s) => s === null)
            if (freeSlot !== -1) {
              const camQ14 = orientationToQ14(rotatedOri)
              const posOff = vec3ToLvec3Shl(camQ14.up, 8)
              const shotPos = lvec3ToVec3(lvec3Add(posOff, vec3ToLvec3(preMovePos)))
              const velOff = vec3ToLvec3Shl(camQ14.fwd, 12)
              const shotVel = lvec3ToVec3(lvec3Add(vec3ToLvec3(preMoveVel), velOff))
              let powered = false
              if (st.player.firePower > 0) {
                st.player.firePower -= 1
                powered = true
              }
              const shotId = st.nextShotId
              st.nextShotId = (st.nextShotId + 1) & 0xffff || 1
              st.playerShots[freeSlot] = {
                shotId,
                pos: shotPos,
                vel: shotVel,
                ori: cloneOrientation(rotatedOri),
                life: PLAYER_SHOT_LIFE,
                powered
              }
              sounds.push(5)
            }
          }
          st.player.fireCooldown = PLAYER_SHOT_COOLDOWN
        } else {
          st.player.fireCooldown -= 1
        }
      }
      if (keys.fire !== 'held') {
        st.player.fireCooldown = 0
      }

      // Cloak toggle (Enter / F / Right-Click)
      if (keys.missile !== undefined) {
        st.player.cloakOn = !st.player.cloakOn
      }
      if ((st.player.cloakTime ?? 0) > 0 && st.player.cloakOn) {
        st.player.cloakTime = (st.player.cloakTime ?? 0) - 1
        st.player.statusOut = st.away ? 2 : -1
      } else {
        st.player.statusOut = st.away ? 2 : 0
      }
    }
  } else {
    st.player.statusOut = st.away ? 2 : 1
  }

  st.player.pos = nextShip.pos
  st.player.vel = nextShip.vel
  st.player.ori = nextShip.ori
  st.player.pitchRate = nextShip.pitchRate
  st.player.yawRate = nextShip.yawRate
  st.player.rollRate = nextShip.rollRate
  st.player.throttle = nextShip.throttle
  st.player.extraThrust = nextShip.extraThrust
  st.player.tumbleRates = nextShip.tumbleRates

  // 4. Player shots update (shooter-decides hits on peer ships, peer satellites, own satellite)
  if (!st.spectator) {
    for (let i = 0; i < 8; i++) {
      const s = st.playerShots[i]
      if (!s) continue

      if (s.explosion !== undefined) {
        s.explosion += 1
        if (s.explosion >= 0) st.playerShots[i] = null
        continue
      }

      const life = s.life ?? 0
      if (life === 0) {
        st.playerShots[i] = null
        continue
      }

      s.life = life - 1
      s.pos = lvec3ToVec3(lvec3Add(vec3ToLvec3(s.vel), vec3ToLvec3(s.pos)))

      // Test against present non-exploding peer ships (cloaked peers can still be hit)
      for (let slot = 0; slot < 4; slot++) {
        const peer = st.peers[slot]
        if (!peer || peer.peerId === st.myPeerId) continue
        if (peer.exploding || peer.status === 1 || peer.status === 2) continue
        if (shotHits(s.pos, s.ori, peer.pos, 1)) {
          outgoingHits.push({
            victimPeerId: peer.peerId,
            victimSlot: peer.slot,
            victimLifeId: peer.lifeId,
            powered: Boolean(s.powered)
          })
          st.playerShots[i] = { ...s, explosion: -8 }
          st.player.score = addScore(st.player.score, 50)
          break
        }
      }

      // Peer satellites (in MP, continues testing satellites per shots.c L159-167)
      for (let slot = 0; slot < 4; slot++) {
        const peer = st.peers[slot]
        if (!peer || peer.peerId === st.myPeerId || !peer.satellite || peer.satellite.exploding) {
          continue
        }
        if (shotHits(s.pos, s.ori, peer.satellite.pos, 0)) {
          st.playerShots[i] = { ...s, explosion: -8 }
          outgoingSats.push({
            ownerPeerId: peer.peerId,
            ownerSlot: peer.slot,
            satId: peer.satellite.satId,
            action: 'shot'
          })
          sounds.push(0)
        }
      }

      // Own satellite (shots.c L229-234)
      if (st.satellite && !st.satellite.exploding && shotHits(s.pos, s.ori, st.satellite.pos, 0)) {
        st.satellite.exploding = true
        st.satellite.displayExponent = 0
        sounds.push(0)
        st.playerShots[i] = { ...s, explosion: -8 }
        continue
      }

      if (st.playerShots[i] === s && s.life === 0 && !s.powered) {
        st.playerShots[i] = null
      }
    }
  }

  // 5. Remote peers: explosions, local ship-to-ship collisions, and remote shot extrapolation
  for (let slot = 0; slot < 4; slot++) {
    const peer = st.peers[slot]
    if (!peer || peer.peerId === st.myPeerId) continue

    if (peer.exploding) {
      if (peer.explosionAge === 3) {
        setMessage(`${peer.name} has been killed`, 0x40)
        sounds.push(0)
      }
      peer.explosionAge += 1
      if (peer.explosionAge > 0x40) {
        peer.exploding = false
        peer.explosionAge = 0
      }
    } else if (peer.status === 0 || peer.status === -1) {
      const vis = computeBodyVisibility(
        st.player.pos,
        st.player.ori,
        peer.pos,
        1,
        st.player.bumpImmunity
      )
      if (vis.touching && st.player.shields > 0 && !st.spectator && !st.away) {
        st.player.shields -= 1
        if (st.player.shields <= 0) {
          st.player.shields = 0
          st.player.statusOut = 1
          st.killerName = peer.name
          st.player.deathCountdown = 0x40
        } else {
          const bump = playerBump(rng, st.mySlot)
          st.player.bumpImmunity = bump.bumpImmunity
          st.player.tumble = bump.tumble
          st.player.tumbleRates = bump.tumbleRates
          st.player.vel = bump.playerVel
          flash = bump.flash
          setMessage(bump.message, bump.messageTimer)
        }
      }
    }

    // Extrapolate remote shots smoothly between STATE packets
    for (const rs of peer.shots) {
      if (!rs.exploding) {
        rs.pos = [rs.pos[0] + rs.vel[0], rs.pos[1] + rs.vel[1], rs.pos[2] + rs.vel[2]]
      }
    }
  }

  // 6. Own satellite spawn & update
  if ((st.frame & 0x7f) === 0 && !st.spectator && !st.away) {
    const res = spawnSatellite(st.satelliteCounter, rng, st.satellite !== null)
    st.satelliteCounter = res.counter
    if (res.satellite) {
      const satId = st.nextSatId
      st.nextSatId = (st.nextSatId + 1) & 0xffff || 1
      st.satellite = {
        kind: res.satellite.kind,
        satId,
        exploding: false,
        pos: res.satellite.pos,
        ori: identityOrientation(),
        displayExponent: 0
      }
    }
  }

  if (st.satellite) {
    const sat = st.satellite
    if (!sat.exploding) {
      const q = orientationToQ14(sat.ori)
      const nextFwd = vec3RotateQ14(q.fwd, q.right, 0x20)
      const nextRight = vec3CrossQ14(q.up, nextFwd)
      sat.ori = q14ToOrientation({ fwd: nextFwd, right: nextRight, up: q.up })

      const vis = computeBodyVisibility(
        st.player.pos,
        st.player.ori,
        sat.pos,
        0,
        st.player.bumpImmunity
      )
      sat.displayExponent = vis.displayExponent
      if (vis.touching && !st.spectator && !st.away && st.player.shields > 0) {
        applyMpPickup(st, sat.kind, sounds, setMessage)
        st.satellite = null
      }
    } else {
      sat.displayExponent += 1
      if (sat.displayExponent > 0x40) {
        st.satellite = null
      }
    }
  }

  // 7. Peer satellites spin & collection (deduplicated per (ownerPeerId, satId))
  for (let slot = 0; slot < 4; slot++) {
    const peer = st.peers[slot]
    if (!peer || peer.peerId === st.myPeerId || !peer.satellite) continue
    const ps = peer.satellite
    if (!ps.exploding) {
      const q = orientationToQ14(ps.ori)
      const nextFwd = vec3RotateQ14(q.fwd, q.up, 0x20)
      const nextUp = vec3CrossQ14(nextFwd, q.right)
      ps.ori = q14ToOrientation({ fwd: nextFwd, right: q.right, up: nextUp })

      const vis = computeBodyVisibility(
        st.player.pos,
        st.player.ori,
        ps.pos,
        0,
        st.player.bumpImmunity
      )
      ps.displayExponent = vis.displayExponent
      if (vis.touching && !st.spectator && !st.away && st.player.shields > 0) {
        if (recordSeen(st.collectedPeerSats, peer.peerId, ps.satId)) {
          applyMpPickup(st, ps.kind, sounds, setMessage)
          outgoingSats.push({
            ownerPeerId: peer.peerId,
            ownerSlot: peer.slot,
            satId: ps.satId,
            action: 'collected'
          })
        }
      }
    } else {
      ps.displayExponent += 1
    }
  }

  // 8. End-of-frame timers & death countdown
  if (st.player.shields > 0) {
    if (st.messageTimer > 0) {
      st.messageTimer -= 1
      if (st.messageTimer <= 0) st.activeMessage = null
    }
  } else {
    if (st.player.deathCountdown > 0) {
      st.player.deathCountdown -= 1
    }
  }

  st.lastFlash = flash
  return { sounds, preStepShields, flash, outgoingHits, outgoingSats }
}

/**
 * Apply an incoming unreliable STATE snapshot from a remote peer into `st.peers[slot]`.
 * Triggers peer-killed explosion at most once per (peerId, lifeId), never on first STATE.
 */
export function applyRemotePeerSnapshot(
  st: MultiplayerWorldState,
  peerId: string,
  name: string,
  snap: {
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
    shots: RemoteShotState[]
  }
): void {
  if (snap.slot < 0 || snap.slot > 3) return
  const existing = st.peers[snap.slot]
  const samePeer = existing !== null && existing !== undefined && existing.peerId === peerId

  let exploding = samePeer ? existing.exploding : false
  let explosionAge = samePeer ? existing.explosionAge : 0
  let lastKilledLifeId = samePeer ? existing.lastKilledLifeId : 0

  if (samePeer && existing.hasSeenState) {
    if (snap.status === 1 && !exploding && lastKilledLifeId !== snap.lifeId) {
      exploding = true
      explosionAge = 3
      lastKilledLifeId = snap.lifeId
    } else if (snap.status <= 0 && snap.lifeId !== existing.lifeId) {
      exploding = false
      explosionAge = 0
    }
  } else if (snap.status === 1) {
    // First STATE received already dead: mark lifeId killed without triggering explosion
    lastKilledLifeId = snap.lifeId
  }

  let satellite: RemotePeerState['satellite'] = null
  if (snap.hasSat && snap.satKind > 0) {
    const prevSat = samePeer ? existing.satellite : null
    const keepOri = prevSat && prevSat.satId === snap.satId ? prevSat.ori : identityOrientation()
    const keepExp =
      prevSat && prevSat.satId === snap.satId && prevSat.exploding ? prevSat.displayExponent : 0
    satellite = {
      kind: snap.satKind,
      satId: snap.satId,
      exploding: snap.satExploding,
      pos: cloneVec3(snap.satPos),
      ori: cloneOrientation(keepOri),
      displayExponent: keepExp
    }
  }

  st.peers[snap.slot] = {
    peerId,
    slot: snap.slot,
    name: name || (samePeer ? existing.name : `P${snap.slot + 1}`),
    lifeId: snap.lifeId,
    status: snap.status,
    score: snap.score,
    pos: cloneVec3(snap.pos),
    vel: cloneVec3(snap.vel),
    ori: cloneOrientation(snap.ori),
    exploding,
    explosionAge,
    hasSeenState: true,
    lastKilledLifeId,
    satellite,
    shots: snap.shots.map((rs) => ({
      ...rs,
      pos: cloneVec3(rs.pos),
      vel: cloneVec3(rs.vel)
    }))
  }
}

export interface MpRadarBlip {
  kind: 'peer' | 'satellite'
  slot: number
  peerId?: string
  colorIdx: number
  blip: RadarBlipResult
}

/**
 * Pure multiplayer radar blip list used by CockpitHud.drawMpRadar.
 * Cloaked peers (status === -1) remain visible on radar per ch12-quirks.html;
 * dead (status === 1), away (status === 2), and exploding peers are excluded.
 */
export function computeMultiplayerRadarBlips(
  state: MultiplayerWorldState,
  satelliteColorIdx = 15
): MpRadarBlip[] {
  const out: MpRadarBlip[] = []
  const zoom = state.player.radarZoom

  for (let slot = 0; slot < 4; slot++) {
    const peer = state.peers[slot]
    if (!peer || peer.peerId === state.myPeerId) continue
    if (!peer.exploding && (peer.status === 0 || peer.status === -1)) {
      const blip = computeRadarBlip(state.player.pos, state.player.ori, peer.pos, 'alien', zoom)
      if (blip) {
        out.push({
          kind: 'peer',
          slot,
          peerId: peer.peerId,
          colorIdx: MP_SLOT_RADAR_COLORS[slot] ?? 10,
          blip
        })
      }
    }
    if (peer.satellite && !peer.satellite.exploding) {
      const blip = computeRadarBlip(
        state.player.pos,
        state.player.ori,
        peer.satellite.pos,
        'satellite',
        zoom
      )
      if (blip) {
        out.push({ kind: 'satellite', slot, colorIdx: satelliteColorIdx, blip })
      }
    }
  }

  if (state.satellite && !state.satellite.exploding) {
    const blip = computeRadarBlip(
      state.player.pos,
      state.player.ori,
      state.satellite.pos,
      'satellite',
      zoom
    )
    if (blip) {
      out.push({ kind: 'satellite', slot: state.mySlot, colorIdx: satelliteColorIdx, blip })
    }
  }

  return out
}
