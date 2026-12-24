import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Transcript } from '../../src/main/agents/transcript'
import { CONTINUE_PROMPT, SessionManager } from '../../src/main/agents/session-manager'
import { PromptImageStash } from '../../src/main/agents/prompt-images'
import { LimitPause } from '../../src/main/limits/limit-pause'
import { LimitService } from '../../src/main/limits/limit-service'
import { Notifier } from '../../src/main/notifier'
import { StateStore } from '../../src/main/store'
import { t } from '../../src/renderer/src/strings/t'
import { sessionOf } from '../fixtures/session'
import type { MolyEvent } from '../../src/shared/types'
import { fakeAgentCommand } from '../fixtures/fake-agent-command'

vi.mock(import('../../src/main/agents/shell-path'), async (original) => ({
  ...(await original()),
  resolveShellEnv: async () => ({ ...process.env })
}))

let root: string
let store: StateStore
let manager: SessionManager
let notifier: Notifier
let focused: boolean
const show = vi.fn()
const setBadge = vi.fn()
let onEvent: ((event: MolyEvent) => void) | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'moly-notifier-'))
  store = new StateStore(join(root, 'state.json'))
  store.update((state) => {
    state.spaces[0].permissionPolicy = 'ask'
    state.projects.push({
      id: 'project',
      spaceId: state.spaces[0].id,
      name: 'Repo',
      slug: 'repo',
      repoPath: root,
      secrets: [],
      overrides: {}
    })
    state.tasks.push({
      adopted: false,
      ticket: null,
      id: 'task',
      projectId: 'project',
      title: 'Add notes',
      branch: 'moly/notes',
      worktreePath: root,
      baseRef: 'main',
      baseCommit: null,
      createdAt: new Date().toISOString()
    })
  })
  focused = false
  onEvent = undefined
  show.mockClear()
  setBadge.mockClear()
  notifier = new Notifier({ store, show, setBadge, isFocused: () => focused })
  vi.stubEnv('MOLY_AGENT_COMMAND', fakeAgentCommand())
  manager = new SessionManager({
    nodeRunner: process.execPath,
    agentLogs: { target: async () => null, remove: async () => {} },
    images: new PromptImageStash(join(root, 'prompt-images')),
    isOnline: () => true,
    memoryUsedPct: async () => 0,
    store,
    worktreeRoot: root,
    notifier,
    handoffsDir: join(root, 'handoffs'),
    pathValue: async () => process.env['PATH'] ?? '',
    gitEnv: async () => ({ ...process.env }),
    launchDeps: {
      readAccountConfig: async () => ({ file: join(root, '.claude.json'), names: [] }),
      hasRemote: async () => true,
      worktreeGitDirs: async () => null,
      repoBaseRef: async () => 'refs/heads/main'
    },
    emit: (event) => {
      notifier.observe(event)
      onEvent?.(event)
    }
  })
  manager.onTurnEnd((event) => notifier.onTurnEnd(event))
})

