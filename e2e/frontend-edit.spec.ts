import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { ChatItem } from '../src/shared/types'
import { openFixture } from './frontend-fixture'

const TAILWIND_SIZES = [
  'xs',
  'sm',
  'base',
  'lg',
  'xl',
  ...['2', '3', '4', '5', '6', '7', '8', '9'].map((n) => `${n}xl`)
]

// A hot reload slower than the app's wait appends one notice to the written status.
const WRITTEN_TO_APP =
  /^Written to src\/App\.tsx(?: · No hot reload seen yet\. Reload the preview to check the edit\.)?$/

// The text of every user prompt, by session, from the moment it is installed.
async function recordPrompts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const prompts: { sessionId: string; text: string }[] = []
    Object.assign(window, { recordedPrompts: prompts })
    window.moly.onEvent((event) => {
      if (event.type !== 'chat' || event.item.kind !== 'user') return
      const item: Extract<ChatItem, { kind: 'user' }> = event.item
      const text = item.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
      prompts.push({ sessionId: event.sessionId, text: text.join('') })
    })
  })
}

async function frontendPrompts(page: Page, taskId: string): Promise<string[]> {
  return page.evaluate(async (taskId) => {
    const session = (await window.moly.getState()).sessions.find((session) => session.id === taskId)
    const { recordedPrompts } = window as unknown as {
      recordedPrompts: { sessionId: string; text: string }[]
    }
    return recordedPrompts
      .filter(({ sessionId }) => sessionId === session?.id)
      .map(({ text }) => text)
  }, taskId)
}

test('direct edits', async () => {
  test.setTimeout(180000)
  const fixture = await openFixture()
  try {
    const { page } = fixture.launched
    await recordPrompts(page)
    const panel = page.getByRole('region', { name: 'Preview', exact: true })
    const dock = page.getByRole('region', { name: 'Frontend pins' })
    let inspector = page.getByRole('region', { name: /^Inspector for pin/ })
    const status = (): ReturnType<typeof inspector.getByRole> => inspector.getByRole('status')
    const pin = (n: number): ReturnType<typeof dock.getByRole> =>
      dock.getByRole('listitem', { name: `Pin ${n}`, exact: true })
    const select = dock.getByRole('button', { name: 'Select' })
    const fontSize = (): ReturnType<typeof inspector.getByLabel> =>
      inspector.getByLabel('Font size')
    const app = join(fixture.worktree, 'src/App.tsx')
    const original = await readFile(app)
    const lead = (): Promise<{ fontSize: string; style: string | null }> =>
      fixture.preview.eval(`(() => {
        const lead = document.querySelector('[data-testid=lead]');
        return { fontSize: getComputedStyle(lead).fontSize, style: lead.getAttribute('style') };
      })()`)
    const pick = async (selector: string, n: number, file: string): Promise<void> => {
      if ((await select.getAttribute('aria-pressed')) !== 'true') await select.click()
      await expect(select).toHaveAttribute('aria-pressed', 'true')
      await fixture.preview.click(selector)
      await expect(pin(n)).toContainText(`${file}:`)
      await expect(pin(n)).not.toContainText('(unverified)')
      await dock.getByRole('button', { name: `Edit pin ${n}` }).click()
      inspector = page.getByRole('region', { name: `Inspector for pin ${n}` })
      await expect(inspector).toBeVisible()
    }

    await panel.getByRole('button', { name: 'Frontend', exact: true }).click()
    await pick('[data-testid=lead]', 1, 'src/App.tsx')
    await expect(fontSize()).toHaveValue('sm')
    const sizes = await fontSize()
      .locator('option')
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).filter(Boolean)
      )
    expect(sizes.length).toBeGreaterThan(0)
    expect(sizes.filter((size) => !TAILWIND_SIZES.includes(size))).toEqual([])
    await expect(
      inspector.getByLabel('Background').locator('option', { hasText: 'brand-500' })
    ).toHaveCount(1)

    await fontSize().selectOption('base')
    await expect.poll(lead).toEqual({ fontSize: '16px', style: 'font-size: 1rem;' })
    expect(await readFile(app)).toEqual(original)
    await inspector.getByRole('button', { name: 'Cancel' }).click()
    await expect(inspector).toBeHidden()
    await expect.poll(lead).toEqual({ fontSize: '14px', style: null })

    await dock.getByRole('button', { name: 'Edit pin 1' }).click()
    await fontSize().selectOption('base')
    await expect.poll(lead).toEqual({ fontSize: '16px', style: 'font-size: 1rem;' })
    await inspector.getByRole('button', { name: 'Apply' }).click()
    await expect.poll(() => readFile(app, 'utf8')).toContain('text-base text-slate-600')
    await expect.poll(lead).toEqual({ fontSize: '16px', style: null })
    await expect(status()).toHaveText(WRITTEN_TO_APP)

    await inspector.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => readFile(app)).toEqual(original)
    await expect.poll(lead).toEqual({ fontSize: '14px', style: null })

    await fontSize().selectOption('base')
    await expect.poll(lead).toEqual({ fontSize: '16px', style: 'font-size: 1rem;' })
    await page.evaluate((taskId) => window.moly.previewHistory(taskId, 'reload'), fixture.sessionId)
    await expect.poll(lead).toEqual({ fontSize: '14px', style: null })
    await expect(inspector.getByRole('button', { name: 'Apply' })).toBeHidden()
    expect(await readFile(app)).toEqual(original)

    await pick('[data-testid=card-action]', 2, 'src/Card.tsx')
    await inspector.getByLabel('Padding X').selectOption('6')
    await expect(status()).toHaveText('Shared component Card, 2 places')
    await expect(inspector.getByRole('button', { name: 'Send to agent' })).toBeVisible()

    await pick('[data-testid=cta]', 3, 'src/Button.tsx')
    await inspector.getByLabel('Padding X').selectOption('4')
    await expect(status()).toHaveText('The element has dynamic attributes or content')
    await inspector.getByRole('button', { name: 'Send to agent' }).click()
    await expect
      .poll(async () => (await frontendPrompts(page, fixture.sessionId)).at(-1) ?? '')
      .toContain(
        'Set padding-x to px-4 (was px-3) on <button class="px-3 py-1"> at src/Button.tsx:8; the element has dynamic attributes or content.'
      )
  } finally {
    await fixture.close()
  }
})
