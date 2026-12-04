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

    // Both tabs should connect and see 1 peer in Connected Peers toggle + 4 3D ship slots
    await expect(pageA.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
    await expect(pageB.getByText(/Connected Peers \(1 \/ 31\)/)).toBeVisible({ timeout: 10_000 })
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
})
