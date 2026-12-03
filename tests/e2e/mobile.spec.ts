import { expect, test } from '@playwright/test'

test.describe('Mobile UX & Touch Controls', () => {
  test('auto-shows touch controls on mobile landscape 844x390 and keeps them clear of center cockpit', async ({
    browser
  }) => {
    const context = await browser.newContext({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true
    })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))

    await page.goto('/')
    // Verify touch-action: none on #app and PWA manifest + iOS PNG icon load cleanly
    const touchAction = await page.locator('#app').evaluate((el) => getComputedStyle(el).touchAction)
    expect(touchAction).toBe('none')
    const manifestRes = await page.request.get('/manifest.webmanifest')
    expect(manifestRes.status()).toBe(200)
    const appleIconRes = await page.request.get('/apple-touch-icon.png')
    expect(appleIconRes.status()).toBe(200)

    // Start Level 1 single player
    await page.getByRole('button', { name: /PLAY SINGLE PLAYER/i }).click()
    await page.getByRole('button', { name: /LAUNCH/i }).click()

    const touchRoot = page.getByTestId('touch-controls')
    await expect(touchRoot).toBeVisible()

    const stickZone = page.getByTestId('touch-stick-zone')
    const actionCluster = page.getByTestId('touch-action-cluster')
    const stickBox = await stickZone.boundingBox()
    const actionBox = await actionCluster.boundingBox()

    expect(stickBox).not.toBeNull()
    expect(actionBox).not.toBeNull()
    // Stay strictly inside viewport & outer 148px left/right lanes (HUD sits inside x: 148..696)
    expect(stickBox!.x).toBeGreaterThanOrEqual(0)
    expect(stickBox!.x + stickBox!.width).toBeLessThanOrEqual(152)
    expect(actionBox!.x).toBeGreaterThanOrEqual(692)
    expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(844)

    // Verify touch fire button & stick drag work cleanly without errors
    const fireBtn = page.getByTestId('touch-fire-btn')
    await fireBtn.dispatchEvent('pointerdown', { pointerId: 2 })
    await page.waitForTimeout(100)
    await fireBtn.dispatchEvent('pointerup', { pointerId: 2 })

    // Tap menu button opens pause menu and hides touch controls
    await page.getByTestId('touch-menu-btn').click()
    await expect(page.getByText('PAUSED')).toBeVisible()
    await expect(touchRoot).toBeHidden()
    expect(errors).toEqual([])

    await context.close()
  })

  test('renders mobile Lobby with #c=... invite link and allows claiming a ship', async ({
    browser
  }) => {
    const context = await browser.newContext({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true
    })
    const page = await context.newPage()
    // Base64url of {"r":"mobile-arena-01","m":"tab"}
    const encoded = btoa(JSON.stringify({ r: 'mobile-arena-01', m: 'tab' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    await page.goto(`/#c=${encoded}`)

    await expect(page.getByText('MULTIPLAYER LOBBY')).toBeVisible()
    await expect(page.getByText('ROOM: mobile-arena-01')).toBeVisible({ timeout: 5_000 })
    const claim0 = page.getByTestId('mp-claim-0')
    await expect(claim0).toBeEnabled({ timeout: 5_000 })
    await claim0.click()
    await page.getByTestId('mp-launch-btn').click()
    await expect(page.getByTestId('touch-controls')).toBeVisible()
    await expect(page.getByTestId('touch-missile-btn')).toHaveText('CLOAK')

    await context.close()
  })

  test('does NOT show touch controls on desktop viewport in auto mode', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      isMobile: false,
      hasTouch: false
    })
    const page = await context.newPage()
    await page.goto('/')
    await page.getByRole('button', { name: /PLAY SINGLE PLAYER/i }).click()
    await page.getByRole('button', { name: /LAUNCH/i }).click()

    await expect(page.getByTestId('touch-controls')).toBeHidden()
    await context.close()
  })

  test('displays WebGL context-loss banner and recovers cleanly on restore', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await context.newPage()
    await page.goto('/')

    const hasExt = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.nw-canvas-3d')
      const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
      const ext = gl?.getExtension('WEBGL_lose_context')
      if (!ext) return false
      ext.loseContext()
      ;(window as unknown as { __loseExt?: WEBGL_lose_context }).__loseExt = ext
      return true
    })

    expect(hasExt).toBe(true)
    await expect(page.getByText(/WebGL context lost/i)).toBeVisible()
    await page.evaluate(() => {
      ;(window as unknown as { __loseExt?: WEBGL_lose_context }).__loseExt?.restoreContext()
    })
    await expect(page.getByText(/WebGL context lost/i)).toBeHidden()
    await context.close()
  })

  test('renders tabbed Settings cleanly on 844x390 landscape and 390x844 portrait with Network input persistence', async ({
    browser
  }) => {
    // 1. Mobile landscape 844x390
    const ctxLand = await browser.newContext({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true
    })
    const page = await ctxLand.newPage()
    await page.goto('/')
    await page.getByRole('button', { name: /SETTINGS/i }).click()

    // DONE button is visible inside the 390px viewport without scrolling
    const doneBtn = page.getByTestId('settings-done-btn')
    await expect(doneBtn).toBeVisible()
    const doneBox = await doneBtn.boundingBox()
    expect(doneBox).not.toBeNull()
    expect(doneBox!.y + doneBox!.height).toBeLessThanOrEqual(390)

    // Switch to Controls: 2-column grid has no horizontal overflow and switching tabs cancels listeningKey
    await page.getByTestId('settings-tab-controls').click()
    await page.getByTestId('keybind-fire').click()
    await expect(page.getByTestId('keybind-fire')).toHaveText('Press a key...')
    const hasOverflow = await page
      .locator('.nw-settings-body')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(hasOverflow).toBe(false)

    // Switch to Mobile: cancels listeningKey, shows Touch & Gyroscope
    await page.getByTestId('settings-tab-mobile').click()
    await expect(page.getByText('Touch Controls')).toBeVisible()
    await expect(page.getByText('Gyroscope Steering')).toBeVisible()

    // Switching back to Controls confirms listeningKey was cancelled
    await page.getByTestId('settings-tab-controls').click()
    await expect(page.getByTestId('keybind-fire')).not.toHaveText('Press a key...')

    // Switch to Network: type callsign and immediately click DONE without blurring -> persists!
    await page.getByTestId('settings-tab-network').click()
    const callsign = page.getByTestId('settings-callsign')
    await callsign.fill('Viper99')
    await doneBtn.click()

    await page.getByRole('button', { name: /SETTINGS/i }).click()
    await page.getByTestId('settings-tab-network').click()
    await expect(page.getByTestId('settings-callsign')).toHaveValue('Viper99')
    await ctxLand.close()

    // 2. Mobile portrait 390x844: all 4 tabs stay on a single row with zero horizontal overflow
    const ctxPort = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    })
    const pPort = await ctxPort.newPage()
    await pPort.goto('/')
    await pPort.getByRole('button', { name: /SETTINGS/i }).click()

    const b0 = await pPort.getByTestId('settings-tab-general').boundingBox()
    const b3 = await pPort.getByTestId('settings-tab-network').boundingBox()
    expect(b0).not.toBeNull()
    expect(b3).not.toBeNull()
    expect(Math.abs(b0!.y - b3!.y)).toBeLessThanOrEqual(2)
    expect(b3!.x + b3!.width).toBeLessThanOrEqual(390)
    await ctxPort.close()
  })
})
