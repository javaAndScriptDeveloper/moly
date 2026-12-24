import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { readLibraryIndex, writeLibraryIndex } from '../src/main/skills/library-index'
import { t } from '../src/renderer/src/strings/t'
import { AGENT_KINDS } from '../src/shared/types'
import { close, openOrchestrator } from './launch'
import { launchOrchestrated, launchWithSkillFlow } from './skill-flow-fixture'

const WIDTH = 960

// Long names, so a clipped menu cuts off text that a label check would miss.
const OFFER = {
  models: [1, 2, 3].map((n) => ({ value: `m${n}`, name: `Fixture model number ${n} wide` })),
  efforts: ['low', 'medium', 'high'].map((value) => ({ value, name: `Effort ${value}` }))
}

// Whether an open ChoiceMenu's card lies inside the window, and the option names that are not
// the topmost element at their own centre as the menu opened.
function menuShown(list: Element): { inWindow: boolean; items: number; hidden: string[] } {
  const card = list.closest('.pop')?.getBoundingClientRect()
  if (!card) throw new Error('The menu has no .pop card around it')
  const items = [...list.querySelectorAll('[role=menuitemradio]')]
  const hidden = items.flatMap((item) => {
    const name = item.getAttribute('aria-label') ?? ''
    const text = [...item.querySelectorAll('*')].find((node) => node.textContent === name)
    if (!text) return [name]
    const box = text.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return hit && text.contains(hit) ? [] : [name]
  })
  const inWindow =
    card.left >= 0 &&
    card.top >= 0 &&
    card.right <= window.innerWidth &&
    card.bottom <= window.innerHeight
  return { inWindow, items: items.length, hidden }
}

test(`every Who builds menu opens in full inside a ${WIDTH}px window`, async () => {
  const launched = await launchOrchestrated(
    { 'package.json': JSON.stringify({ scripts: { test: 'true' } }) },
    (_orchestrator, _tip, _project, state) => {
      for (const agent of AGENT_KINDS) state.agentOffers[agent] = OFFER
    }
  )
  const { page, app } = launched
  try {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 800),
      WIDTH
    )
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(WIDTH)
    await openOrchestrator(page)
    const panel = page.getByRole('region', { name: t('orchestrator.tasks'), exact: true })
    await panel.getByRole('button', { name: t('orchestrator.panel.settings') }).click()
    const rows = panel
      .getByRole('list', { name: t('orchestrator.whoBuilds.title') })
      .getByRole('listitem')
      .or(panel.getByRole('group', { name: t('orchestrator.whoBuilds.plannerRow') }))
    await expect(rows.first()).toBeVisible()
    const rowNames = await rows.evaluateAll((all) => all.map((row) => row.ariaLabel ?? ''))
    expect(rowNames.length).toBeGreaterThan(1)
    expect(rowNames, 'every Who builds row is named').not.toContain('')
    for (const row of rowNames)
      for (const key of ['agent', 'model', 'effort'] as const) {
        const label = t(`orchestrator.whoBuilds.${key}`, { row })
        await panel.getByRole('button', { name: label, exact: true }).click()
        const menu = page.getByRole('menu', { name: label, exact: true })
        await expect(menu.getByRole('menuitemradio').first()).toBeVisible()
        const shown = await menu.evaluate(menuShown)
        expect(shown, label).toMatchObject({ inWindow: true, hidden: [] })
        expect(shown.items, label).toBeGreaterThan(1)
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
      }
  } finally {
    await close(launched)
  }
})

const LONG_SKILLS = [1, 2, 3, 4].map((n) => `long-fixture-review-of-the-whole-change-${n}`)

// Whether the card around a ChoiceMenu line scrolls sideways, and whether every wrapped row of
// that line lies inside the card and is the topmost element there.
function lineShown(line: Element): { sideways: boolean; readable: boolean } {
  const card = line.closest('.pop')
  if (!card) throw new Error('The menu has no .pop card around it')
  const range = document.createRange()
  range.selectNodeContents(line)
  const edge = card.getBoundingClientRect()
  const boxes = [...range.getClientRects()]
  const readable =
    boxes.length > 0 &&
    boxes.every((box) => {
      const inside =
        box.left >= edge.left &&
        box.right <= edge.right &&
        box.top >= edge.top &&
        box.bottom <= edge.bottom
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return inside && line.contains(hit)
    })
  return { sideways: card.scrollWidth > card.clientWidth, readable }
}

test('a choice menu in a table wraps a long preset line instead of scrolling sideways', async () => {
  const launched = await launchWithSkillFlow(async (dir) => {
    const library = join(dir, 'moly', 'skills')
    await writeLibraryIndex(library, {
      ...(await readLibraryIndex(library)),
      skillFlows: [{ id: 'flow', name: 'Build flow', skills: LONG_SKILLS }]
    })
  })
  const { page } = launched
  try {
    await page.getByRole('button', { name: 'Skills', exact: true }).click()
    await page
      .getByRole('navigation', { name: t('skills.sidebar'), exact: true })
      .getByRole('button', { name: t('skillFlows.title'), exact: true })
      .click()
    const label = t('skillFlows.places.allNew')
    await page.getByRole('button', { name: label, exact: true }).click()
    const menu = page.getByRole('menu', { name: label, exact: true })
    await expect(menu).toBeVisible()
    expect(await menu.getByText(LONG_SKILLS[3]).evaluate(lineShown)).toEqual({
      sideways: false,
      readable: true
    })
  } finally {
    await close(launched)
  }
})
