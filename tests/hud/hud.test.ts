import { describe, expect, it } from 'vitest'
import { SinglePlayerCampaign } from '../../src/app/campaign'
import { EGA_PALETTE } from '../../src/assets/palette'
import { applyRemotePeerSnapshot, createMultiplayerWorld } from '../../src/core/multiplayer'
import { BorlandLcgRng } from '../../src/core/rng'
import { CockpitHud, type HudSurface } from '../../src/hud/hud'
import { projectVoiceView } from '../../src/net/room-voice'

interface RecordedText {
  text: string
  x: number
  y: number
}

function makeFakeHudTarget(dpr?: number) {
  const texts: RecordedText[] = []
  const strokeStyles: string[] = []
  const fillRects: { x: number; y: number; w: number; h: number }[] = []
  let saves = 0
  let restores = 0
  let closePaths = 0
  let removed = false

  const canvas: HudSurface = {
    width: 0,
    height: 0,
    style: { left: '', top: '', width: '', height: '' },
    remove() {
      removed = true
    }
  }

  let curStroke = ''
  const ctx = {
    save() {
      saves += 1
    },
    restore() {
      restores += 1
    },
    scale() {},
    clearRect() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    closePath() {
      closePaths += 1
    },
    stroke() {
      strokeStyles.push(curStroke)
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fillRects.push({ x, y, w, h })
    },
    strokeRect() {},
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y })
    },
    font: '',
    fillStyle: '',
    get strokeStyle() {
      return curStroke
    },
    set strokeStyle(v: string) {
      curStroke = v
    },
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'top'
  } as unknown as CanvasRenderingContext2D

  const hud = new CockpitHud({
    canvas,
    ctx,
    ...(dpr !== undefined ? { getDpr: () => dpr } : {})
  })

  return {
    hud,
    canvas,
    texts,
    strokeStyles,
    fillRects,
    getSaves: () => saves,
    getRestores: () => restores,
    getClosePaths: () => closePaths,
    isRemoved: () => removed,
    reset() {
      texts.length = 0
      strokeStyles.length = 0
      fillRects.length = 0
      saves = 0
      restores = 0
      closePaths = 0
    }
  }
}

