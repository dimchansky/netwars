/**
 * Core NetWars 2.06 simulation types.
 * Units match the original game (docs/how-netwars-works):
 * - Positions & velocities: world units (and world units per frame)
 * - Orientations: right-handed unit axes { fwd, right, up } (a, b, c)
 * - Angles & turn rates: integer steps of 1/2048 turn
 * - Body speeds: world units per frame (quantized to 1/4 unit internally)
 */

export type Vec3 = [number, number, number]

export interface Orientation {
  fwd: Vec3
  right: Vec3
  up: Vec3
}

export type AlienKind = 'pirate' | 'fighter' | 'guardian' | 'commander'

export type AlienStateName =
  | 'attack'
  | 'retreat'
  | 'approach'
  | 'turn'
  | 'escape'
  | 'travel'
  | 'turret'
  | 'pick'
  | 'mutant'
  | 'exploding'

export type PodStateName = 'idle' | 'claimed' | 'towed' | 'returning' | 'exploding'

export type MissileOwner = 'player' | 'pirate' | 'commander'
export type MissileStateName = 'homing' | 'unguided' | 'exploding'

export type FlashKind = 'collision' | 'hit' | 'powered' | null

export type KeyName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'shift'
  | 'ctrl'
  | 'fire'
  | 'missile'
  | 'zoom_in'
  | 'zoom_out'

export type KeyLatch = 'held' | 'tapped'

export type FrameKeyMap = Partial<Record<KeyName, KeyLatch>>

export type ShipKeyName = 'up' | 'down' | 'left' | 'right' | 'shift' | 'ctrl'

export interface ShipState {
  pos: Vec3
  vel: Vec3
  ori: Orientation
  pitchRate: number
  yawRate: number
  rollRate: number
  throttle: number
  extraThrust: number
  tumble: number
  tumbleRates: [number, number, number]
  shields: number
}

export interface PlayerState extends ShipState {
  missiles: number
  firePower: number
  fireCooldown: number
  bumpImmunity: number
  deathCountdown: number
  score: number
  radarZoom: number
  // Multiplayer fields reserved for peer.ts and Phase 3
  slot?: number
  cloakTime?: number
  cloakOn?: boolean
  spectator?: boolean
  killer?: number | null
  statusOut?: number
}

export interface BodyMotion {
  pos: Vec3
  ori: Orientation
  speed: number
  pitchRate: number
  yawRate: number
  rollRate: number
  displayExponent: number
}

export interface AlienState extends BodyMotion {
  kind: AlienKind
  state: AlienStateName
  maxSpeed: number
  accel: number
  maxTurn: number
  hitPoints: number
  target: number | null
  mutantModel: boolean
  targeted?: boolean
}

export interface PodState extends BodyMotion {
  state: PodStateName
  home: Vec3
  maxTurn: number
  claimedBy: number | null
}

export interface MissileState extends BodyMotion {
  owner: MissileOwner
  state: MissileStateName
  maxSpeed: number
  accel: number
  maxTurn: number
  target?: number | null
}

export interface PlayerShot {
  pos: Vec3
  vel: Vec3
  ori: Orientation
  life?: number
  powered?: boolean
  explosion?: number
}

export interface AlienShot {
  pos: Vec3
  ori: Orientation
  life: number
}

export interface SatelliteState {
  kind: number // 1=shields, 2=missiles (or cloak in MP), 3=thrust, 4=fire_power
  exploding: boolean
  pos: Vec3
  ori: Orientation
  displayExponent: number
}

export type RadarObjectKind = 'alien' | 'pod' | 'enemy_missile' | 'satellite'

export interface RadarBlipResult {
  stalk: [[number, number], [number, number]]
  blip: [number, number]
  color: number
}

export interface PeerMeState {
  slot: number
  shields: number
  cloakTime: number
  spectator: boolean
  deathCountdown: number
  killer: number | null
  statusOut: number
}

export type PeerHitReport = [number, [number, number, number]]

export interface PeerMeResult extends PeerMeState {
  flash: FlashKind
  sounds: number[]
  message: string | null
}

export interface BodyVisibility {
  displayExponent: number
  dirQ14: [number, number, number]
  camX: number
  camY: number
  camZ: number
  touching: boolean
}

export interface AlienTypeStats {
  hitPoints: number
  maxSpeed: number
  maxTurn: number
  points: number
}

export interface SinglePlayerWorldState {
  player: PlayerState
  aliens: (AlienState | null)[]
  pods: (PodState | null)[]
  enemyMissiles: (MissileState | null)[]
  playerMissiles: (MissileState | null)[]
  playerShots: (PlayerShot | null)[]
  alienShots: (AlienShot | null)[]
  satellite: SatelliteState | null
  frame: number
  aliensLeft: number
  podsLeft: number
  alienMax: number
  alienCounts: [number, number, number, number]
  pirateMaxSpeed: number
  spawnDir: number
  spawnTypeRot: number
  satelliteCounter: number
  haveTarget: boolean
  messageTimer: number
  explosionParticles: number
  freeAlienOri?: (Orientation | null)[]
  freeSatelliteOri?: Orientation | null
}

export interface FrameStepResult {
  state: SinglePlayerWorldState
  message: string | null
  flash: FlashKind
  sounds: number[]
  randUsed: number
  loopExit: 'level_complete' | 'restart' | null
  deadScreen: boolean
}
