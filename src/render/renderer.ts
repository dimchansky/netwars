/**
 * High-resolution retro 3D renderer built on Three.js (ADR-003).
 *
 * - Flat-shaded EGA polygon models (or brightened Lines-mode wireframes)
 * - Hardware depth buffer, smooth 60-240 FPS snapshot interpolation
 * - 49° vertical FOV, Widescreen or Classic 4:3 framing
 * - Full-sphere starfield, authentic disc laser bolts (render_shot / fill_disc),
 *   expanding hit rings, and pooled zero-allocation explosion particle bursts
 */

import * as THREE from 'three'
import type { ModelName } from '../assets/models'
import { EGA_PALETTE, UI_COLORS_NORMAL } from '../assets/palette'
import type { MultiplayerWorldState, RemoteShotState } from '../core/multiplayer'
import type {
  AlienState,
  FlashKind,
  Orientation,
  SinglePlayerWorldState,
  Vec3
} from '../core/types'
import { nwOriToThreeQuaternion, nwPosToThree, WORLD_SCALE } from './coords'
import {
  canInterpolateAlien,
  canInterpolateAlienShot,
  canInterpolateMissile,
  canInterpolatePlayerShot,
  canInterpolatePod,
  canInterpolateSatellite,
  interpolatePlayerCamera,
  interpolateTransform,
  lerpVec3,
  slerpOrientationToQuaternion
} from './interp'
import { ModelCache, type GraphicsMode } from './meshes'

export type FramingMode = 'widescreen' | '4:3'

export interface RemotePeerRenderPose {
  readonly peerId: string
  readonly status: number
  readonly hasSat: boolean
  readonly satExploding: boolean
  readonly pos: Vec3
  readonly oriA: Orientation
  readonly oriB: Orientation
  readonly oriT: number
  readonly satId: number
  readonly satPos: Vec3
  readonly shots: readonly RemoteShotState[]
}

export interface ThreeRendererLike {
  readonly domElement: HTMLCanvasElement
  autoClear: boolean
  setPixelRatio(ratio: number): void
  setClearColor(color: THREE.ColorRepresentation, alpha?: number): void
  setSize(width: number, height: number, updateStyle?: boolean): void
  getSize(target: THREE.Vector2): THREE.Vector2
  setScissorTest(enable: boolean): void
  setScissor(x: number, y: number, width: number, height: number): void
  setViewport(x: number, y: number, width: number, height: number): void
  clear(color?: boolean, depth?: boolean, stencil?: boolean): void
  clearDepth(): void
  render(scene: THREE.Scene, camera: THREE.Camera): void
  dispose(): void
}

export interface WindowMetrics {
  readonly innerWidth: number
  readonly innerHeight: number
  readonly devicePixelRatio: number
  readonly visualViewport?: VisualViewportLike | null
}

export interface RendererTarget {
  readonly renderer?: ThreeRendererLike
  readonly getWindowMetrics?: () => WindowMetrics
}

export interface ViewportRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MenuModelSlot {
  model: ModelName
  rect: DOMRectReadOnly
  spin: 'title' | 'tumble'
  scale?: number
}

const VFOV_DEG = 49
const MENU_VFOV_DEG = 42
const CAM_NEAR = 0.25
const CAM_FAR = 4500

// Precomputed flash clear colors (no per-frame Color allocations)
const FLASH_HEX_NONE = 0x000000
const FLASH_HEX_COLLISION = new THREE.Color(EGA_PALETTE[UI_COLORS_NORMAL.collisionFlash]!).getHex()
const FLASH_HEX_HIT = new THREE.Color(EGA_PALETTE[UI_COLORS_NORMAL.hitFlash]!).getHex()
const FLASH_HEX_POWERED = new THREE.Color(EGA_PALETTE[UI_COLORS_NORMAL.poweredHitFlash]!).getHex()

function flashClearHex(flash: FlashKind): number {
  switch (flash) {
    case 'collision':
      return FLASH_HEX_COLLISION
    case 'hit':
      return FLASH_HEX_HIT
    case 'powered':
      return FLASH_HEX_POWERED
    default:
      return FLASH_HEX_NONE
  }
}

// Original render_shot (src/render.c L609, L628-634):
// fill_disc draws a round disc of world radius 0x20 * (4/3) ≈ 42.67 world units.
const SHOT_DISC_WORLD_RADIUS = (0x20 * 4) / 3 // ~42.67 world units
const SHOT_DISC_RADIUS = SHOT_DISC_WORLD_RADIUS * WORLD_SCALE // ~0.667 Three.js units

