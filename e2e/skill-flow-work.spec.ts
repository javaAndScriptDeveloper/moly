import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { t } from '../src/renderer/src/strings/t'
import { close } from './launch'
import { launchWithSkillFlow, startFlowSession, tool } from './skill-flow-fixture'

test('a work item goes through every step to done, and a missed step brings one nudge', async () => {
  const launched = await launchWithSkillFlow()
  const { page } = launched
  const state = (): ReturnType<typeof window.moly.getState> =>
    page.evaluate(() => window.moly.getState())
  try {
    await startFlowSession(page)
    const worktree = (await state()).tasks[0].worktreePath
    await writeFile(
      join(worktree, 'fake-replies.json'),
      JSON.stringify([
        {
          when: 'steps left',
          text: [
            tool('report_check', { item: 'W1', step: 'beta', fresh: true, findings: [] }),
            tool('report_fixes', {
              item: 'W1',
              decisions: [{ finding: 'F1', outcome: 'applied', change: 'Saved on close' }]
            })
          ].join('\n')
        }
      ])
    )

    const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await composer.fill(
      [
        tool('start_work', { title: 'Add a dark theme' }),
        tool('work_built', { item: 'W1' }),
        tool('report_check', {
          item: 'W1',
          step: 'alpha',
          fresh: true,
          findings: [
            {
              where: 'src/space.ts:12',
              finding: 'The last space is not saved on close',
              severity: 'major',
              scope: 'item'
            }
          ]
        })
      ].join('\n')
    )
    await composer.press('Enter')

    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    await expect(transcript.getByText(/tool:report_fixes:/)).toBeVisible()
    await expect
      .poll(async () => (await state()).sessions[0]?.work?.items)
      .toEqual([
        {
          id: 'W1',
          title: 'Add a dark theme',
          state: 'done',
          steps: [
            { skill: 'alpha', status: 'passed', findings: 1 },
            { skill: 'beta', status: 'passed', findings: 0 }
          ],
          fixes: 'passed',
          counts: { found: 1, outside: 0, applied: 1, rejected: 0 },
          nudges: 0,
          lastReportAt: expect.any(String)
        }
      ])
    await expect.poll(async () => (await state()).sessions[0]?.status).toBe('idle')
    const nudge = 'Add a dark theme: steps left: beta, fixes.'
    await expect(transcript.getByText(nudge, { exact: true })).toHaveCount(1)
    await expect(transcript.getByText(`scripted reply to: ${nudge}`)).toHaveCount(1)
    await expect(page.getByRole('button', { name: t('work.line.open') })).toBeHidden()
  } finally {
    await close(launched)
  }
})
