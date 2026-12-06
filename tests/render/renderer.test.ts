// @vitest-environment happy-dom

import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EGA_PALETTE, UI_COLORS_NORMAL } from '../../src/assets/palette'
import {
  applyRemotePeerSnapshot,
  createMultiplayerWorld,
  MP_SPAWN_CORNERS
} from '../../src/core/multiplayer'
import {
  computeFramedViewport,
  GameRenderer,
  type RemotePeerRenderPose,
  type ThreeRendererLike
} from '../../src/render/renderer'

function createFakeThreeRenderer() {
  const domElement = document.createElement('canvas')
  domElement.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect

  let width = 800
  let height = 600
  let lastScene: THREE.Scene | null = null
  let lastCamera: THREE.Camera | null = null
  const clearColors: number[] = []
  const pixelRatios: number[] = []

  const renderer: ThreeRendererLike = {
    domElement,
    autoClear: true,
    setPixelRatio: vi.fn((ratio: number) => {
      pixelRatios.push(ratio)
    }),
    setClearColor: vi.fn((color: THREE.ColorRepresentation) => {
      clearColors.push(new THREE.Color(color).getHex())
    }),
    setSize: vi.fn((w: number, h: number) => {
      width = w
      height = h
    }),
    getSize: vi.fn((target: THREE.Vector2) => target.set(width, height)),
    setScissorTest: vi.fn(),
    setScissor: vi.fn(),
    setViewport: vi.fn(),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn((scene: THREE.Scene, camera: THREE.Camera) => {
      lastScene = scene
      lastCamera = camera
    }),
    dispose: vi.fn()
  }

  return {
    renderer,
    clearColors,
    pixelRatios,
    get lastScene() {
      return lastScene
    },
    get lastCamera() {
      return lastCamera
    }
  }
}