describe('hud/hud CockpitHud (in-process canvas seam & unified SP/MP instruments)', () => {
  it('defaults DPR to 1 when getDpr is omitted without window, clamps DPR to 2, and balances save/restore', () => {
    const tDefault = makeFakeHudTarget()
    const camp = new SinglePlayerCampaign(new BorlandLcgRng(1))
    camp.startNewGame(1, false)
    const sp = camp.world!
    tDefault.hud.render(sp, {
      level: 1,
      activeMessage: null,
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      viewport: { x: 10, y: 20, width: 640, height: 480 }
    })
    expect(tDefault.canvas.width).toBe(640)
    expect(tDefault.canvas.height).toBe(480)
    expect(tDefault.canvas.style.left).toBe('10px')
    expect(tDefault.canvas.style.top).toBe('20px')
    expect(tDefault.getSaves()).toBe(tDefault.getRestores())
    expect(tDefault.getSaves()).toBeGreaterThan(0)

    const tHighDpr = makeFakeHudTarget(3)
    tHighDpr.hud.render(sp, {
      level: 1,
      activeMessage: null,
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      viewport: { x: 0, y: 0, width: 400, height: 300 }
    })
    // Clamped to max DPR 2
    expect(tHighDpr.canvas.width).toBe(800)
    expect(tHighDpr.canvas.height).toBe(600)
    tHighDpr.hud.dispose()
    expect(tHighDpr.isRemoved()).toBe(true)
  })

  it('renders single-player status, powerup bars, locked sight vs lines mode, timed message, and death banner', () => {
    const t = makeFakeHudTarget(1)
    const camp = new SinglePlayerCampaign(new BorlandLcgRng(42))
    camp.startNewGame(2, false)
    const sp = camp.world!
    sp.player.score = 1250
    sp.player.firePower = 128
    sp.player.extraThrust = 2048
    sp.haveTarget = true
    sp.messageTimer = 10

    t.hud.render(sp, {
      level: 2,
      activeMessage: 'LEVEL 2 READY',
      graphicsMode: 'polygons',
      mouseEnabled: true,
      mouseX: 320,
      mouseY: 175,
      insetLeft: 40,
      insetRight: 30,
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    const labels = t.texts.map((x) => x.text)
    expect(labels.some((s) => s.includes('SCORE:') && s.includes('1250'))).toBe(true)
    expect(labels.some((s) => s.includes('LEVEL: 2'))).toBe(true)
    expect(labels).toContain('EXTRA FIRE POWER')
    expect(labels).toContain('EXTRA THRUST')
    expect(labels).toContain('LEVEL 2 READY')
    expect(labels).toContain('V')
    expect(labels).toContain('S')
    // Locked target draws 4 diagonal triangles (4 closePath calls)
    expect(t.getClosePaths()).toBe(4)
    // Right inset shifts SCORE text left from vw - 18*sx
    const scoreX = t.texts.find((x) => x.text.startsWith('SCORE:'))!.x
    expect(scoreX).toBeLessThan(800 - 30)
    // Left inset shifts V gauge label right past insetLeft
    const vLabelX = t.texts.find((x) => x.text === 'V')!.x
    expect(vLabelX).toBeGreaterThan(40)
    expect(t.getSaves()).toBe(t.getRestores())

    // Lines mode hides velocity indicator (2 fewer strokes than polygons mode)
    const strokesPolygons = t.strokeStyles.length
    t.reset()
    t.hud.render(sp, {
      level: 2,
      activeMessage: null,
      graphicsMode: 'lines',
      mouseEnabled: true,
      mouseX: 320,
      mouseY: 175,
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(t.strokeStyles.length).toBe(strokesPolygons - 2)

    // Death overlay returns early with balanced save/restore
    t.reset()
    sp.player.shields = 0
    sp.player.deathCountdown = 0
    t.hud.render(sp, {
      level: 2,
      activeMessage: null,
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(t.texts.map((x) => x.text)).toContain('GAME OVER')
    expect(t.texts.map((x) => x.text)).toContain('Press ENTER to continue')
    expect(t.getSaves()).toBe(t.getRestores())
  })

  it('renders multiplayer paired radar colors (slot 2/3 blue), cloak/powerup bars, spectator mode, and death banner', () => {
    const t = makeFakeHudTarget(1)
    const mp = createMultiplayerWorld('self-id', 0, false, 'Alpha')
    mp.player.cloakTime = 256
    mp.player.cloakOn = true
    mp.player.firePower = 32
    mp.player.extraThrust = 512
    mp.messageTimer = 10
    mp.activeMessage = 'CLOAK ENGAGED'

    // Place a peer in slot 2 (blue radar color = EGA_PALETTE[9]) directly ahead of player
    applyRemotePeerSnapshot(mp, 'peer-slot2', 'BluePilot', {
      slot: 2,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 300,
      pos: [mp.player.pos[0], mp.player.pos[1], mp.player.pos[2] + 400],
      vel: [0, 0, 0],
      ori: { fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0],
      shots: []
    })

    t.hud.renderMultiplayer(mp, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'dogfight-1',
      peerRttMs: [null, null, 42, null],
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    const labels = t.texts.map((x) => x.text)
    expect(labels).toContain('CLOAK ACTIVE')
    expect(labels).toContain('EXTRA FIRE POWER')
    expect(labels).toContain('EXTRA THRUST')
    expect(labels).toContain('CLOAK ENGAGED')
    expect(labels.some((s) => s.includes('P3 BluePilot [42ms]: 300'))).toBe(true)
    // Slot 2 radar blip must stroke in EGA_PALETTE[9] (paired blue), NOT EGA_PALETTE[10] (green)
    expect(t.strokeStyles).toContain(EGA_PALETTE[9])
    expect(t.getSaves()).toBe(t.getRestores())

    // Killed player shows killer name & respawn prompt with balanced save/restore
    t.reset()
    mp.player.shields = 0
    mp.player.deathCountdown = 0
    mp.killerName = 'BluePilot'
    t.hud.renderMultiplayer(mp, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'dogfight-1',
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(t.texts.map((x) => x.text)).toContain('You were killed by BluePilot')
    expect(t.texts.map((x) => x.text)).toContain('Press ENTER to respawn')
    expect(t.getSaves()).toBe(t.getRestores())

    // Spectator hides S gauge and shows SPECTATING header
    t.reset()
    const spec = createMultiplayerWorld('spec-id', -1, true, 'Watcher')
    t.hud.renderMultiplayer(spec, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'dogfight-1',
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    const specLabels = t.texts.map((x) => x.text)
    expect(specLabels).toContain('SPECTATING · dogfight-1')
    expect(specLabels).toContain('V')
    expect(specLabels).not.toContain('S')
    expect(t.getSaves()).toBe(t.getRestores())

    // Meshpost 0.7.0 micStopReason: 'ended' shows MIC: LOST while manual 'stopped' shows MIC: OFF
    t.reset()
    t.hud.renderMultiplayer(spec, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'dogfight-1',
      voice: projectVoiceView({
        micStatus: 'off',
        micError: null,
        micStopReason: 'ended',
        deviceId: null,
        autoplayBlocked: false,
        deafened: false,
        volume: 1,
        selfSpeaking: false,
        remotePeers: [],
        speakingPeers: [],
        mutedPeers: [],
        peerVolumes: {}
      }),
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(t.texts.map((x) => x.text)).toContain('MIC: LOST')

    t.reset()
    t.hud.renderMultiplayer(spec, {
      graphicsMode: 'polygons',
      mouseEnabled: false,
      mouseX: 0,
      mouseY: 0,
      roomName: 'dogfight-1',
      voice: projectVoiceView({
        micStatus: 'off',
        micError: null,
        micStopReason: 'stopped',
        deviceId: null,
        autoplayBlocked: false,
        deafened: false,
        volume: 1,
        selfSpeaking: false,
        remotePeers: [],
        speakingPeers: [],
        mutedPeers: [],
        peerVolumes: {}
      }),
      viewport: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(t.texts.map((x) => x.text)).toContain('MIC: OFF')
  })
})
