/**
 * High-DPI 2D Canvas cockpit instruments & HUD overlay (ch15-instruments.html).
 *
 * - Scales instrument clusters with 4:3-equivalent aspect ratio anchored to viewport
 *   edges/center in Widescreen mode (no horizontal stretching).
 * - Uses src/core/radar.ts computeRadarBlip() and clips blips to the radar box.
 * - Hides the 3-axis velocity indicator in Lines graphics mode.
 */

import { EGA_PALETTE, UI_COLORS_NORMAL } from '../assets/palette'
import {
  RADAR_CX_REL,
  RADAR_CY_REL,
  SCREEN_ORIGIN_X,
  SCREEN_ORIGIN_Y
} from '../core/constants'
import { lvec3MiddleWord, orientationToQ14, vec3DotQ14, vec3ToLvec3 } from '../core/math'
import {
  computeMultiplayerRadarBlips,
  MP_SLOT_RADAR_COLORS,
  type MultiplayerWorldState
} from '../core/multiplayer'
import { computeRadarBlip } from '../core/radar'
import type { VoiceSnapshot } from '@dimchansky/meshpost/voice'
import type { SinglePlayerWorldState } from '../core/types'
import type { GraphicsMode } from '../render/meshes'

export interface HudRenderOptions {
  level: number
  activeMessage: string | null
  graphicsMode: GraphicsMode
  mouseEnabled: boolean
  mouseX: number
  mouseY: number
  insetLeft?: number
  insetRight?: number
  viewport: { x: number; y: number; width: number; height: number }
}

export interface MpHudRenderOptions {
  graphicsMode: GraphicsMode
  mouseEnabled: boolean
  mouseX: number
  mouseY: number
  roomName: string
  peerRttMs?: readonly (number | null)[]
  voice?: VoiceSnapshot
  extraSpeakers?: readonly string[]
  insetLeft?: number
  insetRight?: number
  viewport: { x: number; y: number; width: number; height: number }
}

function ega(idx: number): string {
  return EGA_PALETTE[idx & 15] ?? '#FFFFFF'
}

