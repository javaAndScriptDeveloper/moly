// @vitest-environment jsdom
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SkillFlowPanel } from '../../src/renderer/src/components/SkillFlowPanel'
import { t } from '../../src/renderer/src/strings/t'
import type { Session, WorkItem } from '../../src/shared/types'
import { button, click, flush, mockMoly, render } from '../fixtures/dom'
import { sessionOf } from '../fixtures/session'
import { doneItem, workItem, workOf } from '../fixtures/work-item'

const FLOW = { name: 'Build flow', skills: ['alpha', 'beta', 'gamma'] }

function actions(): Record<string, ReturnType<typeof vi.fn>> {
  const calls = {
    runWorkStepAgain: vi.fn(async () => {}),
    skipWorkStep: vi.fn(async () => {}),
    closeWorkItem: vi.fn(async () => {}),
    unskipWorkStep: vi.fn(async () => {}),
    reopenWorkItem: vi.fn(async () => {})
  }
  mockMoly({ ...calls, readWorkChecks: async () => ({}) })
  return calls
}

async function panel(items: WorkItem[], patch: Partial<Session> = {}): Promise<HTMLElement> {
  const session = sessionOf('s1', { skillFlow: FLOW, work: workOf(items), ...patch })
  const { container } = render(createElement(SkillFlowPanel, { session }))
  await flush()
  return container
}

async function confirm(container: HTMLElement, label: string): Promise<void> {
  await click(button(container, label))
  const dialog = container.querySelector('dialog')
  if (!dialog) throw new Error(`No confirm dialog for ${label}`)
  await click(button(dialog, label))
}

describe('a stuck step in the Skill flow panel', () => {
  it('offers Run again, Skip this step and Close the item, each after a confirm', async () => {
    const calls = actions()
    const container = await panel([workItem({ state: 'stuck', nudges: 2 })])
    await confirm(container, t('work.panel.runAgain'))
    expect(calls.runWorkStepAgain).toHaveBeenCalledWith('s1', 'W1', 'gamma')
    await confirm(container, t('work.panel.skipStep'))
    expect(calls.skipWorkStep).toHaveBeenCalledWith('s1', 'W1', 'gamma')
    await confirm(container, t('work.panel.closeItem'))
    expect(calls.closeWorkItem).toHaveBeenCalledWith('s1', 'W1')
  })

  it('offers them under a step no report came for while the session holds its tools', async () => {
    const calls = actions()
    const container = await panel([workItem()], {
      status: 'idle',
      lastActiveAt: '2026-01-01T00:00:00.000Z'
    })
    expect(container.textContent).toContain('no report for')
    await confirm(container, t('work.panel.runAgain'))
    expect(calls.runWorkStepAgain).toHaveBeenCalledWith('s1', 'W1', 'gamma')
  })

  it('greys out Run again with the reason once the session lost its work tools', async () => {
    const calls = actions()
    const container = await panel([workItem()], { skillFlow: undefined })
    expect(button(container, t('work.panel.runAgain')).disabled).toBe(true)
    expect(container.textContent).toContain(t('work.runAgain.toolsOff'))
    await confirm(container, t('work.panel.skipStep'))
    expect(calls.skipWorkStep).toHaveBeenCalledWith('s1', 'W1', 'gamma')
  })

  it('offers Undo from the skipped and closed markers in state', async () => {
    const calls = actions()
    const skipped = doneItem({
      steps: [
        { skill: 'alpha', status: 'passed', findings: 0 },
        { skill: 'beta', status: 'skipped', findings: 0 }
      ]
    })
    const closed = doneItem({ id: 'W2', title: 'Rename sessions', closed: true })
    const container = await panel([skipped, closed])
    await click(button(container, t('work.panel.undoSkip')))
    expect(calls.unskipWorkStep).toHaveBeenCalledWith('s1', 'W1', 'beta')
    const header = [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (element) => element.textContent?.includes('Rename sessions')
    )
    if (!header) throw new Error('No header for Rename sessions')
    await click(header)
    await click(button(container, t('work.panel.reopen')))
    expect(calls.reopenWorkItem).toHaveBeenCalledWith('s1', 'W2')
  })
})
