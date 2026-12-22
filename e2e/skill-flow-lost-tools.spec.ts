import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { addProject } from '../src/main/spaces'
import { t } from '../src/renderer/src/strings/t'
import { fixtureGitEnv, runGit } from '../tests/fixtures/git'
import { sessionOf, taskOf } from '../tests/fixtures/session'
import { close, openSpace } from './launch'
import { launchWithSkillFlow, tool } from './skill-flow-fixture'

const TITLE = 'Add a dark theme'
const LOST = t('work.lostTools', { items: 'W1' })

test('a session whose open item lost its flow says so, and Restore lets the agent report it to done', async () => {
  let worktree = ''
  const launched = await launchWithSkillFlow(async (dir, state) => {
    const env = fixtureGitEnv(dir)
    const repo = join(dir, 'notes-app')
    worktree = join(dir, 'worktrees', 'lost')
    await runGit(env, repo, 'worktree', 'add', '-b', 'moly/lost', worktree)
    const project = addProject(state, repo, state.spaces[0].id)
    state.tasks.push(
      taskOf('lost', {
        projectId: project.id,
        title: TITLE,
        branch: 'moly/lost',
        worktreePath: worktree,
        baseCommit: await runGit(env, repo, 'rev-parse', 'main')
      })
    )
    // W1 is mid-check, and neither the session nor its work has a flow.
    state.sessions.push(
      sessionOf('builder', {
        taskId: 'lost',
        accountId: 'start-account',
        name: 'Builder',
        work: {
          chain: 'builder',
          unchecked: [],
          items: [
            {
              id: 'W1',
              title: TITLE,
              state: 'checking',
              steps: [
                { skill: 'alpha', status: 'waiting', findings: 0 },
                { skill: 'beta', status: 'waiting', findings: 0 }
              ],
              fixes: 'none',
              counts: { found: 0, outside: 0, applied: 0, rejected: 0 },
              nudges: 0
            }
          ]
        }
      })
    )
  })
  const { page } = launched
  try {
    await writeFile(
      join(worktree, 'fake-replies.json'),
      JSON.stringify([
        {
          when: 'Work-flow tools are back for W1',
          text: [
            tool('report_check', { item: 'W1', step: 'alpha', fresh: true, findings: [] }),
            tool('report_check', { item: 'W1', step: 'beta', fresh: true, findings: [] })
          ].join('\n')
        }
      ])
    )
    await openSpace(page, 'Default')
    await page
      .getByRole('navigation', { name: t('sidebar.label') })
      .getByText('Builder')
      .click()
    const line = page.getByRole('status').filter({ hasText: LOST })
    await expect(line).toBeVisible()

    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await composer.fill(tool('work_status', { item: 'W1' }))
    await composer.press('Enter')
    await expect(transcript.getByText(`tool:work_status:${LOST}`)).toBeVisible()

    await line.getByRole('button', { name: t('work.restoreTools') }).click()
    await expect(line).toBeHidden()
    await expect(transcript.getByText(/tool:report_check:/)).not.toHaveCount(0)
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.moly.getState())).sessions.find(
            ({ id }) => id === 'builder'
          )?.work?.items[0]
      )
      .toMatchObject({ id: 'W1', state: 'done' })
  } finally {
    await close(launched)
  }
})
