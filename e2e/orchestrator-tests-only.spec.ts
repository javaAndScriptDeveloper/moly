import { expect, test, type Locator, type Page } from '@playwright/test'
import { MAX_NUDGES } from '../src/shared/work-step-state'
import type { Finding } from '../src/main/work/work-items'
import { TESTS_ONLY_STEP } from '../src/shared/work-step'
import { t } from '../src/renderer/src/strings/t'
import { fixtureGitEnv, runGit } from '../tests/fixtures/git'
import { TURN, close, openOrchestrator, openRecentlyDone, type Launched } from './launch'
import { launchOrchestrated, tool } from './skill-flow-fixture'

// The fake planner makes each goal one task titled by it, whose builder runs what follows SH in its
// worktree: each rewrites only notes.test.js, keeping its assertion or taking it out.
const KEEPS =
  "SH printf 'assert.ok(saved)\\nassert.ok(listed)\\n' > notes.test.js && git commit -qam 'Check the list too'"
const REMOVES = "SH printf 'save()\\n' > notes.test.js && git commit -qam 'Drop the save check'"
const REMARK = { where: 'notes.test.js:1', finding: 'The save check is gone' }

// notes-app with one test file and tests that pass. The fake agent's replies are ignored by git and
// copied into every worktree, so using them up leaves a task's changes to the test file alone. The
// fake checker answers the tests-only check with the given findings.
function launchProject(findings: Omit<Finding, 'id'>[]): Promise<Launched> {
  const replies = [
    {
      when: 'still check what they checked before',
      text: tool('report_check', { item: 'W1', step: TESTS_ONLY_STEP, fresh: true, findings })
    },
    // The builder neither fixes nor declines the remark, so it is reminded until its item is stuck.
    { when: REMARK.finding, text: 'Still deciding' },
    ...Array.from({ length: MAX_NUDGES }, () => ({ when: 'steps left', text: 'Still deciding' }))
  ]
  return launchOrchestrated(
    {
      'package.json': JSON.stringify({ scripts: { test: 'true' } }),
      'notes.test.js': 'assert.ok(saved)\n',
      '.gitignore': 'fake-replies.json\n',
      '.worktreeinclude': 'fake-replies.json\n',
      'fake-replies.json': JSON.stringify(replies)
    },
    ({ settings }) => {
      settings.taskChecks = 'Build flow'
      settings.testsPerTask = 'all'
    }
  )
}

async function giveGoal(page: Page, goal: string): Promise<void> {
  await openOrchestrator(page)
  const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
  await composer.fill(tool('add_goal', { goal }))
  await composer.press('Enter')
}

const taskRow = (page: Page, title: string): Locator =>
  page
    .getByRole('region', { name: t('orchestrator.tasks'), exact: true })
    .locator('[data-orchestrator-task]')
    .and(page.getByRole('listitem', { name: title, exact: true }))

// The skills of every check the task's builder had.
async function checkedSteps(page: Page): Promise<string[][]> {
  const state = await page.evaluate(() => window.moly.getState())
  const builderId = state.tasks.find(({ orchestratorHome }) => !orchestratorHome)?.builderSessionId
  const work = state.sessions.find(({ id }) => id === builderId)?.work
  return (work?.items ?? []).map(({ steps }) => steps.map(({ skill }) => skill))
}

test('a task that only changes a test and keeps its assertions gets the tests-only check alone and merges', async () => {
  const launched = await launchProject([])
  const { page, dir, repo } = launched
  const env = fixtureGitEnv(dir)
  const row = taskRow(page, KEEPS)
  const accept = row.getByRole('button', { name: t('orchestrator.accept'), exact: true })
  try {
    await giveGoal(page, KEEPS)
    await expect(accept).toBeVisible(TURN)
    expect(await checkedSteps(page)).toEqual([[TESTS_ONLY_STEP]])

    await row.getByRole('button', { name: KEEPS, exact: true }).click()
    await expect(
      row
        .getByRole('group', { name: t('orchestrator.task.checks', { title: KEEPS }) })
        .getByRole('list', { name: t('orchestrator.task.round', { round: 1 }) })
        .getByRole('listitem')
    ).toHaveText([
      `${t('work.panel.testsOnlyStep')}${t('work.panel.testsOnlyChecked')}`,
      `${t('orchestrator.task.tests')}${t('orchestrator.task.testsPassed')}`
    ])

    await accept.click()
    await openRecentlyDone(page)
    await expect(row.getByText(t('orchestrator.mergedBy.author'), { exact: true })).toBeVisible(
      TURN
    )
    expect(await runGit(env, repo, 'log', '--first-parent', '--format=%s', 'main')).toMatch(
      /^Merge branch '.+'\nFixture files\n/
    )
    expect(await runGit(env, repo, 'show', 'main:notes.test.js')).toBe(
      'assert.ok(saved)\nassert.ok(listed)'
    )
  } finally {
    await close(launched)
  }
})

test('a task that removes an assertion gets a remark from the tests-only check, which reaches its builder, and does not merge', async () => {
  const launched = await launchProject([{ ...REMARK, severity: 'major', scope: 'item' }])
  const { page } = launched
  const stuck = page.getByRole('article', {
    name: t('orchestrator.stuck.label', { title: REMOVES })
  })
  try {
    await giveGoal(page, REMOVES)
    await expect(stuck).toBeVisible(TURN)
    expect(await checkedSteps(page)).toEqual([[TESTS_ONLY_STEP]])
    await expect(
      page.getByRole('button', { name: t('orchestrator.accept'), exact: true })
    ).toHaveCount(0)

    await stuck.getByRole('button', { name: t('orchestrator.stuck.show') }).click()
    await expect(page.getByRole('region', { name: t('chat.transcript') })).toContainText(
      t('work.checker.remark', { id: 'F1', ...REMARK })
    )
  } finally {
    await close(launched)
  }
})
