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

    // Traverse authentic 4-screen single-player flow: Title -> Briefing -> Select Level -> Level Intro -> Flight
    await page.getByTestId('btn-singleplayer').click()
    await page.getByTestId('btn-briefing-start').click()
    await page.getByTestId('btn-level-start').click()
    await page.getByTestId('btn-level-continue').click()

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
    await expect(page.locator('.nw-model-slot')).toHaveCount(4)
    const lobbyOverflow = await page
      .locator('.nw-retro-screen')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(lobbyOverflow).toBe(false)
    const claim0 = page.getByTestId('mp-claim-0')
    await expect(claim0).toBeEnabled({ timeout: 5_000 })
    await claim0.click()
    await expect(page.getByText('Type your name')).toBeVisible()
    const nameOverflow = await page
      .locator('.nw-retro-screen')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(nameOverflow).toBe(false)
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
    await page.getByTestId('btn-singleplayer').click()
    await page.getByTestId('btn-briefing-start').click()
    await page.getByTestId('btn-level-start').click()
    await page.getByTestId('btn-level-continue').click()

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

    // Switch to Network: type callsign + WS URL and immediately click DONE without blurring -> persists!
    await page.getByTestId('settings-tab-network').click()
    const callsign = page.getByTestId('settings-callsign')
    const wsUrlInput = page.getByTestId('settings-ws-url')
    await callsign.fill('Viper99')
    await wsUrlInput.fill('wss://relay.example.com/ws')
    await doneBtn.click()

    await page.getByRole('button', { name: /SETTINGS/i }).click()
    await page.getByTestId('settings-tab-network').click()
    await expect(page.getByTestId('settings-callsign')).toHaveValue('Viper99')
    await expect(page.getByTestId('settings-ws-url')).toHaveValue('wss://relay.example.com/ws')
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
    await pPort.getByTestId('settings-tab-network').click()
    const portNetOverflow = await pPort
      .locator('.nw-settings-body')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(portNetOverflow).toBe(false)
    await ctxPort.close()
  })

  test('navigates authentic 4-screen NetWars 2.06 menu flow across desktop, 4:3, landscape, and portrait', async ({
    browser
  }) => {
    // 1. Desktop 1280x720 + keyboard navigation + 4:3 framing mode + focused utility button guard
    const ctxDesk = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await ctxDesk.newPage()
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto('/')

    // Title screen: Single Player / Multi Player only, NO level selector
    await expect(page.getByText('Select Game Mode')).toBeVisible()
    await expect(page.getByTestId('btn-singleplayer')).toBeVisible()
    await expect(page.getByTestId('btn-multiplayer')).toBeVisible()
    await expect(page.getByTestId('level-option-1')).toHaveCount(0)

    // Focusing Settings utility button and pressing Enter opens Settings (does not advance menu)
    const settingsBtn = page.getByRole('button', { name: 'Settings' })
    await settingsBtn.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('settings-done-btn')).toBeVisible()

    // Switch to 4:3 framing mode, close Settings, verify canvas stays full-viewport on menus
    await page.locator('.nw-settings-body select').nth(1).selectOption('4:3')
    await page.getByTestId('settings-done-btn').click()
    const canvasBox43 = await page.locator('.nw-canvas-3d').boundingBox()
    expect(canvasBox43?.width).toBe(1280)
    expect(canvasBox43?.height).toBe(720)

    // Enter on Title -> Objects Briefing with all 9 3D model slots
    await page.keyboard.press('Enter')
    await expect(page.getByText('PROTECT PODS')).toBeVisible()
    await expect(page.getByText('DESTROY ALIENS')).toBeVisible()
    await expect(page.getByText('COLLECT SATELLITES')).toBeVisible()
    await expect(page.locator('.nw-model-slot')).toHaveCount(9)

    // Enter on Briefing -> Select Start Level (1..8)
    await page.keyboard.press('Enter')
    await expect(page.getByText('Select Start Level')).toBeVisible()
    await expect(page.getByTestId('level-option-1')).toHaveClass(/selected/)
    await page.keyboard.press('ArrowDown')
    await expect(page.getByTestId('level-option-2')).toHaveClass(/selected/)

    // Enter on Level Select -> Level 2 Intro with exact stats & 4 alien 3D slots
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Level 2' })).toBeVisible()
    await expect(page.locator('.nw-model-slot')).toHaveCount(4)
    await expect(page.getByTestId('intro-row-pirate')).toContainText('500')
    await expect(page.getByTestId('intro-row-fighter')).toContainText('700')
    await expect(page.getByTestId('intro-row-guardian')).toContainText('1100')
    await expect(page.getByTestId('intro-row-commander')).toContainText('900')

    // Escape navigates cleanly backwards: level_intro -> level_select -> briefing -> title
    await page.keyboard.press('Escape')
    await expect(page.getByText('Select Start Level')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText('PROTECT PODS')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText('Select Game Mode')).toBeVisible()
    expect(errors).toEqual([])
    await ctxDesk.close()

    // 2. Mobile Portrait 390x844: landscape hint stays hidden on menus, zero overflow on SP + Help + High Scores + MP Lobby
    const ctxPort = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    })
    const pPort = await ctxPort.newPage()
    await pPort.goto('/')
    await expect(pPort.locator('.nw-landscape-hint')).toBeHidden()
    // Retro High Scores & F1 Help zero-overflow checks in portrait
    await pPort.getByRole('button', { name: 'High Scores' }).click()
    await expect(pPort.getByText('High Score Table')).toBeVisible()
    expect(
      await pPort.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)
    await pPort.getByTestId('hiscores-close-btn').click()

    await pPort.getByRole('button', { name: 'Controls' }).click()
    await expect(pPort.getByTestId('help-close-btn')).toBeVisible()
    expect(
      await pPort.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)
    await pPort.getByTestId('help-close-btn').click()

    // 3D MP Lobby & Name Entry zero-overflow checks in portrait 390x844
    const portEncoded = btoa(JSON.stringify({ r: 'portrait-mp-01', m: 'tab' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    await pPort.goto(`/?port=1#c=${portEncoded}`)
    await expect(pPort.locator('.nw-model-slot')).toHaveCount(4)
    expect(
      await pPort.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)
    const pClaim0 = pPort.getByTestId('mp-claim-0')
    await expect(pClaim0).toBeEnabled({ timeout: 5_000 })
    await pClaim0.click()
    await expect(pPort.getByText('Type your name')).toBeVisible()
    expect(
      await pPort.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)

    await pPort.goto('/?port=2')
    await pPort.getByTestId('btn-singleplayer').click()
    await expect(pPort.getByText('PROTECT PODS')).toBeVisible()
    const portOverflow = await pPort
      .locator('.nw-retro-screen')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(portOverflow).toBe(false)
    await pPort.getByTestId('btn-briefing-start').click()
    await expect(pPort.getByText('Select Start Level')).toBeVisible()
    await pPort.getByTestId('btn-level-start').click()
    await expect(pPort.getByRole('heading', { name: 'Level 1' })).toBeVisible()
    await ctxPort.close()

    // 3. Mobile Landscape 844x390: Level Select 1..8 + CTA fit inside 390px height
    const ctxLand = await browser.newContext({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true
    })
    const pLand = await ctxLand.newPage()
    await pLand.goto('/')
    await pLand.getByTestId('btn-singleplayer').click()
    await pLand.getByTestId('btn-briefing-start').click()
    const ctaBox = await pLand.getByTestId('btn-level-start').boundingBox()
    expect(ctaBox).not.toBeNull()
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(390)
    await ctxLand.close()
  })

  test('persists MP room name and password with Show/Hide, New Random Room, and unified signaling', async ({
    browser
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    })
    const page = await context.newPage()
    // Keep CI 100% offline: prevent unified MQTT signaling from opening external WebSockets
    await page.routeWebSocket(/wss:\/\/.*/, (ws) => ws.close())
    await page.goto('/')

    // 1. First visit auto-generates room name + password (masked by default) and hides Signaling dropdown
    await page.getByTestId('btn-multiplayer').click()
    const roomInput = page.getByTestId('mp-room-input')
    const passInput = page.getByTestId('mp-password-input')
    const toggleBtn = page.getByTestId('mp-password-toggle')
    await expect(page.locator('.nw-mp-connect-form select')).toHaveCount(0)

    const initialRoom = await roomInput.inputValue()
    const initialPass = await passInput.inputValue()
    expect(initialRoom).toMatch(/^arena-[0-9a-f]{8}$/)
    expect(initialPass.length).toBeGreaterThan(0)
    await expect(passInput).toHaveAttribute('type', 'password')

    // Zero horizontal overflow on 390x844 portrait connect screen
    expect(
      await page.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)

    // 2. Show / Hide toggles password visibility
    await toggleBtn.click()
    await expect(passInput).toHaveAttribute('type', 'text')
    await toggleBtn.click()
    await expect(passInput).toHaveAttribute('type', 'password')

    // 3. Enter custom room + password, enable Private Topic (Stealth), join, leave, re-open -> remembered
    const privateToggle = page.getByTestId('mp-private-topic-toggle')
    await expect(privateToggle).toBeEnabled()
    await expect(privateToggle).toHaveAttribute('aria-pressed', 'false')
    await roomInput.fill('custom-lobby-42')
    await passInput.fill('secret-123')
    await privateToggle.click()
    await expect(privateToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(privateToggle).toHaveText('On — Stealth Topic')
    await page.getByTestId('mp-join-btn').click()
    await expect(page.getByText('ROOM: custom-lobby-42')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByText('E2E STEALTH')).toBeVisible()
    await expect(page.getByTestId('mp-mic-btn')).toHaveText('Mic: OFF')

    await page.getByTestId('mp-leave-btn').click()
    await page.getByTestId('btn-multiplayer').click()
    await expect(page.getByTestId('mp-room-input')).toHaveValue('custom-lobby-42')
    await expect(page.getByTestId('mp-password-input')).toHaveValue('secret-123')
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'true')

    // Clearing and re-typing password restores in-memory 'On — Stealth Topic' selection
    await page.getByTestId('mp-password-input').fill('')
    await expect(page.getByTestId('mp-private-topic-toggle')).toBeDisabled()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('mp-password-input').fill('secret-123')
    await expect(page.getByTestId('mp-private-topic-toggle')).toBeEnabled()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveText('On — Stealth Topic')

    // Toggling Private Topic OFF without changing room/password also persists across rejoin
    await page.getByTestId('mp-private-topic-toggle').click()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('mp-join-btn').click()
    await expect(page.getByText('E2E ENCRYPTED')).toBeVisible({ timeout: 5_000 })
    await page.getByTestId('mp-leave-btn').click()
    await page.getByTestId('btn-multiplayer').click()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'false')

    // 4. Clearing password disables Private Topic toggle and keeps password empty on next visit
    await page.getByTestId('mp-password-input').fill('')
    await expect(page.getByTestId('mp-private-topic-toggle')).toBeDisabled()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveText('Off (Requires password)')
    await page.getByTestId('mp-join-btn').click()
    await expect(page.getByText('ROOM: custom-lobby-42')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByText('UNENCRYPTED')).toBeVisible()
    await expect(page.getByTestId('mp-mic-btn')).toHaveText('Mic: OFF')
    await page.getByTestId('mp-leave-btn').click()
    await page.getByTestId('btn-multiplayer').click()
    await expect(page.getByTestId('mp-room-input')).toHaveValue('custom-lobby-42')
    await expect(page.getByTestId('mp-password-input')).toHaveValue('')

    // 5. NEW RANDOM ROOM generates a fresh room + password with Standard topic
    await page.getByTestId('mp-random-room-btn').click()
    const randomRoom = await page.getByTestId('mp-room-input').inputValue()
    const randomPass = await page.getByTestId('mp-password-input').inputValue()
    expect(randomRoom).toMatch(/^arena-[0-9a-f]{8}$/)
    expect(randomRoom).not.toBe('custom-lobby-42')
    expect(randomPass.length).toBeGreaterThan(0)
    await expect(page.getByTestId('mp-private-topic-toggle')).toBeEnabled()
    await expect(page.getByTestId('mp-private-topic-toggle')).toHaveAttribute('aria-pressed', 'false')

    // 6. Landscape 844x390: Connect Form with Private Topic keeps JOIN ROOM inside 390px height
    await page.setViewportSize({ width: 844, height: 390 })
    const joinBox = await page.getByTestId('mp-join-btn').boundingBox()
    expect(joinBox).not.toBeNull()
    expect(joinBox!.y + joinBox!.height).toBeLessThanOrEqual(390)

    await context.close()
  })

  test('deduplicates conflicting keybinds and syncs dynamic F1 Help across keyboard, mouse_normal, mouse_reversed, and 844x390 landscape', async ({
    browser
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await ctx.newPage()
    await page.goto('/')

    // 1. Desktop defaults to mouse_normal; remap Accelerate (shift) to Space -> Fire becomes UNBOUND
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByTestId('settings-tab-controls').click()
    await expect(page.getByTestId('settings-control-mode')).toHaveValue('mouse_normal')
    await page.getByTestId('keybind-shift').click()
    await page.keyboard.press('Space')

    await expect(page.getByTestId('keybind-shift')).toHaveText('SPACE')
    await expect(page.getByTestId('keybind-fire')).toHaveText('UNBOUND')
    await expect(page.getByTestId('remap-notice')).toContainText('Fire Laser (now Unbound)')
    await page.getByTestId('settings-done-btn').click()

    // 2. Open F1 Help in default mouse_normal mode -> Keyboard & Mouse Controls + MOUSE hints + red UNBOUND only
    await page.keyboard.press('F1')
    await expect(page.getByRole('heading', { name: 'Keyboard & Mouse Controls:' })).toBeVisible()
    await expect(page.getByTestId('help-row-shift')).toContainText('SPACE')
    await expect(page.getByTestId('help-row-pitch')).toContainText('MOUSE Y')
    await expect(page.getByTestId('help-row-yaw')).toContainText('MOUSE X')
    await expect(page.getByTestId('help-row-fire')).toContainText('LEFT CLICK')
    await expect(page.getByTestId('help-row-fire').locator('.nw-help-unbound')).toHaveText('UNBOUND')
    await expect(page.getByTestId('help-row-missile')).toContainText('RIGHT CLICK')
    await expect(page.getByTestId('help-row-voice')).toContainText('C')
    await page.keyboard.press('Escape')

    // 3. Switch to keyboard mode -> Keyboard Controls + NO mouse hints
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByTestId('settings-tab-controls').click()
    await page.getByTestId('settings-control-mode').selectOption('keyboard')
    await page.getByTestId('settings-done-btn').click()

    await page.keyboard.press('F1')
    await expect(page.getByRole('heading', { name: 'Keyboard Controls:' })).toBeVisible()
    await expect(page.getByTestId('help-row-pitch')).not.toContainText('MOUSE')
    await expect(page.getByTestId('help-row-fire')).not.toContainText('LEFT CLICK')
    await page.keyboard.press('Escape')

    // 4. Switch to mouse_reversed -> MOUSE Y, reversed
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByTestId('settings-tab-controls').click()
    await page.getByTestId('settings-control-mode').selectOption('mouse_reversed')
    await page.getByTestId('settings-done-btn').click()

    await page.keyboard.press('F1')
    await expect(page.getByTestId('help-row-pitch')).toContainText('MOUSE Y, reversed')
    await ctx.close()

    // 5. Mobile landscape 844x390: defaults to keyboard & 10-row F1 Help has zero horizontal overflow
    const ctxLand = await browser.newContext({
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true
    })
    const pLand = await ctxLand.newPage()
    await pLand.goto('/')
    await pLand.getByRole('button', { name: 'Settings' }).click()
    await pLand.getByTestId('settings-tab-controls').click()
    await expect(pLand.getByTestId('settings-control-mode')).toHaveValue('keyboard')
    await pLand.getByTestId('settings-done-btn').click()
    await pLand.getByRole('button', { name: 'Controls' }).click()
    await expect(pLand.getByTestId('help-row-pitch')).toBeVisible()
    expect(
      await pLand.locator('.nw-retro-screen').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    ).toBe(false)
    await ctxLand.close()
  })
})
