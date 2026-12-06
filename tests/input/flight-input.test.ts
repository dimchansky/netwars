import { describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../../src/app/settings'
import { FlightInput } from '../../src/input/flight-input'
import type { GyroInput } from '../../src/input/gyro'
import { KeyboardInput } from '../../src/input/keyboard'
import { MOUSE_PARK_X, MOUSE_PARK_Y, MouseInput } from '../../src/input/mouse'
import type { TouchControls } from '../../src/input/touch'

function makeDevices() {
  const keyboard = new KeyboardInput()
  const mouse = new MouseInput()
  const mouseSetFlightActive = vi.spyOn(mouse, 'setFlightActive')

  let gyroSteer = { enabled: false, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y }
  const gyro = {
    permissionState: 'granted' as const,
    onPermissionChange: null as (() => void) | null,
    setConfig: vi.fn(),
    requestPermission: vi.fn(() => Promise.resolve('granted' as const)),
    calibrate: vi.fn(),
    getSteeringInput: vi.fn(() => gyroSteer),
    dispose: vi.fn()
  }

  let touchSteer = { enabled: false, mouseX: MOUSE_PARK_X, mouseY: MOUSE_PARK_Y }
  let touchKeys: Record<string, 'held' | 'tapped'> = {}
  const touch = {
    setConfig: vi.fn(),
    setFlightState: vi.fn(),
    setVoiceState: vi.fn(),
    setDeathConfirmPrompt: vi.fn(),
    getHorizontalInsets: vi.fn(() => ({ insetLeft: 0, insetRight: 0 })),
    consumeSteeringInput: vi.fn(() => touchSteer),
    consumeFrameKeys: vi.fn(() => touchKeys),
    dispose: vi.fn()
  }

  const input = new FlightInput({
    keyboard,
    mouse,
    gyro: gyro as unknown as GyroInput,
    touch: touch as unknown as TouchControls
  })

  return {
    input,
    keyboard,
    mouse,
    mouseSetFlightActive,
    gyro,
    touch,
    setGyroSteer(s: typeof gyroSteer) {
      gyroSteer = s
    },
    setTouchSteer(s: typeof touchSteer) {
      touchSteer = s
    },
    setTouchKeys(k: typeof touchKeys) {
      touchKeys = k
    }
  }
}

describe('FlightInput facade arbitration & lifecycle', () => {
  it('enforces Touch > Gyro > Mouse steering priority and merges Keyboard + Touch + Mouse keys', () => {
    const h = makeDevices()
    vi.spyOn(h.mouse, 'getSteeringInput').mockReturnValue({
      enabled: true,
      mouseX: 350,
      mouseY: 180
    })

    // 1. Mouse fallback when touch & gyro are inactive
    expect(h.input.consumeSteering()).toEqual({ enabled: true, mouseX: 350, mouseY: 180 })

    // 2. Gyro overrides mouse when enabled
    h.setGyroSteer({ enabled: true, mouseX: 390, mouseY: 190 })
    expect(h.input.consumeSteering()).toEqual({ enabled: true, mouseX: 390, mouseY: 190 })

    // 3. Touch overrides both gyro and mouse when active
    h.setTouchSteer({ enabled: true, mouseX: 420, mouseY: 200 })
    expect(h.input.consumeSteering()).toEqual({ enabled: true, mouseX: 420, mouseY: 200 })

    // 4. Key merging across keyboard (tapped), touch (held), and mouse (missile tapped)
    h.keyboard.setFlightActive(true)
    h.keyboard.onKeyDown({ code: 'Space', preventDefault: () => {} })
    h.keyboard.onKeyUp({ code: 'Space' })
    h.setTouchKeys({ fire: 'held', shift: 'held' })
    vi.spyOn(h.mouse, 'consumeFireLatch').mockReturnValue(undefined)
    vi.spyOn(h.mouse, 'consumeMissileLatch').mockReturnValue('tapped')

    expect(h.input.consumeFrameKeys()).toEqual({
      fire: 'held',
      shift: 'held',
      missile: 'tapped'
    })
  })

  it('disables MouseInput flight capture whenever touch controls are enabled', () => {
    const h = makeDevices()
    const settings = { ...defaultSettings(), controlMode: 'mouse_normal' as const }

    h.input.applySettings(settings, false)
    h.input.setFlightState(true, true, false)
    expect(h.mouseSetFlightActive).toHaveBeenLastCalledWith(true)

    // Enabling touch controls mid-flight disables mouse flight capture automatically
    h.input.syncTouchConfig(settings, true)
    expect(h.mouseSetFlightActive).toHaveBeenLastCalledWith(false)
    expect(h.touch.setConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, gyroPermission: 'granted' })
    )
  })
})