describe('GameRenderer framing, DPR, MP visibility, camera snap & context loss', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('computes 4:3 pillarbox, 4:3 letterbox, widescreen, and full-viewport menu rectangles cleanly', () => {
    expect(computeFramedViewport(1920, 1080, '4:3', false)).toEqual({
      x: 240,
      y: 0,
      width: 1440,
      height: 1080
    })
    expect(computeFramedViewport(600, 1000, '4:3', false)).toEqual({
      x: 0,
      y: 275,
      width: 600,
      height: 450
    })
    expect(computeFramedViewport(1920, 1080, '4:3', true)).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080
    })
    expect(computeFramedViewport(1920, 1080, 'widescreen', false)).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080
    })
  })

  it('updates pixel ratio dynamically on resize() (capped at 2) and skips rendering while WebGL context is lost', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const fake = createFakeThreeRenderer()
    let dpr = 1
    let innerW = 1280
    let innerH = 720

    const gr = new GameRenderer(container, {
      renderer: fake.renderer,
      getWindowMetrics: () => ({
        innerWidth: innerW,
        innerHeight: innerH,
        devicePixelRatio: dpr
      })
    })
    const lostEvents: boolean[] = []
    gr.onContextLostChange = (lost) => lostEvents.push(lost)

    // Initial constructor + resize sets DPR=1; moving to Retina (DPR=3) clamps to 2 on resize()
    dpr = 3
    innerW = 1600
    innerH = 900
    gr.resize()
    expect(fake.pixelRatios[fake.pixelRatios.length - 1]).toBe(2)

    // Losing WebGL context suppresses renderTitle() until restored
    gr.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    expect(lostEvents).toEqual([true])
    vi.mocked(fake.renderer.render).mockClear()
    gr.renderTitle(1.0)
    expect(fake.renderer.render).not.toHaveBeenCalled()

    gr.canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(lostEvents).toEqual([true, false])
    gr.renderTitle(2.0)
    expect(fake.renderer.render).toHaveBeenCalledTimes(1)

    gr.dispose()
  })

  it('omits cloaked and away MP peers, snaps camera on lifeId respawn, and applies flash clear colors', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const fake = createFakeThreeRenderer()
    const gr = new GameRenderer(container, {
      renderer: fake.renderer,
      getWindowMetrics: () => ({ innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 })
    })

    const prev = createMultiplayerWorld('self', 0, false, 'Alpha')
    prev.player.pos = [5000, 0, 0]
    prev.lifeId = 1

    const curr = createMultiplayerWorld('self', 0, false, 'Alpha')
    curr.player.pos = [0, 0, 0]
    curr.lifeId = 2 // Respawned -> camera must snap to [0,0,0], NOT interpolate to [2500,0,0]

    const baseSnap = {
      slot: 1,
      status: 0,
      hasSat: false,
      satExploding: false,
      lifeId: 1,
      score: 0,
      pos: [1000, 0, 0] as [number, number, number],
      vel: [0, 0, 0] as [number, number, number],
      ori: MP_SPAWN_CORNERS[1]!.ori,
      satKind: 0,
      satId: 0,
      satPos: [0, 0, 0] as [number, number, number],
      shots: []
    }
    // Slot 1: visible, Slot 2: cloaked (-1), Slot 3: away (2)
    applyRemotePeerSnapshot(curr, 'p1', 'Visible', { ...baseSnap, slot: 1, status: 0 })
    applyRemotePeerSnapshot(curr, 'p2', 'Cloaked', { ...baseSnap, slot: 2, status: -1 })
    applyRemotePeerSnapshot(curr, 'p3', 'Away', { ...baseSnap, slot: 3, status: 2 })

    const poses: (RemotePeerRenderPose | null)[] = [
      null,
      {
        peerId: 'p1',
        status: 0,
        hasSat: false,
        satExploding: false,
        pos: [1000, 0, 0],
        oriA: MP_SPAWN_CORNERS[1]!.ori,
        oriB: MP_SPAWN_CORNERS[1]!.ori,
        oriT: 0,
        satId: 0,
        satPos: [0, 0, 0],
        shots: []
      },
      {
        peerId: 'p2',
        status: -1,
        hasSat: false,
        satExploding: false,
        pos: [1500, 0, 0],
        oriA: MP_SPAWN_CORNERS[2]!.ori,
        oriB: MP_SPAWN_CORNERS[2]!.ori,
        oriT: 0,
        satId: 0,
        satPos: [0, 0, 0],
        shots: []
      },
      {
        peerId: 'p3',
        status: 2,
        hasSat: false,
        satExploding: false,
        pos: [2000, 0, 0],
        oriA: MP_SPAWN_CORNERS[3]!.ori,
        oriB: MP_SPAWN_CORNERS[3]!.ori,
        oriT: 0,
        satId: 0,
        satPos: [0, 0, 0],
        shots: []
      }
    ]

    gr.renderMultiplayerWorld(prev, curr, 0.5, 'hit', poses)

    // Camera snapped to curr.player.pos ([0,0,0]) despite alpha=0.5 because lifeId changed
    expect(fake.lastCamera!.position.length()).toBeCloseTo(0, 5)
    // Flash color matches hitFlash EGA hex
    const expectedHitHex = new THREE.Color(EGA_PALETTE[UI_COLORS_NORMAL.hitFlash]!).getHex()
    expect(fake.clearColors[fake.clearColors.length - 1]).toBe(expectedHitHex)
    // Only the 1 visible peer ship (slot 1) was added to dynamicGroup (cloaked & away omitted!)
    const dynamicGroup = fake.lastScene!.children[0] as THREE.Group
    expect(dynamicGroup.children).toHaveLength(1)

    gr.dispose()
  })

  it('restores scissorTest, full viewport, and autoClear in renderMenuSlots() even if render() throws', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const fake = createFakeThreeRenderer()
    const gr = new GameRenderer(container, {
      renderer: fake.renderer,
      getWindowMetrics: () => ({ innerWidth: 800, innerHeight: 600, devicePixelRatio: 1 })
    })

    vi.mocked(fake.renderer.render).mockImplementationOnce(() => {
      throw new Error('simulated GPU error')
    })

    expect(() =>
      gr.renderMenuSlots(
        [
          {
            model: 'player_ship_0',
            rect: {
              left: 10,
              top: 10,
              right: 210,
              bottom: 210,
              width: 200,
              height: 200
            } as DOMRect,
            spin: 'title'
          }
        ],
        1.0,
        false
      )
    ).toThrow('simulated GPU error')

    expect(fake.renderer.autoClear).toBe(true)
    expect(fake.renderer.setScissorTest).toHaveBeenLastCalledWith(false)
    expect(fake.renderer.setViewport).toHaveBeenLastCalledWith(0, 0, 800, 600)

    gr.dispose()
  })
})
