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
const REMARK = 'The last space is not saved on close'

type CheckerRecord = { step: string; spawnedBySessionId: string | null }

test('each check runs in a session of its own and its remarks reach the builder', async () => {
  let worktree = ''
  let mainCommit = ''
  const launched = await launchWithSkillFlow(async (dir, state) => {
    const env = fixtureGitEnv(dir)
    const repo = join(dir, 'notes-app')
    worktree = join(dir, 'worktrees', 'reopen')
    await runGit(env, repo, 'worktree', 'add', '-b', 'moly/reopen', worktree)
    mainCommit = await runGit(env, repo, 'rev-parse', 'main')
    const project = addProject(state, repo, state.spaces[0].id)
    state.tasks.push(
      taskOf('reopen', {
        projectId: project.id,
        title: TITLE,
        branch: 'moly/reopen',
        worktreePath: worktree,
        baseCommit: mainCommit
      })
    )
    state.sessions.push(
      sessionOf('builder', {
        taskId: 'reopen',
        accountId: 'start-account',
        name: 'Builder',
        skillFlow: { name: 'Build flow', skills: ['alpha', 'beta'], fresh: {} }
      })
    )
  })
  const { page } = launched
  const state = (): ReturnType<typeof window.moly.getState> =>
    page.evaluate(() => window.moly.getState())
  try {
    await writeFile(
      join(worktree, 'fake-replies.json'),
      JSON.stringify([
        {
          when: 'with alpha',
          text: tool('report_check', {
            item: 'W1',
            step: 'alpha',
            fresh: true,
            findings: [
              { where: 'src/space.ts:12', finding: REMARK, severity: 'major', scope: 'item' }
            ]
          })
        },
        {
          when: 'with beta',
          text: tool('report_check', { item: 'W1', step: 'beta', fresh: true, findings: [] })
        },
        {
          when: 'the checks found these remarks',
          text: tool('report_fixes', {
            item: 'W1',
            decisions: [{ finding: 'F1', outcome: 'applied', change: 'Saved on close' }]
          })
        }
      ])
    )
    // The builder is seeded past the task start that turns a preset's skills on, and a check runs
    // only on an agent that sees its skill.
    expect(
      await page.evaluate(() =>
        window.moly.placeSkills(['alpha', 'beta'], ['base:claude', 'base:codex'])
      )
    ).toMatchObject({ changed: 4, failed: [] })
    await openSpace(page, 'Default')
    await page
      .getByRole('navigation', { name: t('sidebar.label') })
      .getByText('Builder')
      .click()
    // A checker is removed as soon as it reports, so under load the first can be gone before the
    // second starts: every checker the app ever held is collected from its state events.
    await page.evaluate(() => {
      const checkers = new Map<string, CheckerRecord>()
      Object.assign(window, { checkerSessions: checkers })
      window.moly.onEvent((event) => {
        if (event.type !== 'state') return
        for (const { id, checker, spawnedBySessionId } of event.state.sessions)
          if (checker) checkers.set(id, { step: checker.step, spawnedBySessionId })
      })
    })
    const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await composer.fill(
      [tool('start_work', { title: TITLE }), tool('work_built', { item: 'W1' })].join('\n')
    )
    await composer.press('Enter')

    await expect
      .poll(async () =>
        (
          await page.evaluate(() => [
            ...(
              window as unknown as { checkerSessions: Map<string, CheckerRecord> }
            ).checkerSessions.values()
          ])
        ).sort((a, b) => a.step.localeCompare(b.step))
      )
      .toEqual([
        { step: 'alpha', spawnedBySessionId: 'builder' },
        { step: 'beta', spawnedBySessionId: 'builder' }
      ])

    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    await expect(
      transcript.getByText(
        t('work.checker.remark', { id: 'F1', where: 'src/space.ts:12', finding: REMARK }),
        { exact: false }
      )
    ).not.toHaveCount(0)
    await expect(transcript.getByText(/tool:report_fixes:/)).toBeVisible()
    await expect
      .poll(async () => (await state()).sessions.find(({ id }) => id === 'builder')?.work?.items)
      .toEqual([
        {
          id: 'W1',
          title: TITLE,
          state: 'done',
          steps: [
            { skill: 'alpha', status: 'passed', findings: 1 },
            { skill: 'beta', status: 'passed', findings: 0 }
          ],
          fixes: 'passed',
          counts: { found: 1, outside: 0, applied: 1, rejected: 0 },
          nudges: 0,
          checkedAt: mainCommit,
          lastReportAt: expect.any(String)
        }
      ])
    await expect.poll(async () => (await state()).sessions.map(({ id }) => id)).toEqual(['builder'])
    await expect(transcript.getByText(/steps left/)).toHaveCount(0)
  } finally {
    await close(launched)
  }
})
