import { realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { defaultState } from '../src/main/store'
import { t } from '../src/renderer/src/strings/t'
import { askMe, close, launch, openOrchestrator } from './launch'

async function seedProject(dir: string): Promise<void> {
  const state = defaultState()
  state.projects.push({
    id: 'project',
    spaceId: state.spaces[0].id,
    name: 'notes-app',
    slug: 'notes-app',
    repoPath: realpathSync(join(dir, 'notes-app')),
    secrets: [],
    overrides: {}
  })
  await mkdir(join(dir, 'user-data'), { recursive: true })
  await writeFile(join(dir, 'user-data', 'state.json'), JSON.stringify(state))
}

test("a session's reply given to the orchestrator becomes one goal its planner plans", async () => {
  const launched = await launch(seedProject)
  const { page } = launched
  try {
    await openOrchestrator(page)
    await askMe(page)
    const transcript = page.getByRole('region', { name: t('chat.transcript') })
    const give = transcript.getByRole('button', { name: t('chat.giveToOrchestrator') })
    // The fake agent echoes the prompt back as its reply.
    const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await composer.fill('Status?')
    await composer.press('Enter')
    await transcript.getByText('echo: Status?').hover()
    await expect(transcript.getByRole('button', { name: t('chat.copyReply') })).toBeVisible()
    await expect(give).toHaveCount(0)

    const sessionId = await page.evaluate(async () => {
      const { session } = await window.moly.createTask({
        projectId: 'project',
        title: 'Notes work',
        agent: 'claude'
      })
      await window.moly.sendPrompt(session.id, 'Add search [3]')
      return session.id
    })
    await page
      .getByRole('navigation', { name: t('sidebar.label') })
      .getByRole('button', { name: 'Notes work', exact: true })
      .click()
    const reply = transcript.getByText('echo: Add search [3]')
    await expect(reply).toBeVisible()

    await reply.hover()
    await give.dblclick()
    await expect(
      transcript.getByRole('button', { name: t('chat.givenToOrchestrator') })
    ).toBeDisabled()
    const goals = (): Promise<unknown> =>
      page.evaluate(async () =>
        (await window.moly.getOrchestrator('project')).goals.map(({ text, source, plan }) => ({
          text,
          source,
          plan: plan.state
        }))
      )
    const { sessions } = await page.evaluate(() => window.moly.getState())
    const sessionTitle = sessions.find(({ id }) => id === sessionId)?.name
    await expect.poll(goals).toEqual([
      {
        text: 'echo: Add search [3]',
        source: { kind: 'session', sessionId, sessionTitle },
        plan: 'proposed'
      }
    ])
  } finally {
    await close(launched)
  }
})
