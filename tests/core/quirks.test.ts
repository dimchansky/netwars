/**
 * Regression suite locking in the authentic combat & physics quirks of NetWars 2.06
 * documented in `netwars-reconstruction/docs/how-netwars-works/ch12-quirks.html`.
 *
 * These behaviors are intentionally preserved because they define how NetWars 2.06 fights feel.
 */

import { describe, expect, it } from 'vitest'
import { SinglePlayerCampaign } from '../../src/app/campaign'
import { computeMissileLock } from '../../src/core/combat'
import { addScore, identityOrientation, SHIELD_MAX } from '../../src/core/constants'
import {
  computeMultiplayerRadarBlips,
  createMultiplayerWorld,
  stepMultiplayer
} from '../../src/core/multiplayer'
import { BorlandLcgRng } from '../../src/core/rng'
import { stepSinglePlayer } from '../../src/core/step'
import type { AlienState, Orientation, PodState, SinglePlayerWorldState } from '../../src/core/types'

function makeBaseWorld(): SinglePlayerWorldState {
  return {
    player: {
      pos: [0, 0, 0],
      vel: [0, 0, 0],
      ori: identityOrientation(),
      pitchRate: 0,
      yawRate: 0,
      rollRate: 0,
      throttle: 0,
      extraThrust: 0,
      tumble: 0,
      tumbleRates: [0, 0, 0],
      shields: SHIELD_MAX,
      missiles: 8,
      firePower: 0,
      fireCooldown: 0,
      bumpImmunity: 0,
      deathCountdown: 0,
      score: 0,
      radarZoom: -1
    },
    aliens: Array.from({ length: 8 }, () => null),
    pods: Array.from({ length: 6 }, () => null),
    enemyMissiles: Array.from({ length: 8 }, () => null),
    playerMissiles: Array.from({ length: 8 }, () => null),
    playerShots: Array.from({ length: 8 }, () => null),
    alienShots: Array.from({ length: 8 }, () => null),
    satellite: null,
    frame: 1,
    aliensLeft: 1,
    podsLeft: 1,
    alienMax: 1,
    alienCounts: [1, 0, 0, 0],
    pirateMaxSpeed: 64,
    spawnDir: 0,
    spawnTypeRot: 0,
    satelliteCounter: 1,
    haveTarget: false,
    messageTimer: 0,
    explosionParticles: 38,
    freeAlienOri: Array.from({ length: 8 }, () => null)
  }
}

function makeAlien(overrides: Partial<AlienState>): AlienState {
  return {
    kind: 'guardian',
    state: 'turret',
    pos: [0, 0, 1000],
    ori: identityOrientation(),
    speed: 0,
    maxSpeed: 0,
    accel: 0,
    maxTurn: 0x10,
    pitchRate: 0,
    yawRate: 0,
    rollRate: 0,
    hitPoints: 2,
    displayExponent: 0,
    targeted: false,
    target: null,
    mutantModel: false,
    ...overrides
  }
}

function makePod(overrides: Partial<PodState>): PodState {
  return {
    state: 'idle',
    pos: [0, 0, 0],
    ori: identityOrientation(),
    home: [0, 0, 0],
    speed: 0,
    maxTurn: 0x20,
    pitchRate: 0,
    yawRate: 0,
    rollRate: 0,
    displayExponent: 0,
    claimedBy: null,
    ...overrides
  }
}