// Deterministic 38 explosion spark directions (matching NetWars' polygon-mode sparks)
const SPARK_DIRS: THREE.Vector3[] = []
{
  let s = 0x12345678
  const next = (): number => {
    s = (Math.imul(s, 0x015a4e35) + 1) >>> 0
    return ((s >>> 16) & 0x7fff) / 16384 - 1
  }
  for (let i = 0; i < 38; i++) {
    const v = new THREE.Vector3(next(), next(), next())
    if (v.lengthSq() < 0.001) v.set(1, 0, 0)
    v.normalize().multiplyScalar(0.6 + (i % 5) * 0.18)
    SPARK_DIRS.push(v)
  }
}

function buildSparkGeometry(count: number): THREE.BufferGeometry {
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const cYellow = new THREE.Color(EGA_PALETTE[14]!)
  const cRed = new THREE.Color(EGA_PALETTE[12]!)
  for (let i = 0; i < count; i++) {
    const dir = SPARK_DIRS[i]!
    positions[i * 3] = dir.x
    positions[i * 3 + 1] = dir.y
    positions[i * 3 + 2] = dir.z
    const c = i % 2 === 0 ? cYellow : cRed
    colors[i * 3] = c.r
    colors[i * 3 + 1] = c.g
    colors[i * 3 + 2] = c.b
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return geo
}

function alienModelName(a: AlienState): ModelName {
  if (a.mutantModel || a.state === 'mutant') return 'alien_mutant'
  switch (a.kind) {
    case 'pirate':
      return 'alien_pirate'
    case 'fighter':
      return 'alien_fighter'
    case 'guardian':
      return 'alien_guardian'
    case 'commander':
      return 'alien_commander'
  }
}

function satelliteModelName(kind: number, multiplayer = false): ModelName {
  switch (kind) {
    case 1:
      return 'satellite_0'
    case 2:
      return multiplayer ? 'satellite_1' : 'model_8b76'
    case 3:
      return 'satellite_2'
    default:
      return 'satellite_3'
  }
}

const PLAYER_SHIP_MODELS: readonly ModelName[] = [
  'player_ship_0',
  'player_ship_1',
  'player_ship_2',
  'player_ship_3'
]

export interface VisualViewportLike {
  width: number
  height: number
  scale?: number
}

/**
 * Resolve layout viewport size for `position: fixed` canvases.
 * Uses `visualViewport` only when unzoomed (`scale ≈ 1`) so Safari's dynamic toolbar
 * changes resize cleanly without shrinking fixed canvases into the top-left when zoomed.
 */
export function computeViewportSize(
  innerW: number,
  innerH: number,
  vv?: VisualViewportLike | null
): { width: number; height: number } {
  if (vv && Math.abs((vv.scale ?? 1) - 1) < 0.01) {
    return {
      width: Math.max(1, Math.round(vv.width)),
      height: Math.max(1, Math.round(vv.height))
    }
  }
  return {
    width: Math.max(1, Math.round(innerW)),
    height: Math.max(1, Math.round(innerH))
  }
}

/** Compute centered 4:3 pillarbox/letterbox or full-viewport rectangle for the 3D canvas & HUD. */
export function computeFramedViewport(
  width: number,
  height: number,
  framingMode: FramingMode,
  fullViewportForMenus: boolean
): ViewportRect {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  if (framingMode === '4:3' && !fullViewportForMenus) {
    const targetAspect = 4 / 3
    if (w / h > targetAspect) {
      const vw = Math.round(h * targetAspect)
      return { x: Math.round((w - vw) / 2), y: 0, width: vw, height: h }
    }
    const vh = Math.round(w / targetAspect)
    return { x: 0, y: Math.round((h - vh) / 2), width: w, height: vh }
  }
  return { x: 0, y: 0, width: w, height: h }
}

function defaultWindowMetrics(): WindowMetrics {
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio || 1,
    visualViewport: window.visualViewport
  }
}

export class GameRenderer {
  readonly canvas: HTMLCanvasElement
  private readonly renderer: ThreeRendererLike
  private readonly getWindowMetrics: () => WindowMetrics
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(VFOV_DEG, 4 / 3, CAM_NEAR, CAM_FAR)
  private readonly menuScene = new THREE.Scene()
  private readonly menuCamera = new THREE.PerspectiveCamera(MENU_VFOV_DEG, 1, 0.1, 200)
  private readonly logicalSize = new THREE.Vector2()
  private readonly models = new ModelCache()
  private readonly dynamicGroup = new THREE.Group()
  private readonly titleGroup = new THREE.Group()
  private readonly starField: THREE.Points

