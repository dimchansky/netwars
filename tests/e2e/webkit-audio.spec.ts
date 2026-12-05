import { devices, expect, test, webkit, type BrowserContext, type Page } from '@playwright/test'

declare global {
  interface Window {
    __nwTestCtx?: AudioContext
    __nwTestAnalyser?: AnalyserNode
  }
}

async function installSeriesAnalyserProbe(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const Orig =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Orig) return

    const Patched = function (this: unknown, ...args: ConstructorParameters<typeof AudioContext>) {
      const ctx = new Orig(...args)
      window.__nwTestCtx = ctx
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.connect(ctx.destination)
      window.__nwTestAnalyser = analyser

      const origCreateGain = ctx.createGain.bind(ctx)
      ctx.createGain = () => {
        const gain = origCreateGain()
        const origConnect = gain.connect.bind(gain)
        gain.connect = ((dest: AudioNode, output?: number, input?: number) => {
          if (dest === ctx.destination) {
            return origConnect(analyser)
          }
          return origConnect(dest, output, input)
        }) as typeof gain.connect
        return gain
      }
      return ctx
    } as unknown as typeof AudioContext

    Patched.prototype = Orig.prototype
    window.AudioContext = Patched
    ;(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext =
      Patched
  })
}

async function sampleRms(page: Page): Promise<{ rms: number; state: string }> {
  return page.evaluate(() => {
    const ctx = window.__nwTestCtx
    const analyser = window.__nwTestAnalyser
    if (!ctx || !analyser) return { rms: 0, state: 'missing' }
    const buf = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i]!
      sum += v * v
    }
    return { rms: Math.sqrt(sum / buf.length), state: ctx.state }
  })
}

async function verifyTapPlaysFiniteChimeAndReturnsToSilence(page: Page, url: string): Promise<void> {
  await page.goto(url)
  await page.getByTestId('btn-singleplayer').tap()

  // Sample during the 6-tick (~330 ms) menu confirm chime: must produce audible non-zero RMS
  let peakRms = 0
  let lastState = 'missing'
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(45)
    const { rms, state } = await sampleRms(page)
    lastState = state
    if (rms > peakRms) peakRms = rms
  }
  expect(lastState).toBe('running')
  expect(peakRms).toBeGreaterThan(0.05)

  // Wait past the 330 ms chime (~600 ms total) and verify complete return to silence (no stuck tone!)
  await page.waitForTimeout(350)
  const after = await sampleRms(page)
  expect(after.rms).toBeLessThan(0.001)
}

test.describe('Mobile WebAudio synthesis & finite one-shot silence', () => {
  test('Chromium iPhone 14 tap plays audible chime and cleanly returns to silence', async ({
    browser,
    baseURL
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    })
    await installSeriesAnalyserProbe(context)
    const page = await context.newPage()
    await verifyTapPlaysFiniteChimeAndReturnsToSilence(page, baseURL ?? 'http://127.0.0.1:4173/')
    await context.close()
  })

  test('Apple WebKit (Mobile Safari iPhone 14) tap unlocks AudioContext, plays chime, and returns to silence', async ({
    baseURL
  }) => {
    const platform = (globalThis as unknown as { process?: { platform?: string } }).process
      ?.platform
    test.skip(platform !== 'darwin', 'Headless WebKit WebGL + CoreAudio requires macOS')
    const wkBrowser = await webkit.launch({ headless: true })
    try {
      const context = await wkBrowser.newContext({ ...devices['iPhone 14'] })
      await installSeriesAnalyserProbe(context)
      const page = await context.newPage()
      await verifyTapPlaysFiniteChimeAndReturnsToSilence(page, baseURL ?? 'http://127.0.0.1:4173/')
      await context.close()
    } finally {
      await wkBrowser.close()
    }
  })
})
