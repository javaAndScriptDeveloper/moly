import { expect, test } from '@playwright/test'
import { listNames, t } from '../src/renderer/src/strings/t'
import { close } from './launch'
import { launchWithSkillFlow, startFlowSession, tool } from './skill-flow-fixture'

test('a session’s skill flow is edited, applied, saved and turned off', async () => {
  const launched = await launchWithSkillFlow()
  const { page } = launched
  try {
    await startFlowSession(page)
    const composer = page.getByRole('textbox', { name: t('chat.composerLabel') })
    await composer.fill(
      [
        tool('start_work', { title: 'Add a dark theme' }),
        tool('work_built', { item: 'W1' }),
        tool('start_work', { title: 'Session names follow the ticket' })
      ].join('\n')
    )
    await composer.press('Enter')
    await page.getByRole('button', { name: t('work.line.open') }).click()
    const panel = page.getByRole('region', { name: t('work.panel.tab'), exact: true })
    const stepsOf = (): Promise<string[][]> =>
      page.evaluate(() =>
        window.moly
          .getState()
          .then(
            (state) =>
              state.sessions[0].work?.items.map((item) => item.steps.map(({ skill }) => skill)) ??
              []
          )
      )

    await panel.getByRole('button', { name: t('work.panel.edit') }).click()
    const remove = panel.getByRole('button', { name: t('skillFlows.remove') })
    await remove.first().click()
    await expect(panel.getByText(t('work.panel.removed'), { exact: true })).toBeVisible()
    await panel.getByRole('button', { name: t('work.panel.undoRemove') }).click()
    await expect(panel.getByText(t('work.panel.removed'), { exact: true })).toBeHidden()
    await remove.first().click()
    await panel.getByRole('button', { name: t('skillFlows.add') }).click()
    await panel.getByLabel(t('work.panel.find')).fill('gam')
    await expect(panel.getByRole('button', { name: /^beta/ })).toBeHidden()
    await panel.getByRole('button', { name: /^gamma/ }).click()
    await expect(panel.getByText(t('work.panel.added'), { exact: true })).toBeVisible()
    await panel.getByRole('button', { name: t('work.panel.apply') }).click()

    await expect
      .poll(() => page.evaluate(() => window.moly.getState().then((s) => s.sessions[0].skillFlow)))
      .toEqual({ name: 'Build flow', skills: ['beta', 'gamma'] })
    expect(await stepsOf()).toEqual([
      ['alpha', 'beta'],
      ['beta', 'gamma']
    ])
    await expect(
      page
        .getByText(
          t('work.flow.changed', {
            change: 'gamma added after beta; alpha removed',
            steps: 'beta, gamma, fixes'
          }),
          { exact: true }
        )
        .first()
    ).toBeVisible()

    await panel.getByRole('button', { name: t('work.panel.saveAs') }).click()
    await panel.getByLabel(t('work.panel.saveName')).fill('Review flow')
    await panel.getByRole('button', { name: t('work.panel.save'), exact: true }).click()
    await expect(panel.getByRole('status')).toContainText(
      t('work.panel.saved', { name: 'Review flow' })
    )

    await panel.getByRole('button', { name: t('work.panel.turnOff') }).click()
    await expect
      .poll(() => page.evaluate(() => window.moly.getState().then((s) => s.sessions[0].skillFlow)))
      .toBeUndefined()
    expect(await stepsOf()).toHaveLength(2)
    expect(
      await page.evaluate(() => window.moly.getState().then((s) => s.sessions[0].work?.flow))
    ).toEqual({ name: 'Build flow', skills: ['beta', 'gamma'] })
    await expect(
      panel.getByText(
        t('work.panel.checksOff', {
          items: listNames(['Add a dark theme', 'Session names follow the ticket'])
        }),
        { exact: true }
      )
    ).toBeVisible()

    await page.getByRole('button', { name: 'Skills', exact: true }).click()
    await page
      .getByRole('navigation', { name: t('skills.sidebar'), exact: true })
      .getByRole('button', { name: t('skillFlows.title'), exact: true })
      .click()
    const card = page
      .getByRole('region', { name: 'Skills', exact: true })
      .getByRole('article', { name: 'Review flow', exact: true })
    for (const step of ['beta', 'gamma'])
      await expect(
        card.getByRole('button', { name: `${t('skillFlows.card.removeStep')}: ${step}` })
      ).toBeVisible()
  } finally {
    await close(launched)
  }
})
