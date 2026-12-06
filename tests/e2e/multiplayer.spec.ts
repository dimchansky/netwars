import { expect, test } from '@playwright/test'

test.describe('P2P Multiplayer via BroadcastChannel (tabSignaling)', () => {
  test('two tabs join same room, claim slots, enter flight, and survive peer disconnect', async ({
    browser
  }) => {
    const context = await browser.newContext()
    const roomUrl = '/#room=e2e-dogfight-01&m=tab&rate=70'

    const pageA = await context.newPage()
    const pageB = await context.newPage()

    await pageA.goto(roomUrl)
    await pageB.goto(roomUrl)

    // Both tabs should connect and see 1 peer in Connected Peers toggle + 4 3D ship slots + TABS signal badge
    await expect(pageA.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
    await expect(pageB.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
    await expect(pageA.getByTestId('mp-signal-badge')).toHaveText('SIGNAL: ONLINE (TABS)')
    await expect(pageA.locator('.nw-model-slot')).toHaveCount(4)

    // F1 opens retro green Help screen and Enter closes it
    await pageA.keyboard.press('F1')
    await expect(pageA.getByText('Keyboard & Mouse Controls:')).toBeVisible()
    await pageA.keyboard.press('Enter')
    await expect(pageA.getByText('Keyboard & Mouse Controls:')).toBeHidden()

    // Wait for discovery window to enable Claim Ship buttons
    const claim0A = pageA.getByTestId('mp-claim-0')
    await expect(claim0A).toBeEnabled({ timeout: 5_000 })
    await claim0A.click()

    // Page A enters authentic Name & Score screen; test ESC releases slot back to 3D Lobby
    await expect(pageA.getByText('Type your name')).toBeVisible()
    await pageA.keyboard.press('Escape')
    await expect(pageA.getByTestId('mp-claim-0')).toBeEnabled({ timeout: 5_000 })

    // Re-claim Slot 1 and focus name input to verify live score table updates in-place while typing
    await pageA.getByTestId('mp-claim-0').click()
    await expect(pageA.getByText('Type your name')).toBeVisible()
    await pageA.getByTestId('mp-name-entry-input').focus()

    // Page B should observe Slot 1 occupied in 3D Lobby and claim Slot 2
    await expect(pageB.getByTestId('mp-slot-0')).toContainText('OCCUPIED', { timeout: 5_000 })
    const claim1B = pageB.getByTestId('mp-claim-1')
    await expect(claim1B).toBeEnabled({ timeout: 5_000 })
    await claim1B.click()

    // Page A's live score table updates in-place while focused in name input (Slot 2 shows Pilot)
    await expect(pageA.getByTestId('mp-score-row-1')).toContainText('Pilot', { timeout: 5_000 })
    await expect(pageB.getByText('Type your name')).toBeVisible()

    // Both launch into arena
    await pageA.getByTestId('mp-launch-btn').click()
    await pageB.getByTestId('mp-launch-btn').click()

    // Overlay should be inactive while flying
    await expect(pageA.locator('.nw-overlay-root.active')).toHaveCount(0)
    await expect(pageB.locator('.nw-overlay-root.active')).toHaveCount(0)

    // Hold fire and throttle briefly on both tabs
    await pageA.keyboard.down('Space')
    await pageB.keyboard.down('ShiftLeft')
    await pageA.waitForTimeout(400)
    await pageA.keyboard.up('Space')
    await pageB.keyboard.up('ShiftLeft')

    // Peer B closes tab -> Peer A remains in flight cleanly without crashing
    await pageB.close()
    await pageA.waitForTimeout(500)
    await expect(pageA.locator('.nw-overlay-root.active')).toHaveCount(0)

    // Press Escape to open MP menu and return to lobby -> 0 peers connected
    await pageA.keyboard.press('Escape')
    await expect(pageA.getByText('MULTIPLAYER MENU')).toBeVisible()
    await pageA.getByRole('button', { name: 'RETURN TO LOBBY' }).click()
    await expect(pageA.getByText(/Connected Peers \(0 \/ 31\)/)).toBeVisible({ timeout: 5_000 })

    await context.close()
  })

  test('third tab can join as spectator and enter arena', async ({ browser }) => {
    const context = await browser.newContext()
    const roomUrl = '/#room=e2e-spectate-02&m=tab&rate=70'

    const pilot = await context.newPage()
    const spectator = await context.newPage()

    await pilot.goto(roomUrl)
    await spectator.goto(roomUrl)

    await expect(pilot.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
    await expect(pilot.getByTestId('mp-claim-0')).toBeEnabled({ timeout: 5_000 })
    await pilot.getByTestId('mp-claim-0').click()
    await pilot.getByTestId('mp-launch-btn').click()

    await spectator.getByTestId('mp-spectate-btn').click()
    await expect(spectator.getByTestId('mp-launch-btn')).toBeEnabled()
    await spectator.getByTestId('mp-launch-btn').click()

    await expect(spectator.locator('.nw-overlay-root.active')).toHaveCount(0)
    await spectator.waitForTimeout(300)

    await context.close()
  })

  test('F5 reload evicts ghost session immediately, reclaims ship slot, verifies P-256 Pilot ID badge, and rotates Pilot ID cleanly', async ({
    browser
  }) => {
    const context = await browser.newContext()
    const roomUrl = '/#room=e2e-reclaim-03&m=tab'

    const pageA = await context.newPage()
    const pageB = await context.newPage()

    await pageA.goto(roomUrl)
    await pageB.goto(roomUrl)

    await expect(pageA.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
    await expect(pageB.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })

    // Verify Settings -> Network Pilot ID generation & New ID rotation preserves pending callsign input
    await pageA.getByRole('button', { name: 'Settings' }).click()
    await pageA.getByTestId('settings-tab-network').click()
    const pilotIdBadge = pageA.getByTestId('settings-pilot-id')
    await expect(pilotIdBadge).toContainText('✓ ', { timeout: 5_000 })
    const initialShortId = await pilotIdBadge.textContent()
    await pageA.getByTestId('settings-callsign').fill('Alpha')
    await pageA.getByTestId('settings-regenerate-id').click()
    await expect(pilotIdBadge).not.toHaveText(initialShortId!, { timeout: 5_000 })
    await expect(pageA.getByTestId('settings-callsign')).toHaveValue('Alpha')
    await pageA.getByTestId('settings-done-btn').click()

    // Page A claims Slot 1 ('Alpha') and Page B claims Slot 2 ('Bravo'), both entering flight
    await expect(pageA.getByTestId('mp-claim-0')).toBeEnabled({ timeout: 5_000 })
    await pageA.getByTestId('mp-claim-0').click()
    await expect(pageA.getByTestId('mp-name-entry-input')).toHaveValue('Alpha')

    await expect(pageB.getByTestId('mp-claim-1')).toBeEnabled({ timeout: 5_000 })
    await pageB.getByTestId('mp-claim-1').click()
    await pageB.getByTestId('mp-name-entry-input').fill('Bravo')

    await pageA.getByTestId('mp-launch-btn').click()
    await pageB.getByTestId('mp-launch-btn').click()
    await expect(pageA.locator('.nw-overlay-root.active')).toHaveCount(0)
    await expect(pageB.locator('.nw-overlay-root.active')).toHaveCount(0)

    // Page A performs F5 reload mid-flight -> automatically reclaims Ship 1 onto Name Entry screen
    await pageA.reload()
    await expect(pageA.getByTestId('mp-name-entry-input')).toBeVisible({ timeout: 10_000 })
    await expect(pageA.getByTestId('mp-name-notice')).toContainText('Ship 1 reclaimed')
    await expect(pageA.getByTestId('mp-score-row-1')).toContainText('Bravo', { timeout: 5_000 })

    // Page A presses Enter to launch right back into flight alongside Page B
    await pageA.keyboard.press('Enter')
    await expect(pageA.locator('.nw-overlay-root.active')).toHaveCount(0)

    // Immediately (< 2s, well inside 8,000 ms disconnectGrace) Page B returns to Lobby:
    // ghost session of Page A must already be evicted -> Connected Peers (1 / 31), with verified ✓ badge!
    await pageB.keyboard.press('Escape')
    await pageB.getByRole('button', { name: 'RETURN TO LOBBY' }).click()
    await expect(pageB.getByTestId('mp-peers-toggle')).toContainText(
      'Connected Peers (1 / 31)',
      { timeout: 5_000 }
    )
    await pageB.getByTestId('mp-peers-toggle').click()
    await expect(pageB.locator('.nw-peer-verified')).toHaveCount(1)

    // Interactive RPC Ping + Voice v2 per-pilot Mute & Volume mixer in Lobby across 390x844 & 844x390
    const pingBtn = pageB.locator('.nw-peer-ping-btn').first()
    await expect(pingBtn).toBeVisible()
    await pingBtn.click()
    await expect(pageB.locator('.nw-mp-peer-net').first()).toContainText('ms', { timeout: 5_000 })

    const lobbyMuteBtn = pageB.locator('.nw-peer-mute-btn').first()
    await expect(lobbyMuteBtn).toHaveText('Mute')
    await lobbyMuteBtn.click()
    await expect(lobbyMuteBtn).toHaveText('Unmute')
    await expect(pageB.locator('.nw-peer-voice').first()).toContainText('MUTED')

    const lobbyVol = pageB.locator('.nw-mp-peer-audio input[type="range"]').first()
    await lobbyVol.fill('0.5')
    await expect(lobbyVol).toHaveValue('0.5')

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 }
    ]) {
      await pageB.setViewportSize(vp)
      const overflow = await pageB.evaluate(() => {
        const list = document.querySelector<HTMLElement>('.nw-mp-peer-list')
        const card = document.querySelector<HTMLElement>('.nw-mp-peer-card')
        return {
          docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          listOverflow: list ? list.scrollWidth > list.clientWidth + 1 : true,
          cardOverflow: card ? card.scrollWidth > card.clientWidth + 1 : true
        }
      })
      expect(overflow).toEqual({
        docOverflow: false,
        listOverflow: false,
        cardOverflow: false
      })
    }

    // Verify Settings -> General Microphone Input select renders cleanly
    await pageB.getByRole('button', { name: 'Settings' }).click()
    await pageB.getByTestId('settings-tab-general').click()
    await expect(pageB.getByTestId('settings-mic-device')).toBeVisible()
    await pageB.getByTestId('settings-done-btn').click()

    // Verify ESC Multiplayer Flight Menu on 844x390 landscape keeps RESUME FLIGHT visible & Room Pilots mixer working
    await pageA.setViewportSize({ width: 844, height: 390 })
    await pageA.keyboard.press('Escape')
    const resumeBtn = pageA.getByRole('button', { name: 'RESUME FLIGHT' })
    await expect(resumeBtn).toBeVisible()
    const resumeBox = await resumeBtn.boundingBox()
    expect(resumeBox).not.toBeNull()
    expect(resumeBox!.y + resumeBox!.height).toBeLessThanOrEqual(390)

    const flightMuteBtn = pageA.locator('.nw-mp-flight-pilot-row .nw-peer-mute-btn').first()
    await expect(flightMuteBtn).toHaveText('Mute')
    await flightMuteBtn.click()
    await expect(flightMuteBtn).toHaveText('Unmute')
    await expect(pageA.locator('.nw-mp-flight-pilot-row .nw-peer-voice').first()).toContainText(
      'MUTED'
    )
    const flightVol = pageA.locator('.nw-mp-flight-pilot-row input[type="range"]').first()
    await flightVol.fill('0.5')
    await expect(flightVol).toHaveValue('0.5')

    await context.close()
  })
})
