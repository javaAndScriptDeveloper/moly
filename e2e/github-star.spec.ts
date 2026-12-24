import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { t } from '../src/renderer/src/strings/t'
import { close, launch, openSpace } from './launch'
import { giveStarFocus, seedStarScene, starLooks } from './star-fixture'

test('a star scene never interrupts typing in the chat, and one click gives the star', async () => {
  const launched = await launch((dir) => seedStarScene(dir, 'corner', ['home']))
  const { page, dir, repo } = launched
  try {
    await page.evaluate(async (repoPath) => {
      const state = await window.moly.getState()
      const project = await window.moly.addProject({ repoPath, spaceId: state.spaces[0].id })
      await window.moly.createTask({ projectId: project.id, title: 'Chat', agent: 'claude' })
    }, repo)
    await openSpace(page, 'Default')
    const field = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await field.click()
    await giveStarFocus(page)

    const card = page.locator('.star-card.star-corner')
    await field.pressSequentially('typing is not interrupted')
    // Two quiet looks in a row open a scene, so a third shows that the field held it back.
    await expect.poll(() => starLooks(page)).toBeGreaterThan(2)
    await expect(card).toHaveCount(0)
    await expect(field).toBeFocused()

    await field.blur()
    await expect(card).toBeVisible()
    await expect(page.locator('body')).toBeFocused()

    await field.click()
    await field.press('End')
    await page.keyboard.type(' by the card')
    await card.getByRole('button', { name: t('star.give') }).click()
    await expect(card.getByRole('button', { name: t('star.given') })).toBeVisible()
    await page.keyboard.type('!')
    await expect(field).toHaveValue('typing is not interrupted by the card!')
    expect(await readFile(join(dir, 'gh', 'home', '.stub-star'), 'utf8')).toBe('204')
  } finally {
    await close(launched)
  }
})
