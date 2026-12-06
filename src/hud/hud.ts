/**
 * High-DPI 2D Canvas cockpit instruments & HUD overlay (ch15-instruments.html).
 *
 * - Scales instrument clusters with 4:3-equivalent aspect ratio anchored to viewport
 *   edges/center in Widescreen mode (no horizontal stretching).
 * - Uses src/core/radar.ts computeRadarBlip() and clips blips to the radar box.
 * - Hides the 3-axis velocity indicator in Lines graphics mode.
 */

import { EGA_PALETTE, UI_COLORS_NORMAL } from '../assets/palette'
import { RADAR_CX_REL, RADAR_CY_REL, SCREEN_ORIGIN_X, SCREEN_ORIGIN_Y } from '../core/constants'
import { lvec3MiddleWord, orientationToQ14, vec3DotQ14, vec3ToLvec3 } from '../core/math'
import {
  computeMultiplayerRadarBlips,
  MP_SLOT_RADAR_COLORS,
  type MultiplayerWorldState
} from '../core/multiplayer'
import { computeRadarBlip } from '../core/radar'
import type { Orientation, RadarBlipResult, SinglePlayerWorldState, Vec3 } from '../core/types'
import type { VoiceView } from '../net/room-voice'
import type { GraphicsMode } from '../render/meshes'

export interface HudViewport {
  x: number
  y: number
  width: number
  height: number
}

export interface HudSurface {
  width: number
  height: number
  style: {
    left: string
    top: string
    width: string
    height: string
  }
  remove(): void
}

export interface HudTarget {
  canvas: HudSurface
  ctx: CanvasRenderingContext2D
  getDpr?: () => number
}

export interface HudRenderOptions {
  level: number
  activeMessage: string | null
  graphicsMode: GraphicsMode
  mouseEnabled: boolean
  mouseX: number
  mouseY: number
  insetLeft?: number
  insetRight?: number
  viewport: HudViewport
}

export interface MpHudRenderOptions {
  graphicsMode: GraphicsMode
  mouseEnabled: boolean
  mouseX: number
  mouseY: number
  roomName: string
  peerRttMs?: readonly (number | null)[]
  voice?: VoiceView
  extraSpeakers?: readonly string[]
  insetLeft?: number
  insetRight?: number
  viewport: HudViewport
}

interface HudFrame {
  ctx: CanvasRenderingContext2D
  vw: number
  vh: number
  sx: number
  sy: number
  lineW: number
  colFrame: string
  colInst: string
  colHi: string
  inL: number
  rightEdge: number
}

interface ColoredRadarBlip {
  readonly blip: RadarBlipResult
  readonly colorIdx: number
}

interface CockpitInstrumentsInput {
  haveTarget: boolean
  graphicsMode: GraphicsMode
  mouseEnabled: boolean
  mouseX: number
  mouseY: number
  throttle: number
  shields: number
  showShields: boolean
  vel: Vec3
  ori: Orientation
  blips: readonly ColoredRadarBlip[]
  timedMessage: string | null
}

function ega(idx: number): string {
  return EGA_PALETTE[idx & 15] ?? '#FFFFFF'
}

function clamp(v: number, lim: number): number {
  return Math.max(-lim, Math.min(lim, v))
}

function collectSinglePlayerRadarBlips(state: SinglePlayerWorldState): ColoredRadarBlip[] {
  const out: ColoredRadarBlip[] = []
  const zoom = state.player.radarZoom
  const push = (pos: Vec3, kind: 'alien' | 'pod' | 'enemy_missile' | 'satellite'): void => {
    const blip = computeRadarBlip(state.player.pos, state.player.ori, pos, kind, zoom)
    if (blip) out.push({ blip, colorIdx: blip.color })
  }
  for (const a of state.aliens) {
    if (a && a.state !== 'exploding') push(a.pos, 'alien')
  }
  for (const m of state.enemyMissiles) {
    if (m && m.state !== 'exploding') push(m.pos, 'enemy_missile')
  }
  for (const p of state.pods) {
    if (p && p.state !== 'exploding') push(p.pos, 'pod')
  }
  if (state.satellite && !state.satellite.exploding) {
    push(state.satellite.pos, 'satellite')
  }
  return out
}

export class CockpitHud {
  readonly canvas: HudSurface
  private readonly ctx: CanvasRenderingContext2D
  private readonly getDpr: () => number