describe('NetWars 2.06 authentic combat & physics quirks (ch12-quirks.html)', () => {
  it('alien lasers move 1024/frame vs 512-deep slab and jump straight through a centered player at z=1536', () => {
    const rng = new BorlandLcgRng(1)
    let st = makeBaseWorld()
    st.player.pos = [0, 0, 1536]
    // Shot starts at z=0 moving +1024/frame along +Z: steps 0 -> 1024 -> 2048 (skipping [1280..1792])
    st.alienShots[0] = {
      pos: [0, 0, 0],
      ori: identityOrientation(),
      life: 10
    }

    for (let f = 0; f < 4; f++) {
      st = stepSinglePlayer(st, {}, rng).state
    }
    expect(st.player.shields).toBe(SHIELD_MAX)

    // Contrast: player at z=1024 IS struck on frame 1
    let stHit = makeBaseWorld()
    stHit.player.pos = [0, 0, 1024]
    stHit.alienShots[0] = {
      pos: [0, 0, 0],
      ori: identityOrientation(),
      life: 10
    }
    stHit = stepSinglePlayer(stHit, {}, rng).state
    expect(stHit.player.shields).toBe(SHIELD_MAX - 1)
  })

  it('aliens cannot hit player from point-blank because shot moves 1024 units before its first hit test', () => {
    const rng = new BorlandLcgRng(2)
    // z=200 WOULD hit if tested before moving (200 < 256), and z=600 is in the 512-768 point-blank zone
    for (const z of [200, 600]) {
      let st = makeBaseWorld()
      st.player.pos = [0, 0, z]
      st.alienShots[0] = {
        pos: [0, 0, 0],
        ori: identityOrientation(),
        life: 10
      }
      for (let f = 0; f < 3; f++) {
        st = stepSinglePlayer(st, {}, rng).state
      }
      expect(st.player.shields).toBe(SHIELD_MAX)
    }
  })

  it('player laser has a ~512-unit blind spot straight ahead AND tunnels over targets at high throttle', () => {
    const rng = new BorlandLcgRng(3)
    // Blind spot: alien at z=400 straight ahead cannot be hit
    let stBlind = makeBaseWorld()
    stBlind.aliens[0] = makeAlien({ kind: 'guardian', state: 'turret', pos: [0, 0, 400], hitPoints: 2 })
    stBlind = stepSinglePlayer(stBlind, { fire: 'tapped' }, rng).state
    stBlind = stepSinglePlayer(stBlind, {}, rng).state
    expect(stBlind.aliens[0]?.state).toBe('turret')
    expect(stBlind.aliens[0]?.hitPoints).toBe(2)

    // High-speed tunnelling: player moving at vel=[0,0,288] fires a shot moving 1312/frame along +Z.
    // Frame 1: shot at z=1312 (hits [800..1824]); Frame 2: z=2624 (hits [2112..3136]).
    // Alien sitting in the gap at z=1968 is completely skipped!
    let stTunnel = makeBaseWorld()
    stTunnel.player.vel = [0, 0, 288]
    stTunnel.player.throttle = 144
    stTunnel.aliens[0] = makeAlien({
      kind: 'guardian',
      state: 'turret',
      pos: [0, 0, 1968],
      hitPoints: 2
    })
    stTunnel = stepSinglePlayer(stTunnel, { fire: 'tapped' }, rng).state
    for (let f = 0; f < 4; f++) {
      stTunnel = stepSinglePlayer(stTunnel, {}, rng).state
    }
    expect(stTunnel.aliens[0]?.state).toBe('turret')
    expect(stTunnel.aliens[0]?.hitPoints).toBe(2)
  })

  it('missile lock uses a fixed ±384 beam (works off-screen) and homes on first locked slot, not nearest', () => {
    const ori = identityOrientation()
    // Alien at x=300, z=100 is >71 degrees off-axis (outside 49 deg FOV) yet within ±384 beam
    const lock = computeMissileLock(
      [0, 0, 0],
      ori,
      [
        { kind: 'fighter', pos: [0, 0, 4000], exploding: false }, // slot 0: farther
        { kind: 'fighter', pos: [300, 0, 100], exploding: false } // slot 1: much nearer & off-screen
      ],
      4,
      [false, false, false, false]
    )
    expect(lock.haveTarget).toBe(true)
    expect(lock.targeted.slice(0, 2)).toEqual([true, true])

    // Launching a missile picks slot 0 (first locked), not slot 1 (nearest)
    const rng = new BorlandLcgRng(4)
    const st = makeBaseWorld()
    st.haveTarget = true
    st.aliensLeft = 2
    st.aliens[0] = makeAlien({
      kind: 'fighter',
      state: 'turret',
      pos: [0, 0, 4000],
      hitPoints: 1,
      targeted: true
    })
    st.aliens[1] = makeAlien({
      kind: 'fighter',
      state: 'turret',
      pos: [300, 0, 100],
      hitPoints: 1,
      targeted: true
    })

    const res = stepSinglePlayer(st, { missile: 'tapped' }, rng)
    expect(res.state.playerMissiles[0]?.target).toBe(0)
  })

  it('tapping fire shoots faster than holding (8 shots in 8 frames vs 3 shots when held)', () => {
    const rngHold = new BorlandLcgRng(5)
    let stHold = makeBaseWorld()
    for (let f = 0; f < 8; f++) {
      stHold = stepSinglePlayer(stHold, { fire: 'held' }, rngHold).state
    }
    const heldCount = stHold.playerShots.filter((s) => s !== null).length

    const rngTap = new BorlandLcgRng(5)
    let stTap = makeBaseWorld()
    for (let f = 0; f < 8; f++) {
      stTap = stepSinglePlayer(stTap, { fire: 'tapped' }, rngTap).state
    }
    const tappedCount = stTap.playerShots.filter((s) => s !== null).length

    expect(heldCount).toBe(3)
    expect(tappedCount).toBe(8)
  })

  it('fire-power damage follows current stock, not the shot flag (both directions)', () => {
    const rng = new BorlandLcgRng(6)
    // Plain shot already in flight deals 2 damage when player currently has firePower > 0
    const stBoosted = makeBaseWorld()
    stBoosted.player.firePower = 5
    stBoosted.playerShots[0] = {
      pos: [0, 0, 1000],
      vel: [0, 0, 1024],
      ori: identityOrientation(),
      life: 20,
      powered: false
    }
    stBoosted.aliens[0] = makeAlien({
      kind: 'guardian',
      state: 'turret',
      pos: [0, 0, 2024],
      hitPoints: 2
    })
    expect(stepSinglePlayer(stBoosted, {}, rng).state.aliens[0]?.state).toBe('exploding')

    // Converse: powered shot already in flight deals only 1 damage once firePower hits 0
    const stDepleted = makeBaseWorld()
    stDepleted.player.firePower = 0
    stDepleted.playerShots[0] = {
      pos: [0, 0, 1000],
      vel: [0, 0, 1024],
      ori: identityOrientation(),
      life: 20,
      powered: true
    }
    stDepleted.aliens[0] = makeAlien({
      kind: 'guardian',
      state: 'turret',
      pos: [0, 0, 2024],
      hitPoints: 2
    })
    const resDepleted = stepSinglePlayer(stDepleted, {}, rng)
    expect(resDepleted.state.aliens[0]?.state).toBe('turret')
    expect(resDepleted.state.aliens[0]?.hitPoints).toBe(1)
  })

  it('escaped Pirate is measured from the player (> 32,768), NOT world origin, and counts as destroyed', () => {
    const rng = new BorlandLcgRng(7)
    const makeEscapeWorld = (playerZ: number): SinglePlayerWorldState => {
      const st = makeBaseWorld()
      st.player.pos = [0, 0, playerZ]
      st.aliensLeft = 2
      st.podsLeft = 2
      st.pods[0] = makePod({ state: 'towed', pos: [0, 0, 34000], claimedBy: 0 })
      st.aliens[0] = makeAlien({
        kind: 'pirate',
        state: 'escape',
        pos: [0, 0, 34000],
        speed: 64,
        maxSpeed: 64,
        accel: 8,
        maxTurn: 0x20,
        hitPoints: 1,
        target: 0
      })
      return st
    }

    // (a) Pirate at z=34000 (>32768 from origin) while player chases at z=30000 (4000 away) -> does NOT escape
    let stChased = makeEscapeWorld(30000)
    stChased = stepSinglePlayer(stChased, {}, rng).state
    stChased = stepSinglePlayer(stChased, {}, rng).state
    expect(stChased.aliens[0]).not.toBeNull()
    expect(stChased.pods[0]).not.toBeNull()
    expect(stChased.aliensLeft).toBe(2)

    // (b) Same Pirate at z=34000 with player at z=0 (>32768 from player) -> escapes and decrements aliensLeft & podsLeft
    let stFar = makeEscapeWorld(0)
    stFar = stepSinglePlayer(stFar, {}, rng).state
    stFar = stepSinglePlayer(stFar, {}, rng).state
    expect(stFar.aliens[0]).toBeNull()
    expect(stFar.pods[0]).toBeNull()
    expect(stFar.aliensLeft).toBe(1)
    expect(stFar.podsLeft).toBe(1)
  })

  it('uses cube (Chebyshev) nearness (~1.7x farther on diagonals) and pushes rammed player along fixed +Z with 0 score', () => {
    const rng = new BorlandLcgRng(8)
    // Diagonal [200, 200, 200] has Euclidean dist ~346 (>256) but max-axis 200 (<256) -> collides!
    const stDiag = makeBaseWorld()
    stDiag.aliens[0] = makeAlien({ kind: 'pirate', state: 'attack', pos: [200, 200, 200], hitPoints: 1 })
    const resDiag = stepSinglePlayer(stDiag, {}, rng)
    expect(resDiag.state.aliens[0]?.state).toBe('exploding')
    expect(resDiag.state.player.score).toBe(0)
    expect(resDiag.state.player.shields).toBe(SHIELD_MAX - 1)
    expect(resDiag.state.player.vel).toEqual([0, 0, 64]) // fixed +Z push regardless of alien direction!

    // Axis-aligned [260, 0, 0] has smaller Euclidean dist (260 < 346) but max-axis 260 (>256) -> no collision!
    const stAxis = makeBaseWorld()
    stAxis.aliens[0] = makeAlien({ kind: 'pirate', state: 'attack', pos: [260, 0, 0], hitPoints: 1 })
    const resAxis = stepSinglePlayer(stAxis, {}, rng)
    expect(resAxis.state.aliens[0]?.state).not.toBe('exploding')
    expect(resAxis.state.player.shields).toBe(SHIELD_MAX)
  })

  it('never corrects sub-unit drift (< 1 unit/frame) when throttle is 0', () => {
    const rng = new BorlandLcgRng(9)
    let st = makeBaseWorld()
    st.player.throttle = 0
    st.player.vel = [0.5, 0, 0]
    for (let f = 0; f < 10; f++) {
      st = stepSinglePlayer(st, {}, rng).state
    }
    expect(st.player.vel[0]).toBeCloseTo(0.5, 5)
  })

  it('tests player shots against last frame alien positions (before aliens move this frame)', () => {
    const rng = new BorlandLcgRng(10)
    const st = makeBaseWorld()
    // Shot moves to z=2024 on step 4 (player_shots_update); lateral hitbox is ±192.
    // Alien starts at [180, 0, 2024] moving +X at speed 64/frame: on step 6 it would move to x=244
    // (outside ±192), yet because player_shots_update runs first it hits at x=180!
    st.playerShots[0] = {
      pos: [0, 0, 1000],
      vel: [0, 0, 1024],
      ori: identityOrientation(),
      life: 20,
      powered: false
    }
    st.aliens[0] = makeAlien({
      kind: 'fighter',
      state: 'travel',
      pos: [180, 0, 2024],
      ori: { fwd: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] },
      speed: 64,
      maxSpeed: 64,
      hitPoints: 1
    })

    const res = stepSinglePlayer(st, {}, rng)
    expect(res.state.aliens[0]?.state).toBe('exploding')
  })

  it('preserves dead alien orientation for newly spawned alien in the reused slot (and campaign initializes freeAlienOri)', () => {
    const campaign = new SinglePlayerCampaign(new BorlandLcgRng(11))
    campaign.startNewGame(1, false)
    expect(campaign.world?.freeAlienOri).toHaveLength(8)

    const rng = new BorlandLcgRng(11)
    let st = makeBaseWorld()
    st.aliensLeft = 2
    st.alienMax = 1
    st.alienCounts = [1, 0, 0, 0]
    const customOri: Orientation = {
      fwd: [0, 1, 0],
      right: [1, 0, 0],
      up: [0, 0, -1]
    }
    // Slot 0 finishes exploding this frame (displayExponent 0x40 -> 0x41 -> freed, recording customOri)
    st.aliens[0] = makeAlien({
      kind: 'pirate',
      state: 'exploding',
      ori: customOri,
      displayExponent: 0x40
    })

    // Frame 1: frees slot 0 and saves customOri into freeAlienOri[0]
    st = stepSinglePlayer(st, {}, rng).state
    expect(st.aliens[0]).toBeNull()
    expect(st.freeAlienOri?.[0]).toEqual(customOri)

    // Advance until slot 0 respawns -> new alien inherits customOri (fwd≈[0,1,0], up≈[0,0,-1],
    // distinct from identity fwd=[0,0,1], up=[0,1,0] even after its 1st-frame AI turn step)
    for (let f = 0; f < 130 && st.aliens[0] === null; f++) {
      st = stepSinglePlayer(st, {}, rng).state
    }
    expect(st.aliens[0]).not.toBeNull()
    expect(st.aliens[0]!.ori.fwd[1]).toBeGreaterThan(0.95)
    expect(st.aliens[0]!.ori.up[2]).toBeLessThan(-0.95)
  })

  it('wraps score at 1,000,000 and aliens (shots & rams) ignore a dead ship (shields === 0)', () => {
    expect(addScore(999_900, 250)).toBe(150)

    const rng = new BorlandLcgRng(12)
    const st = makeBaseWorld()
    st.player.shields = 0
    st.player.pos = [0, 0, 1024]
    st.alienShots[0] = { pos: [0, 0, 0], ori: identityOrientation(), life: 10 }
    st.aliens[0] = makeAlien({ kind: 'pirate', state: 'attack', pos: [0, 0, 1024], hitPoints: 1 })

    const res = stepSinglePlayer(st, {}, rng)
    expect(res.state.player.shields).toBe(0)
    expect(res.flash).toBeNull()
    expect(res.sounds).not.toContain(1)
    expect(res.state.aliens[0]?.state).toBe('attack') // ram ignored while dead
  })

  it('keeps cloaked multiplayer ships visible on MP radar (while hiding dead/away) and hittable by lasers', () => {
    const rng = new BorlandLcgRng(13)
    const w = createMultiplayerWorld('shooter', 0, false, 'Shooter')
    w.player.pos = [0, 0, 0]
    w.player.ori = identityOrientation()
    w.peers[1] = {
      peerId: 'cloaked-target',
      slot: 1,
      name: 'Shadow',
      lifeId: 1,
      status: -1, // cloaked
      score: 0,
      pos: [0, 0, 2024],
      vel: [0, 0, 0],
      ori: identityOrientation(),
      exploding: false,
      explosionAge: 0,
      hasSeenState: true,
      lastKilledLifeId: 0,
      satellite: null,
      shots: []
    }
    w.peers[2] = { ...w.peers[1], peerId: 'dead-peer', slot: 2, status: 1 }
    w.peers[3] = { ...w.peers[1], peerId: 'away-peer', slot: 3, status: 2 }

    // Genuine MP radar filtering: cloaked (-1) IS shown; dead (1) and away (2) are NOT shown
    const blips = computeMultiplayerRadarBlips(w)
    expect(blips.map((b) => b.peerId)).toEqual(['cloaked-target'])

    // Cloaked peer is still hittable by shooter's laser
    w.playerShots[0] = {
      shotId: 1,
      pos: [0, 0, 1000],
      vel: [0, 0, 1024],
      ori: identityOrientation(),
      life: 20,
      powered: false
    }
    const out = stepMultiplayer(w, {}, rng, [], [])
    expect(out.outgoingHits).toHaveLength(1)
    expect(out.outgoingHits[0]?.victimPeerId).toBe('cloaked-target')
  })
})