afterEach(async () => {
  await manager.shutdown()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function nextEvent<T extends MolyEvent['type']>(type: T): Promise<Extract<MolyEvent, { type: T }>> {
  return new Promise((resolve) => {
    onEvent = (event) => {
      if (event.type !== type) return
      onEvent = undefined
      resolve(event as Extract<MolyEvent, { type: T }>)
    }
  })
}

it('a permission request notifies once, counts until answered, and the turn finishes once', async () => {
  const { session } = await manager.createSession('task', 'claude')
  const request = nextEvent('permission-request')
  await manager.sendPrompt(session.id, 'PERMISSION')
  const asked = await request
  notifier.observe(asked)
  expect(show).toHaveBeenCalledExactlyOnceWith({
    type: 'waiting',
    sessionId: session.id,
    title: `${store.get().sessions[0].name} is waiting for you`,
    body: 'Add notes · Run a command'
  })
  expect(setBadge).toHaveBeenLastCalledWith(1)
  const idle = nextEvent('session-status')
  manager.respondPermission(asked.requestId, 'allow')
  expect(setBadge).toHaveBeenLastCalledWith(0)
  expect(await idle).toMatchObject({ status: 'idle' })
  expect(show).toHaveBeenLastCalledWith({
    type: 'finished',
    sessionId: session.id,
    title: `${store.get().sessions[0].name} finished`,
    body: 'allow'
  })
  notifier.observe({ type: 'session-status', sessionId: session.id, status: 'idle' })
  expect(show).toHaveBeenCalledTimes(2)
})

it.each(['disabled', 'focused'] as const)(
  '%s suppresses native notifications but counts requests',
  async (mode) => {
    focused = mode === 'focused'
    if (mode === 'disabled')
      store.update((state) => {
        state.settings.notifications.waiting = false
        state.settings.notifications.finished = false
      })
    const { session } = await manager.createSession('task', 'claude')
    const request = nextEvent('permission-request')
    await manager.sendPrompt(session.id, 'PERMISSION')
    const asked = await request
    expect(setBadge).toHaveBeenLastCalledWith(1)
    expect(show).not.toHaveBeenCalled()
    const idle = nextEvent('session-status')
    manager.respondPermission(asked.requestId, null)
    await idle
    expect(setBadge).toHaveBeenLastCalledWith(0)
    expect(show).not.toHaveBeenCalled()
  }
)

it('an adapter crash waits for recovery before notifying completion', async () => {
  const { session } = await manager.createSession('task', 'codex')
  await manager.sendPrompt(session.id, 'CRASH')
  const stopped = await nextEvent('session-status')
  expect(stopped.status).toBe('queued')
  expect(show).not.toHaveBeenCalled()
  await nextEvent('sessions-continued')
  const completed = await nextEvent('session-status')
  expect(completed.status).toBe('idle')
  expect(show).toHaveBeenCalledExactlyOnceWith({
    type: 'finished',
    sessionId: session.id,
    title: `${store.get().sessions[0].name} finished`,
    body: `echo: ${CONTINUE_PROMPT}`
  })
  notifier.observe(completed)
  expect(show).toHaveBeenCalledOnce()
})

it('counts distinct requests independently and shows explicit notifications', () => {
  const notify = { type: 'limits' as const, sessionId: null, title: 'Limit', body: 'Reached' }
  notifier.notify(notify)
  expect(show).toHaveBeenCalledExactlyOnceWith(notify)
  for (const requestId of ['one', 'two'])
    notifier.observe({
      type: 'permission-request',
      askedAt: '2026-01-01T00:00:00.000Z',
      toolKind: null,
      acpSessionId: 'acp-session',
      requestId,
      sessionId: 'missing',
      title: 'Run',
      options: []
    })
  expect(setBadge).toHaveBeenLastCalledWith(2)
  notifier.observe({ type: 'permission-resolved', requestId: 'one', sessionId: 'missing' })
  notifier.observe({ type: 'permission-resolved', requestId: 'one', sessionId: 'missing' })
  expect(setBadge).toHaveBeenLastCalledWith(1)
})

it('falls back to the task title when a permission request has no title', async () => {
  const { session } = await manager.createSession('task', 'claude')
  notifier.observe({
    type: 'permission-request',
    askedAt: '2026-01-01T00:00:00.000Z',
    toolKind: null,
    acpSessionId: 'acp-session',
    requestId: 'untitled',
    sessionId: session.id,
    title: '',
    options: []
  })
  expect(show).toHaveBeenCalledExactlyOnceWith({
    type: 'waiting',
    sessionId: session.id,
    title: `${store.get().sessions[0].name} is waiting for you`,
    body: 'Add notes'
  })
})

it('the stdio fake limit produces a pause and a limits notification without finished', async () => {
  const limits = new LimitService({
    store,
    emit: () => {},
    readClaude: async () => ({ ok: true, fiveHour: null, weekly: null }),
    readCodex: async () => ({ ok: true, fiveHour: null, weekly: null })
  })
  const pause = new LimitPause({ store, sessions: manager, limits, notifier })
  try {
    manager.onTurnEnd((e) => pause.onTurnEnd(e))
    vi.stubEnv('MOLY_CLAUDE_BASE', join(root, 'base'))
    store.update((draft) => {
      draft.aiAccounts.push({
        id: 'A',
        label: 'A',
        vendor: 'claude',
        configDir: root,
        email: null,
        createdAt: ''
      })
      draft.spaces[0].identity.claudeAccountIds = ['A']
    })
    const reset = Math.floor(Date.now() / 1000) + 3600
    writeFileSync(join(root, 'fake-limit'), String(reset))
    const { session } = await manager.createSession('task', 'claude')
    const done = new Promise<void>((resolve) => manager.onTurnEnd(() => resolve()))
    await manager.sendPrompt(session.id, 'hit the limit')
    await done
    await manager.transition(session.id, async () => {})
    expect(store.get().sessions[0].limitHit).toMatchObject({
      kind: 'exhausted',
      error: t('limitPause.exhausted')
    })
    expect(show.mock.calls.map(([n]) => n.type)).toEqual(['limits'])
  } finally {
    limits.stop()
    await manager.shutdown()
  }
})

function finish(sessionId: string, finalMessage: string): void {
  notifier.observe({ type: 'session-status', sessionId, status: 'running' })
  notifier.onTurnEnd({
    sessionId,
    started: true,
    origins: ['user'],
    stopReason: 'end_turn',
    error: null,
    finalMessage
  })
  notifier.observe({ type: 'session-status', sessionId, status: 'idle' })
}

it('names separate sessions of one task in finished, waiting and error titles', () => {
  store.update((state) => {
    state.sessions.push(
      sessionOf('one', { taskId: 'task', name: 'Fix notes' }),
      sessionOf('two', { taskId: 'task', name: 'Review notes' })
    )
  })
  finish('one', 'Done.')
  notifier.observe({
    type: 'permission-request',
    askedAt: '2026-01-01T00:00:00.000Z',
    sessionId: 'two',
    requestId: 'r',
    acpSessionId: 'a',
    toolKind: null,
    title: 'May I edit the notes?',
    options: []
  })
  notifier.observe({ type: 'session-status', sessionId: 'two', status: 'running' })
  notifier.observe({
    type: 'session-status',
    sessionId: 'two',
    status: 'error',
    error: 'Connection lost'
  })
  expect(show.mock.calls.map(([n]) => [n.title, n.body])).toEqual([
    ['Fix notes finished', 'Done.'],
    ['Review notes is waiting for you', 'Add notes · May I edit the notes?'],
    ['Review notes stopped with an error', 'Add notes · Connection lost']
  ])
})

it('uses the latest reply sentence and falls back for an empty next turn', () => {
  store.update((state) => {
    state.sessions.push(sessionOf('one', { taskId: 'task' }))
  })
  finish('one', 'I updated the form. Notes now persist after a restart.')
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: 'Notes now persist after a restart.' })
  )
  finish('one', '✅ **Fixed the form.**\n\n```ts\nsave()\n```\n- Want me to push?')
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: '✅ Fixed the form.' }))
  finish('one', '  ')
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Add notes' }))
})