  constructor(containerOrTarget: HTMLElement | HudTarget) {
    if ('ctx' in containerOrTarget) {
      this.canvas = containerOrTarget.canvas
      this.ctx = containerOrTarget.ctx
      this.getDpr = containerOrTarget.getDpr ?? (() => 1)
      return
    }
    const canvas = document.createElement('canvas')
    canvas.className = 'nw-canvas-hud'
    containerOrTarget.appendChild(canvas)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for HUD')
    }
    this.canvas = canvas
    this.ctx = ctx
    this.getDpr = () => window.devicePixelRatio || 1
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  render(state: SinglePlayerWorldState, opts: HudRenderOptions): void {
    const frame = this.prepareFrame(opts.viewport, opts.insetLeft, opts.insetRight)
    try {
      this.drawSinglePlayerStatus(frame, state, opts.level)
      if (state.player.shields <= 0) {
        this.drawDeathBanner(
          frame,
          'GAME OVER',
          state.player.deathCountdown <= 0 ? 'Press ENTER to continue' : null,
          22,
          20
        )
        return
      }
      this.drawCockpitInstruments(frame, {
        haveTarget: state.haveTarget,
        graphicsMode: opts.graphicsMode,
        mouseEnabled: opts.mouseEnabled,
        mouseX: opts.mouseX,
        mouseY: opts.mouseY,
        throttle: state.player.throttle,
        shields: state.player.shields,
        showShields: true,
        vel: state.player.vel,
        ori: state.player.ori,
        blips: collectSinglePlayerRadarBlips(state),
        timedMessage: state.messageTimer > 0 ? opts.activeMessage : null
      })
    } finally {
      frame.ctx.restore()
    }
  }

  /** Render multiplayer HUD: paired radar colors (10/10/9/9), Cloak bar, spectator HUD, scoreboard. */
  renderMultiplayer(state: MultiplayerWorldState, opts: MpHudRenderOptions): void {
    const frame = this.prepareFrame(opts.viewport, opts.insetLeft, opts.insetRight)
    try {
      this.drawMpStatus(frame, state, opts)
      if (!state.spectator && state.player.shields <= 0) {
        const headline = state.killerName
          ? `You were killed by ${state.killerName}`
          : 'YOU WERE DESTROYED'
        this.drawDeathBanner(
          frame,
          headline,
          state.player.deathCountdown <= 0 ? 'Press ENTER to respawn' : null,
          20,
          18
        )
        return
      }
      this.drawCockpitInstruments(frame, {
        haveTarget: false,
        graphicsMode: opts.graphicsMode,
        mouseEnabled: opts.mouseEnabled,
        mouseX: opts.mouseX,
        mouseY: opts.mouseY,
        throttle: state.player.throttle,
        shields: state.player.shields,
        showShields: !state.spectator,
        vel: state.player.vel,
        ori: state.player.ori,
        blips: computeMultiplayerRadarBlips(state, UI_COLORS_NORMAL.satellite),
        timedMessage: state.messageTimer > 0 ? state.activeMessage : null
      })
    } finally {
      frame.ctx.restore()
    }
  }

  dispose(): void {
    this.canvas.remove()
  }

  private prepareFrame(viewport: HudViewport, insetLeft = 0, insetRight = 0): HudFrame {
    const dpr = Math.min(this.getDpr() || 1, 2)
    const { x: vx, y: vy, width: vw, height: vh } = viewport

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
    const sx = (baseH * 4) / 3 / 640
    return {
      ctx,
      vw,
      vh,
      sx,
      sy,
      lineW: Math.max(1.25, sy * 1.1),
      colFrame: ega(UI_COLORS_NORMAL.frame),
      colInst: ega(UI_COLORS_NORMAL.instruments),
      colHi: ega(UI_COLORS_NORMAL.highlight),
      inL: insetLeft,
      rightEdge: vw - insetRight
    }
  }

  private drawCockpitInstruments(frame: HudFrame, input: CockpitInstrumentsInput): void {
    this.drawSight(frame, input.haveTarget)
    if (input.mouseEnabled) {
      this.drawMousePointer(frame, input.mouseX, input.mouseY)
    }
    this.drawGauges(frame, input.throttle, input.shields, input.showShields)
    // Velocity indicator hidden in Lines graphics mode (ch15-instruments.html L542)
    if (input.graphicsMode !== 'lines') {
      this.drawVelocityIndicator(frame, input.vel, input.ori)
    }
    this.drawRadar(frame, input.blips)
    if (input.timedMessage) {
      this.drawTimedMessage(frame, input.timedMessage)
    }
  }

