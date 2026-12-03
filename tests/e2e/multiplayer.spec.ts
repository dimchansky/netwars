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

    // Both tabs should connect and see 1 peer in Connected Peers list
    await expect(pageA.getByText('Connected Peers (1 / 31)')).toBeVisible({ timeout: 10_000 })
    await expect(pageB.getByText('Connected Peers (1 / 31)')).toBeVisible({ timeout: 10_000 })

    // Wait for discovery window to enable Claim Ship buttons
    const claim0A = pageA.getByTestId('mp-claim-0')
    await expect(claim0A).toBeEnabled({ timeout: 5_000 })
    await claim0A.click()

    // Page B should observe Slot 1 occupied and claim Slot 2
    await expect(pageB.getByTestId('mp-slot-0')).toContainText('OCCUPIED', { timeout: 5_000 })
    const claim1B = pageB.getByTestId('mp-claim-1')
    await expect(claim1B).toBeEnabled({ timeout: 5_000 })
    await claim1B.click()

    // Page A should observe Slot 2 occupied
    await expect(pageA.getByTestId('mp-slot-1')).toContainText('OCCUPIED', { timeout: 5_000 })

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
    await expect(pageA.getByText('Connected Peers (0 / 31)')).toBeVisible({ timeout: 5_000 })

    await context.close()
  })

  test('third tab can join as spectator and enter arena', async ({ browser }) => {
    const context = await browser.newContext()
    const roomUrl = '/#room=e2e-spectate-02&m=tab&rate=70'

    const pilot = await context.newPage()
    const spectator = await context.newPage()

    await pilot.goto(roomUrl)
    await spectator.goto(roomUrl)

    await expect(pilot.getByText('Connected Peers (1 / 31)')).toBeVisible({ timeout: 10_000 })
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
})