export class CockpitHud {
  readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'nw-canvas-hud'
    container.appendChild(this.canvas)
    const ctx = this.canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for HUD')
    }
    this.ctx = ctx
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  render(state: SinglePlayerWorldState, opts: HudRenderOptions): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const { x: vx, y: vy, width: vw, height: vh } = opts.viewport

    const targetW = Math.max(1, Math.round(vw * dpr))
    const targetH = Math.max(1, Math.round(vh * dpr))
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }
    this.canvas.style.left = `${vx}px`
    this.canvas.style.top = `${vy}px`
    this.canvas.style.width = `${vw}px`
    this.canvas.style.height = `${vh}px`

    const ctx = this.ctx
    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, vw, vh)

    // 4:3-equivalent cluster scaling so instruments never stretch horizontally in widescreen
    const baseH = Math.min(vh, (vw * 3) / 4)
    const sy = baseH / 350
    const sx = ((baseH * 4) / 3) / 640
    const lineW = Math.max(1.25, sy * 1.1)

    const colFrame = ega(UI_COLORS_NORMAL.frame)
    const colInst = ega(UI_COLORS_NORMAL.instruments)
    const colHi = ega(UI_COLORS_NORMAL.highlight)
    const inL = opts.insetLeft ?? 0
    const inR = opts.insetRight ?? 0

    // Top-right Score & Status lines (always shown while not spectating)
    this.drawScoreAndStatus(ctx, state, opts.level, vw - inR, sx, sy, colInst, colHi, lineW)

    if (state.player.shields <= 0) {
      this.drawDeathOverlay(ctx, state, vw, vh, sy, colInst, colHi)
      ctx.restore()
      return
    }

    // 1. Center sight / crosshair
    this.drawSight(ctx, state.haveTarget, vw / 2, vh / 2, sx, sy, colInst, colHi, lineW)

    // 2. Mouse flight-box pointer & corner marks (hud.c L77-84)
    if (opts.mouseEnabled) {
      const mx = vw / 2 + (opts.mouseX - SCREEN_ORIGIN_X) * sx
      const my = vh / 2 + (opts.mouseY - SCREEN_ORIGIN_Y) * sy
      // 8x8 pointer box with top-left at (mouseX, mouseY)
      ctx.strokeStyle = ega(15)
      ctx.lineWidth = lineW
      ctx.strokeRect(mx, my, 8 * sx, 8 * sy)

      // 4 diagonal corner marks centered at (mouseX + 4, mouseY + 4)
      const cxm = mx + 4 * sx
      const cym = my + 4 * sy
      ctx.strokeStyle = colInst
      ctx.beginPath()
      ctx.moveTo(cxm - 0x24 * sx, cym - 0x0c * sy)
      ctx.lineTo(cxm - 0x1c * sx, cym - 0x14 * sy)
      ctx.moveTo(cxm + 0x24 * sx, cym - 0x0c * sy)
      ctx.lineTo(cxm + 0x1c * sx, cym - 0x14 * sy)
      ctx.moveTo(cxm + 0x24 * sx, cym + 0x0c * sy)
      ctx.lineTo(cxm + 0x1c * sx, cym + 0x14 * sy)
      ctx.moveTo(cxm - 0x24 * sx, cym + 0x0c * sy)
      ctx.lineTo(cxm - 0x1c * sx, cym + 0x14 * sy)
      ctx.stroke()
    }

    // 3. Bottom-left V gauge (throttle) & S gauge (shields)
    this.drawGauges(ctx, state, vh, sx, sy, colFrame, colHi, lineW, inL)

    // 4. Top-left 3-axis velocity indicator (hidden in Lines mode per ch15-instruments.html L542)
    if (opts.graphicsMode !== 'lines') {
      this.drawVelocityIndicator(ctx, state, sx, sy, colFrame, colHi, lineW, inL)
    }

    // 5. Bottom-right Radar trapezoid + blips (clipped to radar area)
    this.drawRadar(ctx, state, vw - inR, vh, sx, sy, colFrame, lineW)

    // 6. Upper-center timed message
    if (state.messageTimer > 0 && opts.activeMessage) {
      ctx.font = `700 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
      ctx.fillStyle = colHi
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(opts.activeMessage, vw / 2, vh / 2 - 80 * sy)
    }

    ctx.restore()
  }

  /** Render multiplayer HUD: paired radar colors (10/10/9/9), Cloak bar, spectator HUD, scoreboard. */
  renderMultiplayer(state: MultiplayerWorldState, opts: MpHudRenderOptions): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const { x: vx, y: vy, width: vw, height: vh } = opts.viewport

    const targetW = Math.max(1, Math.round(vw * dpr))
    const targetH = Math.max(1, Math.round(vh * dpr))
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW
      this.canvas.height = targetH
    }
    this.canvas.style.left = `${vx}px`
    this.canvas.style.top = `${vy}px`
    this.canvas.style.width = `${vw}px`
    this.canvas.style.height = `${vh}px`

    const ctx = this.ctx
    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, vw, vh)

    const baseH = Math.min(vh, (vw * 3) / 4)
    const sy = baseH / 350
    const sx = ((baseH * 4) / 3) / 640
    const lineW = Math.max(1.25, sy * 1.1)

    const colFrame = ega(UI_COLORS_NORMAL.frame)
    const colInst = ega(UI_COLORS_NORMAL.instruments)
    const colHi = ega(UI_COLORS_NORMAL.highlight)
    const inL = opts.insetLeft ?? 0
    const inR = opts.insetRight ?? 0

    // Top-right score / cloak / powerups / compact room scoreboard
    this.drawMpStatus(ctx, state, opts, vw - inR, sx, sy, colInst, colHi, lineW)

    if (!state.spectator && state.player.shields <= 0) {
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = `700 ${Math.max(18, Math.round(20 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
      ctx.fillStyle = colInst
      const killedBy = state.killerName ? `You were killed by ${state.killerName}` : 'YOU WERE DESTROYED'
      ctx.fillText(killedBy, vw / 2, vh / 2 - 10 * sy)
      if (state.player.deathCountdown <= 0) {
        ctx.font = `600 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
        ctx.fillStyle = colHi
        ctx.fillText('Press ENTER to respawn', vw / 2, vh / 2 + 24 * sy)
      }
      ctx.restore()
      return
    }

    // Center sight (no missile lock in MP)
    this.drawSight(ctx, false, vw / 2, vh / 2, sx, sy, colInst, colHi, lineW)

    // Mouse pointer & corner marks
    if (opts.mouseEnabled) {
      const mx = vw / 2 + (opts.mouseX - SCREEN_ORIGIN_X) * sx
      const my = vh / 2 + (opts.mouseY - SCREEN_ORIGIN_Y) * sy
      ctx.strokeStyle = ega(15)
      ctx.lineWidth = lineW
      ctx.strokeRect(mx, my, 8 * sx, 8 * sy)
      const cxm = mx + 4 * sx
      const cym = my + 4 * sy
      ctx.strokeStyle = colInst
      ctx.beginPath()
      ctx.moveTo(cxm - 0x24 * sx, cym - 0x0c * sy)
      ctx.lineTo(cxm - 0x1c * sx, cym - 0x14 * sy)
      ctx.moveTo(cxm + 0x24 * sx, cym - 0x0c * sy)
      ctx.lineTo(cxm + 0x1c * sx, cym - 0x14 * sy)
      ctx.moveTo(cxm + 0x24 * sx, cym + 0x0c * sy)
      ctx.lineTo(cxm + 0x1c * sx, cym + 0x14 * sy)
      ctx.moveTo(cxm - 0x24 * sx, cym + 0x0c * sy)
      ctx.lineTo(cxm - 0x1c * sx, cym + 0x14 * sy)
      ctx.stroke()
    }

    // Bottom-left V gauge (always) & S gauge (players only)
    this.drawMpGauges(ctx, state, vh, sx, sy, colFrame, colHi, lineW, inL)

    // Velocity indicator (Polygons mode only)
    if (opts.graphicsMode !== 'lines') {
      this.drawVelocityIndicatorFromPlayer(ctx, state.player, sx, sy, colFrame, colHi, lineW, inL)
    }

    // Bottom-right MP Radar (peer ships in paired colors 10/10/9/9 + satellites in white 15)
    this.drawMpRadar(ctx, state, vw - inR, vh, sx, sy, colFrame, lineW)

    // Timed message
    if (state.messageTimer > 0 && state.activeMessage) {
      ctx.font = `700 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
      ctx.fillStyle = colHi
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(state.activeMessage, vw / 2, vh / 2 - 80 * sy)
    }

    ctx.restore()
  }

  dispose(): void {
    this.canvas.remove()
  }

  private drawSight(
    ctx: CanvasRenderingContext2D,
    haveTarget: boolean,
    cx: number,
    cy: number,
    sx: number,
    sy: number,
    colInst: string,
    colHi: string,
    lineW: number
  ): void {
    ctx.lineWidth = lineW
    ctx.beginPath()
    if (haveTarget) {
      // Exact locked-target sight (src/hud.c L47-63):
      // 4 diagonal green triangles framing the center: (a,b)-(c,d)-(e,f) in each quadrant
      const a = 0x28 * sx
      const b = 0x0f * sy
      const c = 0x14 * sx
      const d = 0x1e * sy
      const e = 0x0a * sx
      const f = 7 * sy
      ctx.strokeStyle = colHi
      for (const sgnX of [-1, 1]) {
        for (const sgnY of [-1, 1]) {
          ctx.moveTo(cx + sgnX * a, cy + sgnY * b)
          ctx.lineTo(cx + sgnX * c, cy + sgnY * d)
          ctx.lineTo(cx + sgnX * e, cy + sgnY * f)
          ctx.closePath()
        }
      }
      ctx.stroke()
    } else {
      // No target: 4-arm crosshair with open center (src/hud.c L66-69)
      ctx.strokeStyle = colInst
      ctx.moveTo(cx, cy - 0x28 * sy)
      ctx.lineTo(cx, cy - 0x0c * sy)
      ctx.moveTo(cx, cy + 0x0c * sy)
      ctx.lineTo(cx, cy + 0x28 * sy)
      ctx.moveTo(cx + 0x10 * sx, cy)
      ctx.lineTo(cx + 0x30 * sx, cy)
      ctx.moveTo(cx - 0x30 * sx, cy)
      ctx.lineTo(cx - 0x10 * sx, cy)
      ctx.stroke()
    }
  }

  private drawGauges(
    ctx: CanvasRenderingContext2D,
    state: SinglePlayerWorldState,
    vh: number,
    sx: number,
    sy: number,
    colFrame: string,
    colHi: string,
    lineW: number,
    insetLeft = 0
  ): void {
    const padX = insetLeft + 16 * sx
    const bottomY = vh - 12 * sy
    const topY = bottomY - 128 * sy
    const zeroY = topY + 72 * sy // throttle 0 mark (144..0 above, 0..-112 below)

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    // V gauge axis & zero mark
    ctx.moveTo(padX, topY)
    ctx.lineTo(padX, bottomY)
    ctx.moveTo(padX, zeroY)
    ctx.lineTo(padX + 32 * sx, zeroY)
    // S gauge axis & bottom mark
    const sx0 = padX + 48 * sx
    ctx.moveTo(sx0, topY)
    ctx.lineTo(sx0, bottomY)
    ctx.moveTo(sx0, bottomY)
    ctx.lineTo(sx0 + 32 * sx, bottomY)
    ctx.stroke()

    // Labels V and S
    ctx.font = `700 ${Math.max(11, Math.round(11 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colFrame
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText('V', padX - 8 * sx, topY)
    ctx.fillText('S', sx0 - 8 * sx, topY)

    // V bar (throttle -112..144 mapped to +/- 0.5 px per unit)
    const vHeight = (state.player.throttle / 2) * sy
    ctx.strokeStyle = colHi
    ctx.fillStyle = 'rgba(85, 255, 85, 0.22)'
    if (vHeight !== 0) {
      const yStart = vHeight > 0 ? zeroY - vHeight : zeroY
      const h = Math.abs(vHeight)
      ctx.fillRect(padX + 8 * sx, yStart, 16 * sx, h)
      ctx.strokeRect(padX + 8 * sx, yStart, 16 * sx, h)
    }

    // S bar (shields 0..32 -> 4 px per shield)
    const sHeight = Math.max(0, state.player.shields) * 4 * sy
    if (sHeight > 0) {
      ctx.fillRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
      ctx.strokeRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
    }
  }

  private drawVelocityIndicator(
    ctx: CanvasRenderingContext2D,
    state: SinglePlayerWorldState,
    sx: number,
    sy: number,
    colFrame: string,
    colHi: string,
    lineW: number,
    insetLeft = 0
  ): void {
    const cx = insetLeft + 88 * sx
    const cy = 75 * sy

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    ctx.moveTo(cx - 72 * sx, cy)
    ctx.lineTo(cx + 72 * sx, cy)
    ctx.moveTo(cx, cy - 64 * sy)
    ctx.lineTo(cx, cy + 64 * sy)
    ctx.moveTo(cx - 64 * sx, cy + 32 * sy)
    ctx.lineTo(cx + 64 * sx, cy - 32 * sy)
    ctx.stroke()

    const velRaw = vec3ToLvec3(state.player.vel)
    const velMid: [number, number, number] = [
      lvec3MiddleWord(velRaw[0]),
      lvec3MiddleWord(velRaw[1]),
      lvec3MiddleWord(velRaw[2])
    ]
    const oriQ14 = orientationToQ14(state.player.ori)
    const vr = vec3DotQ14(velMid, oriQ14.right)
    const vu = vec3DotQ14(velMid, oriQ14.up)
    const vf = vec3DotQ14(velMid, oriQ14.fwd)

    const clamp = (v: number, lim: number): number => Math.max(-lim, Math.min(lim, v))
    const dx = clamp(vr >> 2, 70) * sx
    const dy = clamp(vu >> 2, 62) * sy
    const dz = clamp(vf >> 2, 62)

    ctx.strokeStyle = colHi
    ctx.lineWidth = lineW * 1.4
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + dx, cy)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx, cy + dy)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + dz * sx, cy - (dz / 2) * sy)
    ctx.stroke()
  }

  private drawRadar(
    ctx: CanvasRenderingContext2D,
    state: SinglePlayerWorldState,
    vw: number,
    vh: number,
    sx: number,
    sy: number,
    colFrame: string,
    lineW: number
  ): void {
    // Anchor radar bottom-right with 16-unit margin
    const rcx = vw - 88 * sx
    const rcy = vh - 46 * sy

    ctx.save()
    // Clip radar blips to a generous box around the trapezoid so diagonal outliers never escape
    ctx.beginPath()
    ctx.rect(rcx - 86 * sx, rcy - 56 * sy, 172 * sx, 98 * sy)
    ctx.clip()

    const line = (x0: number, y0: number, x1: number, y1: number): void => {
      ctx.moveTo(rcx + x0 * sx, rcy + y0 * sy)
      ctx.lineTo(rcx + x1 * sx, rcy + y1 * sy)
    }

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    // Outer trapezoid
    line(-0x50, 0x20, 0x50, 0x20)
    line(-0x32, -0x1c, 0x32, -0x1c)
    line(-0x50, 0x20, -0x32, -0x1c)
    line(0x50, 0x20, 0x32, -0x1c)
    // Center cross
    line(0, 0x20, 0, -0x1c)
    line(-0x40, 0, 0x40, 0)
    // Inner grid
    line(-0x28, 0x20, -0x19, -0x1c)
    line(0x28, 0x20, 0x19, -0x1c)
    line(-0x48, 0x10, 0x48, 0x10)
    line(-0x39, -0x0f, 0x39, -0x0f)
    ctx.stroke()

    const origRadarX = RADAR_CX_REL + SCREEN_ORIGIN_X
    const origRadarY = RADAR_CY_REL + SCREEN_ORIGIN_Y
    const zoom = state.player.radarZoom

    const drawBlip = (pos: [number, number, number], kind: 'alien' | 'pod' | 'enemy_missile' | 'satellite'): void => {
      const b = computeRadarBlip(state.player.pos, state.player.ori, pos, kind, zoom)
      if (!b) return
      const sx0 = rcx + (b.stalk[0][0] - origRadarX) * sx
      const sy0 = rcy + (b.stalk[0][1] - origRadarY) * sy
      const bx = rcx + (b.blip[0] - origRadarX) * sx
      const by = rcy + (b.blip[1] - origRadarY) * sy

      ctx.strokeStyle = ega(b.color)
      ctx.lineWidth = lineW
      ctx.beginPath()
      ctx.moveTo(sx0, sy0)
      ctx.lineTo(bx, by)
      const p = Math.max(2, 2.2 * sx)
      ctx.moveTo(bx - p, by)
      ctx.lineTo(bx + p, by)
      ctx.moveTo(bx, by - p)
      ctx.lineTo(bx, by + p)
      ctx.stroke()
    }

    for (const a of state.aliens) {
      if (a && a.state !== 'exploding') drawBlip(a.pos, 'alien')
    }
    for (const m of state.enemyMissiles) {
      if (m && m.state !== 'exploding') drawBlip(m.pos, 'enemy_missile')
    }
    for (const p of state.pods) {
      if (p && p.state !== 'exploding') drawBlip(p.pos, 'pod')
    }
    if (state.satellite && !state.satellite.exploding) {
      drawBlip(state.satellite.pos, 'satellite')
    }

    ctx.restore()
  }

  private drawScoreAndStatus(
    ctx: CanvasRenderingContext2D,
    state: SinglePlayerWorldState,
    level: number,
    vw: number,
    sx: number,
    sy: number,
    colInst: string,
    colHi: string,
    lineW: number
  ): void {
    const rightX = vw - 18 * sx
    const fontSize = Math.max(12, Math.round(12 * sy))
    ctx.font = `700 ${fontSize}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colInst
    ctx.textAlign = 'right'
    ctx.textBaseline = 'top'

    let y = 14 * sy
    const stepY = fontSize * 1.45

    ctx.fillText(`SCORE: ${String(state.player.score).padStart(6, ' ')}`, rightX, y)
    y += stepY
    ctx.fillText(`LEVEL: ${level}  ALIENS: ${state.aliensLeft}  PODS: ${state.podsLeft}`, rightX, y)
    y += stepY
    ctx.fillText(`MISSILES: ${state.player.missiles}`, rightX, y)
    y += stepY

    if (state.player.firePower > 0) {
      ctx.fillText('EXTRA FIRE POWER', rightX, y)
      y += fontSize * 1.15
      const barW = Math.min(128, (state.player.firePower / 256) * 128) * sx
      ctx.fillStyle = colHi
      ctx.fillRect(rightX - barW, y, barW, Math.max(3, lineW * 2))
      ctx.fillStyle = colInst
      y += 10 * sy
    }

    if (state.player.extraThrust > 0) {
      ctx.fillText('EXTRA THRUST', rightX, y)
      y += fontSize * 1.15
      const barW = Math.min(128, (state.player.extraThrust / 4096) * 128) * sx
      ctx.fillStyle = colHi
      ctx.fillRect(rightX - barW, y, barW, Math.max(3, lineW * 2))
    }
  }

  private drawDeathOverlay(
    ctx: CanvasRenderingContext2D,
    state: SinglePlayerWorldState,
    vw: number,
    vh: number,
    sy: number,
    colInst: string,
    colHi: string
  ): void {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `700 ${Math.max(20, Math.round(22 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colInst
    ctx.fillText('GAME OVER', vw / 2, vh / 2 - 10 * sy)

    if (state.player.deathCountdown <= 0) {
      ctx.font = `600 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
      ctx.fillStyle = colHi
      ctx.fillText('Press ENTER to continue', vw / 2, vh / 2 + 24 * sy)
    }
  }

  private drawMpGauges(
    ctx: CanvasRenderingContext2D,
    state: MultiplayerWorldState,
    vh: number,
    sx: number,
    sy: number,
    colFrame: string,
    colHi: string,
    lineW: number,
    insetLeft = 0
  ): void {
    const padX = insetLeft + 16 * sx
    const bottomY = vh - 12 * sy
    const topY = bottomY - 128 * sy
    const zeroY = topY + 72 * sy

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    ctx.moveTo(padX, topY)
    ctx.lineTo(padX, bottomY)
    ctx.moveTo(padX, zeroY)
    ctx.lineTo(padX + 32 * sx, zeroY)
    const sx0 = padX + 48 * sx
    if (!state.spectator) {
      ctx.moveTo(sx0, topY)
      ctx.lineTo(sx0, bottomY)
      ctx.moveTo(sx0, bottomY)
      ctx.lineTo(sx0 + 32 * sx, bottomY)
    }
    ctx.stroke()

    ctx.font = `700 ${Math.max(11, Math.round(11 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colFrame
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText('V', padX - 8 * sx, topY)
    if (!state.spectator) ctx.fillText('S', sx0 - 8 * sx, topY)

    const vHeight = (state.player.throttle / 2) * sy
    ctx.strokeStyle = colHi
    ctx.fillStyle = 'rgba(85, 255, 85, 0.22)'
    if (vHeight !== 0) {
      const yStart = vHeight > 0 ? zeroY - vHeight : zeroY
      ctx.fillRect(padX + 8 * sx, yStart, 16 * sx, Math.abs(vHeight))
      ctx.strokeRect(padX + 8 * sx, yStart, 16 * sx, Math.abs(vHeight))
    }

    if (!state.spectator) {
      const sHeight = Math.max(0, state.player.shields) * 4 * sy
      if (sHeight > 0) {
        ctx.fillRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
        ctx.strokeRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
      }
    }
  }

  private drawVelocityIndicatorFromPlayer(
    ctx: CanvasRenderingContext2D,
    player: MultiplayerWorldState['player'],
    sx: number,
    sy: number,
    colFrame: string,
    colHi: string,
    lineW: number,
    insetLeft = 0
  ): void {
    const cx = insetLeft + 88 * sx
    const cy = 75 * sy
    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    ctx.moveTo(cx - 72 * sx, cy)
    ctx.lineTo(cx + 72 * sx, cy)
    ctx.moveTo(cx, cy - 64 * sy)
    ctx.lineTo(cx, cy + 64 * sy)
    ctx.moveTo(cx - 64 * sx, cy + 32 * sy)
    ctx.lineTo(cx + 64 * sx, cy - 32 * sy)
    ctx.stroke()

    const velRaw = vec3ToLvec3(player.vel)
    const velMid: [number, number, number] = [
      lvec3MiddleWord(velRaw[0]),
      lvec3MiddleWord(velRaw[1]),
      lvec3MiddleWord(velRaw[2])
    ]
    const oriQ14 = orientationToQ14(player.ori)
    const vr = vec3DotQ14(velMid, oriQ14.right)
    const vu = vec3DotQ14(velMid, oriQ14.up)
    const vf = vec3DotQ14(velMid, oriQ14.fwd)

    const clamp = (v: number, lim: number): number => Math.max(-lim, Math.min(lim, v))
    const dx = clamp(vr >> 2, 70) * sx
    const dy = clamp(vu >> 2, 62) * sy
    const dz = clamp(vf >> 2, 62)

    ctx.strokeStyle = colHi
    ctx.lineWidth = lineW * 1.4
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + dx, cy)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx, cy + dy)
    ctx.moveTo(cx, cy)
    ctx.lineTo(cx + dz * sx, cy - (dz / 2) * sy)
    ctx.stroke()
  }

  private drawMpRadar(
    ctx: CanvasRenderingContext2D,
    state: MultiplayerWorldState,
    vw: number,
    vh: number,
    sx: number,
    sy: number,
    colFrame: string,
    lineW: number
  ): void {
    const rcx = vw - 88 * sx
    const rcy = vh - 46 * sy

    ctx.save()
    ctx.beginPath()
    ctx.rect(rcx - 86 * sx, rcy - 56 * sy, 172 * sx, 98 * sy)
    ctx.clip()

    const line = (x0: number, y0: number, x1: number, y1: number): void => {
      ctx.moveTo(rcx + x0 * sx, rcy + y0 * sy)
      ctx.lineTo(rcx + x1 * sx, rcy + y1 * sy)
    }

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    line(-0x50, 0x20, 0x50, 0x20)
    line(-0x32, -0x1c, 0x32, -0x1c)
    line(-0x50, 0x20, -0x32, -0x1c)
    line(0x50, 0x20, 0x32, -0x1c)
    line(0, 0x20, 0, -0x1c)
    line(-0x40, 0, 0x40, 0)
    line(-0x28, 0x20, -0x19, -0x1c)
    line(0x28, 0x20, 0x19, -0x1c)
    line(-0x48, 0x10, 0x48, 0x10)
    line(-0x39, -0x0f, 0x39, -0x0f)
    ctx.stroke()

    const origRadarX = RADAR_CX_REL + SCREEN_ORIGIN_X
    const origRadarY = RADAR_CY_REL + SCREEN_ORIGIN_Y
    const blips = computeMultiplayerRadarBlips(state, UI_COLORS_NORMAL.satellite)

    for (const item of blips) {
      const b = item.blip
      const sx0 = rcx + (b.stalk[0][0] - origRadarX) * sx
      const sy0 = rcy + (b.stalk[0][1] - origRadarY) * sy
      const bx = rcx + (b.blip[0] - origRadarX) * sx
      const by = rcy + (b.blip[1] - origRadarY) * sy

      ctx.strokeStyle = ega(item.colorIdx)
      ctx.lineWidth = lineW
      ctx.beginPath()
      ctx.moveTo(sx0, sy0)
      ctx.lineTo(bx, by)
      const p = Math.max(2, 2.2 * sx)
      ctx.moveTo(bx - p, by)
      ctx.lineTo(bx + p, by)
      ctx.moveTo(bx, by - p)
      ctx.lineTo(bx, by + p)
      ctx.stroke()
    }

    ctx.restore()
  }

  private drawMpStatus(
    ctx: CanvasRenderingContext2D,
    state: MultiplayerWorldState,
    opts: MpHudRenderOptions,
    vw: number,
    sx: number,
    sy: number,
    colInst: string,
    colHi: string,
    lineW: number
  ): void {
    const rightX = vw - 18 * sx
    const fontSize = Math.max(12, Math.round(12 * sy))
    ctx.font = `700 ${fontSize}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colInst
    ctx.textAlign = 'right'
    ctx.textBaseline = 'top'

    let y = 14 * sy
    const stepY = fontSize * 1.4

    if (state.spectator) {
      ctx.fillStyle = ega(11)
      ctx.fillText(`SPECTATING · ${opts.roomName}`, rightX, y)
      ctx.fillStyle = colInst
      y += stepY
    } else {
      ctx.fillText(`SCORE: ${String(state.player.score).padStart(6, ' ')}`, rightX, y)
      y += stepY

      const cloakTime = state.player.cloakTime ?? 0
      if (cloakTime > 0) {
        ctx.fillText(state.player.cloakOn ? 'CLOAK ACTIVE' : 'CLOAK READY', rightX, y)
        y += fontSize * 1.15
        const barW = Math.min(128, cloakTime / 4) * sx
        ctx.fillStyle = colHi
        ctx.fillRect(rightX - barW, y, barW, Math.max(3, lineW * 2))
        ctx.fillStyle = colInst
        y += 10 * sy
      }

      if (state.player.firePower > 0) {
        ctx.fillText('EXTRA FIRE POWER', rightX, y)
        y += fontSize * 1.15
        const barW = Math.min(128, (state.player.firePower / 64) * 128) * sx
        ctx.fillStyle = colHi
        ctx.fillRect(rightX - barW, y, barW, Math.max(3, lineW * 2))
        ctx.fillStyle = colInst
        y += 10 * sy
      }

      if (state.player.extraThrust > 0) {
        ctx.fillText('EXTRA THRUST', rightX, y)
        y += fontSize * 1.15
        const barW = Math.min(128, (state.player.extraThrust / 1024) * 128) * sx
        ctx.fillStyle = colHi
        ctx.fillRect(rightX - barW, y, barW, Math.max(3, lineW * 2))
        ctx.fillStyle = colInst
        y += 10 * sy
      }
    }

    // Compact live player scoreboard
    const speakingSet = opts.voice ? new Set(opts.voice.speakingPeers) : null
    const mutedSet = opts.voice ? new Set(opts.voice.mutedPeers) : null
    const deafened = Boolean(opts.voice?.deafened)
    ctx.font = `600 ${Math.max(11, Math.round(10.5 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    for (let slot = 0; slot < 4; slot++) {
      if (!state.spectator && slot === state.mySlot) {
        const prefix = opts.voice?.selfSpeaking ? '● ' : ''
        ctx.fillStyle = colHi
        ctx.fillText(`${prefix}P${slot + 1} ${state.name} (YOU): ${state.player.score}`, rightX, y)
        y += fontSize * 1.25
      } else {
        const p = state.peers[slot]
        if (p) {
          const isMuted = mutedSet?.has(p.peerId) ?? false
          const prefix = !deafened && !isMuted && speakingSet?.has(p.peerId) ? '● ' : ''
          const rtt = opts.peerRttMs?.[slot]
          const rttTag = rtt !== null && rtt !== undefined ? ` [${rtt}ms]` : ''
          ctx.fillStyle = ega(MP_SLOT_RADAR_COLORS[slot] ?? 10)
          const statusSuffix = p.status === 2 ? ' [AWAY]' : p.status === 1 ? ' [DEAD]' : ''
          const mutedSuffix = isMuted ? ' [MUTED]' : ''
          ctx.fillText(
            `${prefix}P${slot + 1} ${p.name}${rttTag}${statusSuffix}${mutedSuffix}: ${p.score}`,
            rightX,
            y
          )
          y += fontSize * 1.25
        }
      }
    }

    if (opts.voice) {
      const v = opts.voice
      let micLabel = 'MIC: OFF'
      let micColor = ega(8)
      if (v.micStatus === 'live') {
        micLabel = v.selfSpeaking ? '● MIC: LIVE' : 'MIC: LIVE'
        micColor = ega(10)
      } else if (v.micStatus === 'muted') {
        micLabel = 'MIC: MUTED'
        micColor = ega(7)
      } else if (v.micStatus === 'requesting') {
        micLabel = 'MIC: ...'
        micColor = ega(14)
      } else if (v.micStatus === 'error') {
        micLabel = 'MIC: ERR'
        micColor = ega(12)
      }
      if (v.deafened) {
        micLabel += ' · DEAF'
      }
      ctx.fillStyle = micColor
      ctx.fillText(micLabel, rightX, y)
      y += fontSize * 1.25

      if (v.autoplayBlocked) {
        ctx.fillStyle = ega(14)
        ctx.fillText('CLICK TO ENABLE VOICE', rightX, y)
        y += fontSize * 1.25
      }

      if (!deafened && opts.extraSpeakers && opts.extraSpeakers.length > 0) {
        ctx.fillStyle = ega(11)
        const shown = opts.extraSpeakers.slice(0, 2)
        for (const name of shown) {
          ctx.fillText(`● ${name}`, rightX, y)
          y += fontSize * 1.2
        }
      }
    }
  }
}