  private drawSight(frame: HudFrame, haveTarget: boolean): void {
    const { ctx, vw, vh, sx, sy, colInst, colHi, lineW } = frame
    const cx = vw / 2
    const cy = vh / 2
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

  private drawMousePointer(frame: HudFrame, mouseX: number, mouseY: number): void {
    const { ctx, vw, vh, sx, sy, colInst, lineW } = frame
    const mx = vw / 2 + (mouseX - SCREEN_ORIGIN_X) * sx
    const my = vh / 2 + (mouseY - SCREEN_ORIGIN_Y) * sy
    // 8x8 pointer box with top-left at (mouseX, mouseY) (hud.c L77-84)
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

  private drawGauges(
    frame: HudFrame,
    throttle: number,
    shields: number,
    showShields: boolean
  ): void {
    const { ctx, vh, sx, sy, colFrame, colHi, lineW, inL } = frame
    const padX = inL + 16 * sx
    const bottomY = vh - 12 * sy
    const topY = bottomY - 128 * sy
    const zeroY = topY + 72 * sy // throttle 0 mark (144..0 above, 0..-112 below)
    const sx0 = padX + 48 * sx

    ctx.strokeStyle = colFrame
    ctx.lineWidth = lineW
    ctx.beginPath()
    ctx.moveTo(padX, topY)
    ctx.lineTo(padX, bottomY)
    ctx.moveTo(padX, zeroY)
    ctx.lineTo(padX + 32 * sx, zeroY)
    if (showShields) {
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
    if (showShields) ctx.fillText('S', sx0 - 8 * sx, topY)

    // V bar (throttle -112..144 mapped to +/- 0.5 px per unit)
    const vHeight = (throttle / 2) * sy
    ctx.strokeStyle = colHi
    ctx.fillStyle = 'rgba(85, 255, 85, 0.22)'
    if (vHeight !== 0) {
      const yStart = vHeight > 0 ? zeroY - vHeight : zeroY
      const h = Math.abs(vHeight)
      ctx.fillRect(padX + 8 * sx, yStart, 16 * sx, h)
      ctx.strokeRect(padX + 8 * sx, yStart, 16 * sx, h)
    }

    // S bar (shields 0..32 -> 4 px per shield)
    if (showShields) {
      const sHeight = Math.max(0, shields) * 4 * sy
      if (sHeight > 0) {
        ctx.fillRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
        ctx.strokeRect(sx0 + 8 * sx, bottomY - sHeight, 16 * sx, sHeight)
      }
    }
  }

  private drawVelocityIndicator(frame: HudFrame, vel: Vec3, ori: Orientation): void {
    const { ctx, sx, sy, colFrame, colHi, lineW, inL } = frame
    const cx = inL + 88 * sx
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

    const velRaw = vec3ToLvec3(vel)
    const velMid: [number, number, number] = [
      lvec3MiddleWord(velRaw[0]),
      lvec3MiddleWord(velRaw[1]),
      lvec3MiddleWord(velRaw[2])
    ]
    const oriQ14 = orientationToQ14(ori)
    const vr = vec3DotQ14(velMid, oriQ14.right)
    const vu = vec3DotQ14(velMid, oriQ14.up)
    const vf = vec3DotQ14(velMid, oriQ14.fwd)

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

  private drawRadar(frame: HudFrame, blips: readonly ColoredRadarBlip[]): void {
    const { ctx, rightEdge, vh, sx, sy, colFrame, lineW } = frame
    const rcx = rightEdge - 88 * sx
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
    const p = Math.max(2, 2.2 * sx)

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
      ctx.moveTo(bx - p, by)
      ctx.lineTo(bx + p, by)
      ctx.moveTo(bx, by - p)
      ctx.lineTo(bx, by + p)
      ctx.stroke()
    }

    ctx.restore()
  }

  private drawStatusBar(
    frame: HudFrame,
    rightX: number,
    y: number,
    fontSize: number,
    label: string,
    ratio: number
  ): number {
    const { ctx, sx, sy, colInst, colHi, lineW } = frame
    ctx.fillText(label, rightX, y)
    const barY = y + fontSize * 1.15
    const barW = Math.min(1, Math.max(0, ratio)) * 128 * sx
    ctx.fillStyle = colHi
    ctx.fillRect(rightX - barW, barY, barW, Math.max(3, lineW * 2))
    ctx.fillStyle = colInst
    return barY + 10 * sy
  }

  private drawTimedMessage(frame: HudFrame, message: string): void {
    const { ctx, vw, vh, sy, colHi } = frame
    ctx.font = `700 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colHi
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(message, vw / 2, vh / 2 - 80 * sy)
  }

  private drawDeathBanner(
    frame: HudFrame,
    headline: string,
    prompt: string | null,
    headlineScale: number,
    headlineMin: number
  ): void {
    const { ctx, vw, vh, sy, colInst, colHi } = frame
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `700 ${Math.max(headlineMin, Math.round(headlineScale * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    ctx.fillStyle = colInst
    ctx.fillText(headline, vw / 2, vh / 2 - 10 * sy)

    if (prompt) {
      ctx.font = `600 ${Math.max(13, Math.round(13 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
      ctx.fillStyle = colHi
      ctx.fillText(prompt, vw / 2, vh / 2 + 24 * sy)
    }
  }

  private drawSinglePlayerStatus(
    frame: HudFrame,
    state: SinglePlayerWorldState,
    level: number
  ): void {
    const { ctx, rightEdge, sx, sy, colInst } = frame
    const rightX = rightEdge - 18 * sx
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
      y = this.drawStatusBar(
        frame,
        rightX,
        y,
        fontSize,
        'EXTRA FIRE POWER',
        state.player.firePower / 256
      )
    }
    if (state.player.extraThrust > 0) {
      this.drawStatusBar(
        frame,
        rightX,
        y,
        fontSize,
        'EXTRA THRUST',
        state.player.extraThrust / 4096
      )
    }
  }

  private drawMpStatus(
    frame: HudFrame,
    state: MultiplayerWorldState,
    opts: MpHudRenderOptions
  ): void {
    const { ctx, rightEdge, sx, sy, colInst, colHi } = frame
    const rightX = rightEdge - 18 * sx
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
        y = this.drawStatusBar(
          frame,
          rightX,
          y,
          fontSize,
          state.player.cloakOn ? 'CLOAK ACTIVE' : 'CLOAK READY',
          cloakTime / 512
        )
      }
      if (state.player.firePower > 0) {
        y = this.drawStatusBar(
          frame,
          rightX,
          y,
          fontSize,
          'EXTRA FIRE POWER',
          state.player.firePower / 64
        )
      }
      if (state.player.extraThrust > 0) {
        y = this.drawStatusBar(
          frame,
          rightX,
          y,
          fontSize,
          'EXTRA THRUST',
          state.player.extraThrust / 1024
        )
      }
    }

    // Compact live player scoreboard
    const voice = opts.voice
    const deafened = Boolean(voice?.deafened)
    ctx.font = `600 ${Math.max(11, Math.round(10.5 * sy))}px "JetBrains Mono", "SF Mono", Menlo, monospace`
    for (let slot = 0; slot < 4; slot++) {
      if (!state.spectator && slot === state.mySlot) {
        const prefix = voice?.selfSpeaking ? '● ' : ''
        ctx.fillStyle = colHi
        ctx.fillText(`${prefix}P${slot + 1} ${state.name} (YOU): ${state.player.score}`, rightX, y)
        y += fontSize * 1.25
      } else {
        const p = state.peers[slot]
        if (p) {
          const isMuted = voice?.mutedPeerSet.has(p.peerId) ?? false
          const prefix = voice?.audibleSpeakingSet.has(p.peerId) ? '● ' : ''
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

    if (voice) {
      let micLabel = 'MIC: OFF'
      let micColor = ega(8)
      if (voice.micStatus === 'live') {
        micLabel = voice.selfSpeaking ? '● MIC: LIVE' : 'MIC: LIVE'
        micColor = ega(10)
      } else if (voice.micStatus === 'muted') {
        micLabel = 'MIC: MUTED'
        micColor = ega(7)
      } else if (voice.micStatus === 'requesting') {
        micLabel = 'MIC: ...'
        micColor = ega(14)
      } else if (voice.micStatus === 'error') {
        micLabel = 'MIC: ERR'
        micColor = ega(12)
      } else if (voice.micStatus === 'off' && voice.micStopReason === 'ended') {
        micLabel = 'MIC: LOST'
        micColor = ega(14)
      }
      if (voice.deafened) {
        micLabel += ' · DEAF'
      }
      ctx.fillStyle = micColor
      ctx.fillText(micLabel, rightX, y)
      y += fontSize * 1.25

      if (voice.autoplayBlocked) {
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
