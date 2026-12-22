import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { t } from '../src/renderer/src/strings/t'
import { close } from './launch'
import { launchWithSkillFlow, startFlowSession, tool } from './skill-flow-fixture'

const FINDING = {
  where: 'src/space.ts:12',
  finding: 'The last space is not saved on close',
  severity: 'major',
  scope: 'item'
}

// The agent answers each nudge with a question, so no more nudges come while the test acts.
async function askOnNudge(page: Page, ...replies: { when: string; text: string }[]): Promise<void> {
  const { tasks } = await page.evaluate(() => window.moly.getState())
  const ask = { when: 'steps left', text: 'Should I carry on?' }
  await writeFile(
    join(tasks[0].worktreePath, 'fake-replies.json'),
    JSON.stringify([...replies, ask, ask])
  )
}

const state = (page: Page): ReturnType<typeof window.moly.getState> =>
  page.evaluate(() => window.moly.getState())

async function send(page: Page, ...lines: string[]): Promise<void> {
  const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
  await composer.fill(lines.join('\n'))
  await composer.press('Enter')
}

test('an item being checked when checks are turned off is still checked to done, and no new item opens', async () => {
  const launched = await launchWithSkillFlow()
  const { page } = launched
  try {
    await startFlowSession(page)
    await askOnNudge(page)
    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    await send(
      page,
      tool('start_work', { title: 'Add a dark theme' }),
      tool('work_built', { item: 'W1' }),
      tool('report_check', { item: 'W1', step: 'alpha', fresh: true, findings: [FINDING] })
    )
    await expect(transcript.getByText('echo: Should I carry on?')).toBeVisible()

    await page.getByRole('button', { name: t('work.line.open') }).click()
    const panel = page.getByRole('region', { name: t('work.panel.tab'), exact: true })
    await panel.getByRole('button', { name: t('work.panel.turnOff') }).click()
    await expect.poll(async () => (await state(page)).sessions[0]?.skillFlow).toBeUndefined()

    await send(
      page,
      tool('report_check', { item: 'W1', step: 'beta', fresh: true, findings: [] }),
      tool('report_fixes', {
        item: 'W1',
        decisions: [{ finding: 'F1', outcome: 'applied', change: 'Saved on close' }]
      }),
      tool('work_status', { item: 'W1' })
    )
    await expect(transcript.getByText(/tool:work_status:/)).toBeVisible()
    expect((await state(page)).sessions[0]?.work?.items).toMatchObject([
      { id: 'W1', state: 'done', fixes: 'passed' }
    ])

    await send(page, tool('start_work', { title: 'Session names follow the ticket' }))
    await expect(transcript.getByText(/tool:start_work:/)).toHaveCount(2)
    expect((await state(page)).sessions[0]?.work?.items.map(({ id }) => id)).toEqual(['W1'])
  } finally {
    await close(launched)
  }
})

test('steps changed while an item is checked leave its steps, and the next item takes them', async () => {
  const launched = await launchWithSkillFlow()
  const { page } = launched
  try {
    await startFlowSession(page)
    // The change of steps reaches the agent with its next prompt, which it answers by opening W2.
    const next = tool('start_work', { title: 'Session names follow the ticket' })
    await askOnNudge(page, { when: 'Steps now: beta, gamma', text: next })
    await send(
      page,
      tool('start_work', { title: 'Add a dark theme' }),
      tool('work_built', { item: 'W1' })
    )
    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    await expect(transcript.getByText('echo: Should I carry on?')).toBeVisible()

    await page.evaluate(async () => {
      const { sessions } = await window.moly.getState()
      await window.moly.editSkillFlow(sessions[0].id, ['beta', 'gamma'])
    })
    await send(page, 'Carry on')
    await expect
      .poll(async () =>
        (await state(page)).sessions[0]?.work?.items.map(({ id, state, steps }) => ({
          id,
          state,
          steps: steps.map(({ skill }) => skill)
        }))
      )
      .toEqual([
        { id: 'W1', state: 'checking', steps: ['alpha', 'beta'] },
        { id: 'W2', state: 'building', steps: ['beta', 'gamma'] }
      ])
  } finally {
    await close(launched)
  }
})