it('shortens native banners at word boundaries', () => {
  notifier.notify({
    type: 'finished',
    sessionId: 'one',
    title: 'Session '.repeat(20),
    body: 'Updated\n  notes '.repeat(30)
  })
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: Array(10).fill('Session').join(' ') + '…',
      body: Array(11).fill('Updated notes').join(' ') + '…'
    })
  )
})

it('summarizes the agent reply rather than later thoughts or technical steps', () => {
  store.update((state) => {
    state.sessions.push(sessionOf('one', { taskId: 'task' }))
  })
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Fix notes' }])
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'I fixed saving. Notes now persist.' }
  })
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Run tests',
    status: 'completed',
    rawOutput: 'Tests passed'
  })
  transcript.apply({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Internal thought.' }
  })
  finish('one', transcript.finalMessage())
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Notes now persist.' }))
})

it('bounds a single overlong word without retaining a previous turn reply', () => {
  store.update((state) => {
    state.sessions.push(sessionOf('one', { taskId: 'task' }))
  })
  finish('one', 'x'.repeat(200))
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'x'.repeat(159) + '…' }))
  notifier.observe({ type: 'session-status', sessionId: 'one', status: 'running' })
  notifier.observe({ type: 'session-status', sessionId: 'one', status: 'idle' })
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Add notes' }))
})

it.each([
  ['Updated `session_manager.ts`.', 'Updated session_manager.ts.'],
  [
    'Updated session_manager.ts and __private_field__.',
    'Updated session_manager.ts and __private_field__.'
  ],
  ['*One* **two** _three_ __four__.', 'One two _three_ __four__.'],
  ['Updated __init__.', 'Updated __init__.'],
  ['_Two words_ and __more words__.', 'Two words and more words.'],
  ['Keep a_b_c, x*y and unmatched_ intact.', 'Keep a_b_c, x*y and unmatched_ intact.']
])('preserves identifiers while stripping emphasis in %s', (reply, body) => {
  store.update((state) => {
    state.sessions.push(sessionOf('one', { taskId: 'task' }))
  })
  finish('one', reply)
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ body }))
})

it('ignores retrying turn ends when collecting completion replies', () => {
  store.update((state) => state.sessions.push(sessionOf('child', { taskId: 'task' })))
  notifier.observe({ type: 'session-status', sessionId: 'child', status: 'running' })
  notifier.onTurnEnd({
    sessionId: 'child',
    started: true,
    retrying: true,
    origins: ['continue'],
    stopReason: 'error',
    error: new Error('Connection reset'),
    finalMessage: 'Partial reply'
  })
  notifier.observe({ type: 'session-status', sessionId: 'child', status: 'idle' })
  expect(show.mock.calls[0][0].body).toBe('Add notes')
})

it('does not call a session finished while its question still waits for an answer', () => {
  store.update((state) => {
    state.sessions.push(
      sessionOf('task', {
        id: 'asking',
        pendingQuestion: {
          restored: true,
          kind: 'native',
          multiple: false,
          secret: false,
          id: 'q',
          question: 'File it?',
          loading: false,
          replies: []
        }
      })
    )
  })
  notifier.observe({ type: 'session-status', sessionId: 'asking', status: 'running' })
  notifier.observe({ type: 'session-status', sessionId: 'asking', status: 'idle' })
  expect(show).not.toHaveBeenCalled()
})
