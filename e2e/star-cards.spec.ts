import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { t } from '../src/renderer/src/strings/t'
import { openFixture, sendEvent, sides, type Sides } from './frontend-fixture'
import { giveStarFocus, seedStarScene } from './star-fixture'

const resize = (app: ElectronApplication, width: number, height: number): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height),
    [width, height]
  )

// No field may have the focus either.
async function letStarOpen(page: Page): Promise<void> {
  await giveStarFocus(page)
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await expect(page.locator('.star-card')).toBeVisible()
}

const overlap = (a: Sides, b: Sides): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

for (const scene of ['fall', 'corner'] as const) {
  test(`the ${scene} card leaves the chat, the preview and the update card free`, async () => {
    test.setTimeout(60_000)
    const fixture = await openFixture((dir) => seedStarScene(dir, scene, ['home', 'work']))
    const { app, page } = fixture.launched
    try {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await resize(app, 1400, 850)
      await letStarOpen(page)
      const card = page.locator('.star-card')
      const panel = card.locator('.star-panel')
      const preview = page.getByRole('region', { name: t('preview.title'), exact: true })
      const foot = page.locator('.chat-foot')
      await expect
        .poll(async () => (await sides(card)).right <= (await sides(preview)).left)
        .toBe(true)
      expect((await sides(card)).bottom).toBeLessThanOrEqual((await sides(foot)).top)

      const field = page.locator('.composer textarea')
      await field.click()
      await page.keyboard.type('one ')
      await card.getByRole('radio', { name: '@work' }).click()
      await page.keyboard.type('two')
      await expect(field).toHaveValue('one two')
      await expect(card.getByRole('radio', { name: '@work' })).toBeChecked()

      await preview.getByRole('button', { name: t('preview.full'), exact: true }).click()
      await expect(panel).toBeHidden()
      await preview.getByRole('button', { name: t('preview.restore'), exact: true }).click()
      await expect(panel).toBeVisible()
      await field.click()

      await sendEvent(app, {
        type: 'update-ready',
        update: { shortCommit: 'bbbbbbb', tasks: 3, failure: null }
      })
      const updateCard = page.getByRole('region', { name: t('updateCard.title'), exact: true })
      await expect(updateCard).toBeVisible()
      for (const height of [950, 600]) {
        await resize(app, 1400, height)
        await expect
          .poll(async () => overlap(await sides(panel), await sides(updateCard)))
          .toBe(false)
        expect((await sides(card)).bottom).toBeLessThanOrEqual((await sides(foot)).top)
      }

      await card.getByRole('button', { name: t('star.later') }).click()
      await expect(card).toHaveCount(0)
      await page.keyboard.type('!')
      await expect(field).toHaveValue('one two!')
    } finally {
      await fixture.close()
    }
  })
}
