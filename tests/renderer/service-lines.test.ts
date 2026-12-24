// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState } from '../../src/main/store'
import type { ChatItem } from '../../src/shared/types'
import { ChatView } from '../../src/renderer/src/components/ChatView'
import { useMoly } from '../../src/renderer/src/store'
import { plural, t } from '../../src/renderer/src/strings/t'
import { button, click, mockMoly, render, stubResizeObserver } from '../fixtures/dom'
import { sessionOf, taskOf } from '../fixtures/session'

const text = (text: string): { type: 'text'; text: string } => ({ type: 'text', text })

beforeEach(() => {
  useMoly.setState(useMoly.getInitialState())
  stubResizeObserver()
  mockMoly({
    readHandover: vi.fn().mockResolvedValue('Saved handover'),
    getOptions: vi.fn().mockResolvedValue([]),
    getSessionIdentity: vi.fn().mockResolvedValue(null)
  })
})
afterEach(() => vi.unstubAllGlobals())

function setup(items: ChatItem[], handoverFile: string | null = null): ReturnType<typeof render> {
  const state = defaultState()
  state.tasks = [taskOf('task')]
  state.sessions = [sessionOf('s', { taskId: 'task', status: 'running', handoverFile })]
  useMoly.setState({ chats: { s: items } })
  return render(createElement(ChatView, { state, sessionId: 's' }))
}

it('folds the restart continue prompt into one line that opens on click', async () => {
  const prompt = `${t('prompts.restartNotice')}\n${t('prompts.restartStoppedWork', { tasks: '- dev — npm run dev' })}\n${t('prompts.continue')}`
  const view = setup(
    [{ kind: 'user', id: 'u', turnId: 'turn', origin: 'continue', content: [text(prompt)] }],
    '/handover.md'
  )
  expect(view.container.textContent).not.toContain(t('chat.viewHandover'))
  expect(view.container.textContent).toContain(t('chat.restartedLine'))
  expect(view.container.textContent).not.toContain('npm run dev')
  await click(button(view.container, t('chat.restartedLine')))
  expect(view.container.textContent).toContain('npm run dev')
})

it.each([
  { reason: 'switch', line: 'chat.switchedLine' },
  { reason: 'limit', line: 'chat.limitResetLine' },
  { reason: 'wait', line: 'chat.waitMovedOnLine' },
  { reason: 'update', line: 'chat.updatedLine' }
] as const)(
  'folds the $reason continue prompt into a line that names why',
  async ({ reason, line }) => {
    const prompt = `${t('prompts.stoppedWork', { tasks: '- dev — npm run dev' })}\n${t('prompts.continue')}`
    const view = setup([
      { kind: 'user', id: 'u', turnId: 'turn', origin: 'continue', reason, content: [text(prompt)] }
    ])
    expect(view.container.textContent).toContain(t(line))
    expect(view.container.textContent).not.toContain('npm run dev')
    await click(button(view.container, t(line)))
    expect(view.container.textContent).toContain('npm run dev')
  }
)

it('folds a continue prompt without a stored reason', async () => {
  const view = setup([
    {
      kind: 'user',
      id: 'u',
      turnId: 'turn',
      origin: 'continue',
      content: [text(t('prompts.continue'))]
    }
  ])
  expect(view.container.textContent).not.toContain(t('prompts.continue'))
  await click(button(view.container, t('chat.askedToContinueLine')))
  expect(view.container.textContent).toContain(t('prompts.continue'))
})

it('shows the handover request as a folded Moly message, not as the user', async () => {
  const request = t('prompts.handoff')
  const view = setup(
    [{ kind: 'user', id: 'u', turnId: 'turn', origin: 'handoff', content: [text(request)] }],
    '/handoffs/s.md'
  )
  expect(view.container.textContent).toContain(t('chat.handoffRequestedLine'))
  expect(view.container.textContent).not.toContain(request)
  expect(view.container.textContent).not.toContain(t('chat.viewHandover'))
  await click(button(view.container, t('chat.handoffRequestedLine')))
  expect(view.container.textContent).toContain(request)
  expect(view.container.querySelector('.who')?.textContent).toBe(
    `${t('app.name')}${t('chat.handoffAppPrompt')}`
  )
})

it('shows the transfer prompt as a folded Moly message, not as the user', async () => {
  const prompt = t('prompts.transfer', {
    taskTitle: 'Parser',
    branch: 'b',
    baseRef: 'main',
    summary: 'Moved the parser'
  })
  const view = setup([
    { kind: 'user', id: 'u', turnId: 'turn', origin: 'transfer', content: [text(prompt)] }
  ])
  expect(view.container.textContent).toContain(t('chat.transferRequestedLine'))
  expect(view.container.textContent).not.toContain('Moved the parser')
  await click(button(view.container, t('chat.transferRequestedLine')))
  expect(view.container.textContent).toContain('Moved the parser')
  expect(view.container.querySelector('.who')?.textContent).toBe(
    `${t('app.name')}${t('chat.transferAppPrompt')}`
  )
})

it('shows stopped tasks as one line that lists one truncated line per task', async () => {
  const long = `npm run dev -- ${'--flag '.repeat(40)}`
  const view = setup([
    {
      kind: 'notice',
      id: 'n',
      turnId: null,
      text: plural('chat.tasksStopped', 2),
      tasks: ['npm run dev', long]
    }
  ])
  expect(view.container.textContent).not.toContain('npm run dev')
  await click(button(view.container, plural('chat.tasksStopped', 2)))
  const rows = [...view.container.querySelectorAll('li')]
  expect(rows.map((row) => row.getAttribute('title'))).toEqual(['npm run dev', long])
  expect(rows.every((row) => row.classList.contains('truncate'))).toBe(true)
})