  // Shared geometries & materials (allocated once, disposed once)
  private readonly shotDiscGeo: THREE.CircleGeometry
  private readonly ringGeo: THREE.RingGeometry
  private readonly sparkGeo38: THREE.BufferGeometry
  private readonly sparkGeo12: THREE.BufferGeometry
  private readonly matShotWhite = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide
  })
  private readonly matShotYellow = new THREE.MeshBasicMaterial({
    color: 0xffff55,
    side: THREE.DoubleSide
  })
  private readonly matShotAlien = new THREE.MeshBasicMaterial({
    color: 0x55ff55,
    side: THREE.DoubleSide
  })
  private readonly matHitRing = new THREE.MeshBasicMaterial({
    color: 0xff5555,
    side: THREE.DoubleSide
  })
  private readonly matSpark = new THREE.PointsMaterial({
    size: 4.0,
    sizeAttenuation: false,
    vertexColors: true
  })

  // Pooled scene objects (zero per-frame allocations)
  private readonly meshPool = new Map<string, THREE.Group>()
  private readonly playerShotPool: THREE.Mesh[] = []
  private readonly hitRingPool: THREE.Mesh[] = []
  private readonly alienShotPool: THREE.Mesh[] = []
  private readonly remoteShotPool: THREE.Mesh[] = []
  private readonly remoteRingPool: THREE.Mesh[] = []
  private readonly explosionPool38: THREE.Points[] = []
  private readonly explosionPool12: THREE.Points[] = []

  private graphicsMode: GraphicsMode = 'polygons'
  private framingMode: FramingMode = 'widescreen'
  private fullViewportForMenus = true
  private contextLost = false
  onContextLostChange: ((lost: boolean) => void) | null = null
  private readonly onContextLost: (e: Event) => void
  private readonly onContextRestored: () => void

  constructor(container: HTMLElement, target?: RendererTarget) {
    this.getWindowMetrics = target?.getWindowMetrics ?? defaultWindowMetrics
    this.renderer =
      target?.renderer ??
      new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance'
      })
    this.renderer.setPixelRatio(Math.min(this.getWindowMetrics().devicePixelRatio || 1, 2))
    this.renderer.setClearColor(FLASH_HEX_NONE, 1)
    this.canvas = this.renderer.domElement
    this.canvas.className = 'nw-canvas-3d'
    container.appendChild(this.canvas)

    this.scene.add(this.dynamicGroup)
    this.scene.add(this.titleGroup)

    this.starField = this.buildStarfield()
    this.scene.add(this.starField)

    // Authentic round laser disc (render_shot / fill_disc)
    this.shotDiscGeo = new THREE.CircleGeometry(SHOT_DISC_RADIUS, 16)
    this.ringGeo = new THREE.RingGeometry(0.55, 1.0, 20)
    this.sparkGeo38 = buildSparkGeometry(38)
    this.sparkGeo12 = buildSparkGeometry(12)

    // Pre-allocate pools for shots, hit rings, and explosions
    for (let i = 0; i < 8; i++) {
      this.playerShotPool.push(new THREE.Mesh(this.shotDiscGeo, this.matShotWhite))
      this.hitRingPool.push(new THREE.Mesh(this.ringGeo, this.matHitRing))
      this.alienShotPool.push(new THREE.Mesh(this.shotDiscGeo, this.matShotAlien))
    }
    for (let i = 0; i < 32; i++) {
      this.remoteShotPool.push(new THREE.Mesh(this.shotDiscGeo, this.matShotWhite))
      this.remoteRingPool.push(new THREE.Mesh(this.ringGeo, this.matHitRing))
    }
    for (let i = 0; i < 24; i++) {
      this.explosionPool38.push(new THREE.Points(this.sparkGeo38, this.matSpark))
      this.explosionPool12.push(new THREE.Points(this.sparkGeo12, this.matSpark))
    }

    this.buildTitleShowcase()

    this.onContextLost = (e: Event) => {
      e.preventDefault()
      this.contextLost = true
      this.onContextLostChange?.(true)
    }
    this.onContextRestored = () => {
      this.contextLost = false
      this.resize()
      this.onContextLostChange?.(false)
    }
    this.canvas.addEventListener('webglcontextlost', this.onContextLost)
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored)
    this.resize()
  }

  setGraphicsMode(mode: GraphicsMode): void {
    if (this.graphicsMode === mode) return
    this.graphicsMode = mode
    this.meshPool.clear()
    this.buildTitleShowcase()
  }

  setFramingMode(mode: FramingMode): void {
    if (this.framingMode === mode) return
    this.framingMode = mode
    this.resize()
  }

  /**
   * Keep the 3D canvas full-viewport during menu screens so 4:3 framing never
   * clips or hides DOM-anchored 3D menu model slots on desktop or portrait mobile.
   */
  setMenuFullViewport(active: boolean): void {
    if (this.fullViewportForMenus === active) return
    this.fullViewportForMenus = active
    this.resize()
  }

  getViewportRect(): ViewportRect {
    const metrics = this.getWindowMetrics()
    const { width, height } = computeViewportSize(
      metrics.innerWidth,
      metrics.innerHeight,
      metrics.visualViewport
    )
    return computeFramedViewport(width, height, this.framingMode, this.fullViewportForMenus)
  }

  resize(): void {
    const metrics = this.getWindowMetrics()
    this.renderer.setPixelRatio(Math.min(metrics.devicePixelRatio || 1, 2))
    const rect = this.getViewportRect()
    this.renderer.setSize(rect.width, rect.height, false)
    this.canvas.style.left = `${rect.x}px`
    this.canvas.style.top = `${rect.y}px`
    this.canvas.style.width = `${rect.width}px`
    this.canvas.style.height = `${rect.height}px`
    this.camera.aspect = Math.max(0.1, rect.width / Math.max(1, rect.height))
    this.camera.updateProjectionMatrix()
  }

  /** Render animated 3D title / attract background. */
  renderTitle(timeSec: number): void {
    if (this.contextLost) return
    this.dynamicGroup.visible = false
    this.titleGroup.visible = true
    this.renderer.setClearColor(FLASH_HEX_NONE, 1)

    this.camera.position.set(0, 0, 22)
    this.camera.quaternion.identity()
    this.starField.position.copy(this.camera.position)
    this.starField.rotation.y = timeSec * 0.04
    this.starField.rotation.x = timeSec * 0.015

    this.titleGroup.rotation.y = Math.sin(timeSec * 0.6) * 0.45
    this.titleGroup.rotation.x = Math.sin(timeSec * 0.4) * 0.15
    this.renderer.render(this.scene, this.camera)
  }

  /**
   * Render DOM-anchored 3D menu model slots using per-slot WebGL viewports and scissors.
   * Reproduces NetWars 2.06's per-model centered perspective projection (src/screens.c)
   * with zero per-frame allocations and full DPR / clipping safety.
   */
  renderMenuSlots(slots: readonly MenuModelSlot[], timeSec: number, showStars = false): void {
    if (this.contextLost) return
    this.renderer.getSize(this.logicalSize)
    const logicalW = this.logicalSize.x
    const logicalH = this.logicalSize.y
    if (logicalW <= 0 || logicalH <= 0) return

    const canvasRect = this.canvas.getBoundingClientRect()
    const halfFovTan = Math.tan((MENU_VFOV_DEG * Math.PI) / 360)

    this.renderer.autoClear = false
    try {
      this.renderer.setScissorTest(false)
      this.renderer.setViewport(0, 0, logicalW, logicalH)
      this.renderer.setClearColor(FLASH_HEX_NONE, 1)
      this.renderer.clear(true, true, true)

      if (showStars) {
        this.dynamicGroup.visible = false
        this.titleGroup.visible = false
        this.camera.position.set(0, 0, 22)
        this.camera.quaternion.identity()
        this.starField.position.copy(this.camera.position)
        this.starField.rotation.set(timeSec * 0.015, timeSec * 0.04, 0)
        this.renderer.render(this.scene, this.camera)
      }

      this.renderer.setScissorTest(true)
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!
        const left = slot.rect.left - canvasRect.left
        const top = slot.rect.top - canvasRect.top
        const w = slot.rect.width
        const h = slot.rect.height
        if (w < 2 || h < 2) continue

        // WebGL viewport/scissor origin is bottom-left in CSS logical pixels
        const bottomY = logicalH - (top + h)
        const clampedLeft = Math.max(0, Math.floor(left))
        const clampedBottom = Math.max(0, Math.floor(bottomY))
        const clampedRight = Math.min(logicalW, Math.ceil(left + w))
        const clampedTop = Math.min(logicalH, Math.ceil(bottomY + h))
        const clampedW = clampedRight - clampedLeft
        const clampedH = clampedTop - clampedBottom
        if (clampedW <= 0 || clampedH <= 0) continue

        this.renderer.setViewport(left, bottomY, w, h)
        this.renderer.setScissor(clampedLeft, clampedBottom, clampedW, clampedH)
        this.renderer.clearDepth()

        const aspect = w / h
        this.menuCamera.aspect = aspect
        const radius = this.models.getRadius(slot.model)
        const scale = slot.scale ?? 1
        const baseDist = (radius / halfFovTan) * (1.28 / scale)
        const dist = aspect < 1 ? baseDist / aspect : baseDist
        this.menuCamera.position.set(0, 0, dist)
        this.menuCamera.lookAt(0, 0, 0)
        this.menuCamera.updateProjectionMatrix()

        const mesh = this.getPooledModel(`menu:${i}`, slot.model)
        mesh.position.set(0, 0, 0)
        mesh.scale.setScalar(1)
        if (slot.spin === 'title') {
          mesh.rotation.set(0.22 + Math.sin(timeSec * 0.5) * 0.12, timeSec * 0.85, 0)
        } else {
          mesh.rotation.set(timeSec * 0.95, timeSec * 0.72, timeSec * 0.48)
        }

        this.menuScene.add(mesh)
        this.renderer.render(this.menuScene, this.menuCamera)
        this.menuScene.remove(mesh)
      }
    } finally {
      this.menuScene.clear()
      this.renderer.setScissorTest(false)
      this.renderer.setViewport(0, 0, logicalW, logicalH)
      this.renderer.autoClear = true
    }
  }

  /** Render one interpolated gameplay frame. */
  renderWorld(
    prev: SinglePlayerWorldState | null,
    curr: SinglePlayerWorldState,
    alpha: number,
    flash: FlashKind
  ): void {
    if (this.contextLost) return
    this.titleGroup.visible = false
    this.dynamicGroup.visible = true

    this.renderer.setClearColor(flashClearHex(flash), 1)

    const cam = interpolatePlayerCamera(prev, curr, alpha)
    nwPosToThree(cam.pos, this.camera.position)
    this.camera.quaternion.copy(cam.quat)
    this.starField.position.copy(this.camera.position)
    this.starField.rotation.set(0, 0, 0)

    this.dynamicGroup.clear()
    let exp38Idx = 0
    let exp12Idx = 0

    const addExplosion = (pos: Vec3, age: number, particleCount: number): void => {
      const use38 = particleCount > 12
      this.placeExplosion(pos, age, use38, use38 ? exp38Idx++ : exp12Idx++)
    }

    // 1. Aliens
    for (let i = 0; i < curr.aliens.length; i++) {
      const a = curr.aliens[i]
      if (!a) continue
      const pa = prev?.aliens[i] ?? null
      const interp = canInterpolateAlien(pa, a)
        ? interpolateTransform(pa!.pos, pa!.ori, a.pos, a.ori, alpha)
        : interpolateTransform(null, null, a.pos, a.ori, 1)

      if (a.state === 'exploding') {
        addExplosion(interp.pos, a.displayExponent, curr.explosionParticles)
      } else {
        const mesh = this.getPooledModel(`alien:${i}`, alienModelName(a))
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 2. Pods
    for (let i = 0; i < curr.pods.length; i++) {
      const p = curr.pods[i]
      if (!p) continue
      const pp = prev?.pods[i] ?? null
      const interp = canInterpolatePod(pp, p)
        ? interpolateTransform(pp!.pos, pp!.ori, p.pos, p.ori, alpha)
        : interpolateTransform(null, null, p.pos, p.ori, 1)

      if (p.state === 'exploding') {
        addExplosion(interp.pos, p.displayExponent, curr.explosionParticles)
      } else {
        const mesh = this.getPooledModel(`pod:${i}`, 'pod')
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 3. Enemy missiles
    for (let i = 0; i < curr.enemyMissiles.length; i++) {
      const m = curr.enemyMissiles[i]
      if (!m) continue
      const pm = prev?.enemyMissiles[i] ?? null
      const interp = canInterpolateMissile(pm, m)
        ? interpolateTransform(pm!.pos, pm!.ori, m.pos, m.ori, alpha)
        : interpolateTransform(null, null, m.pos, m.ori, 1)

      if (m.state === 'exploding') {
        addExplosion(interp.pos, m.displayExponent, 12)
      } else {
        const name: ModelName = m.owner === 'pirate' ? 'enemy_missile_0' : 'enemy_missile_1'
        const mesh = this.getPooledModel(`emissile:${i}`, name)
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 4. Player missiles
    for (let i = 0; i < curr.playerMissiles.length; i++) {
      const m = curr.playerMissiles[i]
      if (!m) continue
      const pm = prev?.playerMissiles[i] ?? null
      const interp = canInterpolateMissile(pm, m)
        ? interpolateTransform(pm!.pos, pm!.ori, m.pos, m.ori, alpha)
        : interpolateTransform(null, null, m.pos, m.ori, 1)

      if (m.state === 'exploding') {
        addExplosion(interp.pos, m.displayExponent, 12)
      } else {
        const mesh = this.getPooledModel(`pmissile:${i}`, 'player_missile')
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 5. Satellite
    if (curr.satellite) {
      const s = curr.satellite
      const ps = prev?.satellite ?? null
      const interp = canInterpolateSatellite(ps, s)
        ? interpolateTransform(ps!.pos, ps!.ori, s.pos, s.ori, alpha)
        : interpolateTransform(null, null, s.pos, s.ori, 1)

      if (s.exploding) {
        addExplosion(interp.pos, s.displayExponent, 12)
      } else {
        const mesh = this.getPooledModel('sat:0', satelliteModelName(s.kind))
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 6. Player shots (authentic bright camera-facing discs) & expanding red hit rings
    for (let i = 0; i < curr.playerShots.length; i++) {
      const s = curr.playerShots[i]
      if (!s) continue
      const ps = prev?.playerShots[i] ?? null

      if (s.explosion !== undefined) {
        this.placeHitRing(this.hitRingPool[i]!, s.pos, (s.explosion + 8) & 7)
      } else {
        const interp = canInterpolatePlayerShot(ps, s)
          ? interpolateTransform(ps!.pos, ps!.ori, s.pos, s.ori, alpha)
          : interpolateTransform(null, null, s.pos, s.ori, 1)
        this.placeShotDisc(
          this.playerShotPool[i]!,
          interp.pos,
          s.powered ? this.matShotYellow : this.matShotWhite
        )
      }
    }

    // 7. Alien shots (bright camera-facing discs)
    for (let i = 0; i < curr.alienShots.length; i++) {
      const s = curr.alienShots[i]
      if (!s) continue
      const ps = prev?.alienShots[i] ?? null
      const interp = canInterpolateAlienShot(ps, s)
        ? interpolateTransform(ps!.pos, ps!.ori, s.pos, s.ori, alpha)
        : interpolateTransform(null, null, s.pos, s.ori, 1)
      this.placeShotDisc(this.alienShotPool[i]!, interp.pos)
    }

    this.renderer.render(this.scene, this.camera)
  }

  /** Render one interpolated multiplayer frame (4 ships, cloak hiding, MP satellites, remote shots). */
  renderMultiplayerWorld(
    prev: MultiplayerWorldState | null,
    curr: MultiplayerWorldState,
    alpha: number,
    flash: FlashKind,
    peerRender?: readonly (RemotePeerRenderPose | null)[]
  ): void {
    if (this.contextLost) return
    this.titleGroup.visible = false
    this.dynamicGroup.visible = true

    this.renderer.setClearColor(flashClearHex(flash), 1)

    const isNear = (a: Vec3, b: Vec3, maxDist = 8192): boolean =>
      Math.abs(a[0] - b[0]) < maxDist &&
      Math.abs(a[1] - b[1]) < maxDist &&
      Math.abs(a[2] - b[2]) < maxDist

    const interpCam =
      prev !== null && prev.lifeId === curr.lifeId && isNear(prev.player.pos, curr.player.pos)
    const cam = interpolateTransform(
      interpCam ? prev.player.pos : null,
      interpCam ? prev.player.ori : null,
      curr.player.pos,
      curr.player.ori,
      alpha
    )
    nwPosToThree(cam.pos, this.camera.position)
    this.camera.quaternion.copy(cam.quat)
    this.starField.position.copy(this.camera.position)
    this.starField.rotation.set(0, 0, 0)

    this.dynamicGroup.clear()
    let exp38Idx = 0
    let exp12Idx = 0
    let remoteShotIdx = 0
    let remoteRingIdx = 0

    const addExplosion = (pos: Vec3, age: number, use38: boolean): void => {
      this.placeExplosion(pos, age, use38, use38 ? exp38Idx++ : exp12Idx++)
    }

    // 1. Remote peer ships, peer satellites, and remote shots
    for (let slot = 0; slot < 4; slot++) {
      const peer = curr.peers[slot]
      if (!peer || peer.peerId === curr.myPeerId) continue
      const rawRp = peerRender?.[slot] ?? null
      const rp = rawRp && rawRp.peerId === peer.peerId ? rawRp : null
      const prevPeer = prev?.peers[slot] ?? null
      const samePeerLife =
        prevPeer !== null &&
        prevPeer.peerId === peer.peerId &&
        prevPeer.lifeId === peer.lifeId &&
        isNear(prevPeer.pos, peer.pos)

      if (peer.exploding) {
        addExplosion(peer.pos, peer.explosionAge, true)
      } else if (peer.status === 0 && (!rp || rp.status === 0)) {
        // Note: status === -1 (cloaked) is intentionally NOT drawn (only radar/collision!)
        const mesh = this.getPooledModel(`mp_ship:${slot}`, PLAYER_SHIP_MODELS[slot]!)
        if (rp) {
          nwPosToThree(rp.pos, mesh.position)
          mesh.quaternion.copy(slerpOrientationToQuaternion(rp.oriA, rp.oriB, rp.oriT))
        } else {
          const interp =
            samePeerLife && prevPeer.status === 0
              ? interpolateTransform(prevPeer.pos, prevPeer.ori, peer.pos, peer.ori, alpha)
              : interpolateTransform(null, null, peer.pos, peer.ori, 1)
          nwPosToThree(interp.pos, mesh.position)
          mesh.quaternion.copy(interp.quat)
        }
        this.dynamicGroup.add(mesh)
      }

      if (peer.satellite) {
        const ps = peer.satellite
        const prevPs =
          prevPeer?.satellite &&
          prevPeer.satellite.satId === ps.satId &&
          !prevPeer.satellite.exploding
            ? prevPeer.satellite
            : null
        if (ps.exploding) {
          addExplosion(ps.pos, ps.displayExponent, false)
        } else {
          const satPos =
            rp && rp.hasSat && !rp.satExploding && rp.satId === ps.satId
              ? rp.satPos
              : prevPs
                ? lerpVec3(prevPs.pos, ps.pos, alpha)
                : ps.pos
          const satQuat = prevPs
            ? slerpOrientationToQuaternion(prevPs.ori, ps.ori, alpha)
            : nwOriToThreeQuaternion(ps.ori)
          const mesh = this.getPooledModel(`mp_psat:${slot}`, satelliteModelName(ps.kind, true))
          nwPosToThree(satPos, mesh.position)
          mesh.quaternion.copy(satQuat)
          this.dynamicGroup.add(mesh)
        }
      }

      const renderShots = rp ? rp.shots : peer.shots
      for (const rs of renderShots) {
        if (rs.exploding) {
          const ring = this.remoteRingPool[remoteRingIdx++]
          if (!ring) continue
          this.placeHitRing(ring, rs.pos, rs.lifeOrAge & 7)
        } else {
          const disc = this.remoteShotPool[remoteShotIdx++]
          if (!disc) continue
          let pos = rs.pos
          if (!rp) {
            const prevRs = prevPeer?.shots.find(
              (x) => x.shotId === rs.shotId && !x.exploding && isNear(x.pos, rs.pos, 4096)
            )
            if (prevRs) pos = lerpVec3(prevRs.pos, rs.pos, alpha)
          }
          this.placeShotDisc(disc, pos, rs.powered ? this.matShotYellow : this.matShotWhite)
        }
      }
    }

    // 2. Own satellite
    if (curr.satellite) {
      const sat = curr.satellite
      const prevSat =
        prev?.satellite && prev.satellite.satId === sat.satId && !prev.satellite.exploding
          ? prev.satellite
          : null
      if (sat.exploding) {
        addExplosion(sat.pos, sat.displayExponent, false)
      } else {
        const interp = prevSat
          ? interpolateTransform(prevSat.pos, prevSat.ori, sat.pos, sat.ori, alpha)
          : interpolateTransform(null, null, sat.pos, sat.ori, 1)
        const mesh = this.getPooledModel('mp_mysat:0', satelliteModelName(sat.kind, true))
        nwPosToThree(interp.pos, mesh.position)
        mesh.quaternion.copy(interp.quat)
        this.dynamicGroup.add(mesh)
      }
    }

    // 3. Own laser shots & hit rings
    for (let i = 0; i < curr.playerShots.length; i++) {
      const s = curr.playerShots[i]
      if (!s) continue
      const prevS = prev?.playerShots[i] ?? null
      if (s.explosion !== undefined) {
        this.placeHitRing(this.hitRingPool[i]!, s.pos, (s.explosion + 8) & 7)
      } else {
        const canLerp =
          prevS !== null &&
          prevS.shotId === s.shotId &&
          prevS.explosion === undefined &&
          isNear(prevS.pos, s.pos, 4096)
        const pos = canLerp ? lerpVec3(prevS.pos, s.pos, alpha) : s.pos
        this.placeShotDisc(
          this.playerShotPool[i]!,
          pos,
          s.powered ? this.matShotYellow : this.matShotWhite
        )
      }
    }

    this.renderer.render(this.scene, this.camera)
  }

  private placeExplosion(pos: Vec3, age: number, use38: boolean, idx: number): void {
    const pool = use38 ? this.explosionPool38 : this.explosionPool12
    const pts = pool[idx]
    if (!pts) return
    const spread = Math.max(1, age) * 18 * WORLD_SCALE
    nwPosToThree(pos, pts.position)
    pts.scale.setScalar(spread)
    this.dynamicGroup.add(pts)
  }

  private placeHitRing(ring: THREE.Mesh, pos: Vec3, step: number): void {
    // Original render_shot (render.c L580): r_out = ((state & 7) * 4 + 36) * 4/3 world units
    const r = (((step * 4 + 0x24) * 4) / 3) * WORLD_SCALE
    nwPosToThree(pos, ring.position)
    ring.quaternion.copy(this.camera.quaternion)
    ring.scale.setScalar(r)
    this.dynamicGroup.add(ring)
  }

  private placeShotDisc(disc: THREE.Mesh, pos: Vec3, material?: THREE.Material): void {
    if (material) disc.material = material
    nwPosToThree(pos, disc.position)
    disc.quaternion.copy(this.camera.quaternion)
    // Ensure far shots remain clearly visible (matching fill_disc's 5-pixel plus minimum)
    const dist = disc.position.distanceTo(this.camera.position)
    const minScale = Math.max(1, (dist * 0.0045) / SHOT_DISC_RADIUS)
    disc.scale.setScalar(minScale)
    this.dynamicGroup.add(disc)
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.models.dispose()
    this.starField.geometry.dispose()
    ;(this.starField.material as THREE.Material).dispose()
    this.shotDiscGeo.dispose()
    this.ringGeo.dispose()
    this.sparkGeo38.dispose()
    this.sparkGeo12.dispose()
    this.matShotWhite.dispose()
    this.matShotYellow.dispose()
    this.matShotAlien.dispose()
    this.matHitRing.dispose()
    this.matSpark.dispose()
    this.renderer.dispose()
    this.canvas.remove()
  }

  private getPooledModel(slotKey: string, modelName: ModelName): THREE.Group {
    const key = `${slotKey}:${modelName}:${this.graphicsMode}`
    let obj = this.meshPool.get(key)
    if (!obj) {
      obj = this.models.createObject(modelName, this.graphicsMode)
      this.meshPool.set(key, obj)
    }
    return obj
  }

  private buildTitleShowcase(): void {
    this.titleGroup.clear()
    const ship = this.models.createObject('player_ship_0', this.graphicsMode)
    ship.scale.setScalar(2.4)
    ship.quaternion.copy(
      nwOriToThreeQuaternion({
        fwd: [0, 0, 1],
        right: [1, 0, 0],
        up: [0, 1, 0]
      })
    )
    this.titleGroup.add(ship)
  }

  private buildStarfield(): THREE.Points {
    const count = 650
    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    let seed = 0x51a7f1e1
    const next = (): number => {
      seed = (Math.imul(seed, 0x015a4e35) + 1) >>> 0
      return ((seed >>> 16) & 0x7fff) / 32768
    }
    for (let i = 0; i < count; i++) {
      const u = next() * 2 - 1
      const theta = next() * Math.PI * 2
      const r = Math.sqrt(Math.max(0, 1 - u * u))
      const dist = 2200
      positions[i * 3] = r * Math.cos(theta) * dist
      positions[i * 3 + 1] = u * dist
      positions[i * 3 + 2] = r * Math.sin(theta) * dist
      const brightness = i % 3 === 0 ? 1.0 : i % 3 === 1 ? 0.67 : 0.42
      colors[i * 3] = brightness
      colors[i * 3 + 1] = brightness
      colors[i * 3 + 2] = brightness
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mat = new THREE.PointsMaterial({
      size: 2.0,
      sizeAttenuation: false,
      vertexColors: true
    })
    return new THREE.Points(geo, mat)
  }
}
