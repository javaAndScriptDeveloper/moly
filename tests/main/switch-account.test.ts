import { mkdir, mkdtemp, rm, symlink, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequestError } from '@agentclientprotocol/sdk'
import {
  CANCEL_GRACE_MS,
  SessionManager,
  type SessionManagerDeps
} from '../../src/main/agents/session-manager'
import { PromptImageStash } from '../../src/main/agents/prompt-images'
import {
  handoffToAccount,
  transferToVendor,
  transcriptDigest,
  switchTarget,
  switchContinuation,
  stoppedWorkLine
} from '../../src/main/accounts/switch-account'
import { StateStore } from '../../src/main/store'
import { ControlledAgent } from '../fixtures/controlled-agent'
import { sessionOf, taskOf } from '../fixtures/session'
import type {
  BackgroundItem,
  ChatItem,
  MolyEvent,
  TurnEnd,
  SpaceSwitchOffer
} from '../../src/shared/types'
import { t } from '../../src/renderer/src/strings/t'
vi.mock('../../src/main/codex/resume-log', () => ({ logCodexResume: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('../../src/main/agents/acp-session', async () => ({
  AcpSession: (await import('../fixtures/controlled-agent')).ControlledAgent
}))
let root: string
let store: StateStore
let manager: SessionManager
let events: MolyEvent[]
const managers: SessionManager[] = []
function makeManager(patch: Partial<SessionManagerDeps> = {}): SessionManager {
  const result = new SessionManager({
    nodeRunner: process.execPath,
    agentLogs: { target: async () => null, remove: async () => {} },
    images: new PromptImageStash(join(root, 'prompt-images')),
    isOnline: () => true,
    memoryUsedPct: async () => 0,
    store,
    worktreeRoot: root,
    notifier: { notify: () => {} },
    handoffsDir: join(root, 'handoffs'),
    pathValue: async () => '',
    emit: (event) => {
      events.push(event)
    },
    gitEnv: async () => ({}),
    launchDeps: {
      baseEnv: {},
      provision: async () => {},
      hasRemote: async () => true,
      worktreeGitDirs: async () => null,
      repoBaseRef: async () => 'refs/heads/main'
    },
    ...patch
  })
  managers.push(result)
  return result
}
function texts(items: ChatItem[]): string[] {
  return items.flatMap((item) =>
    item.kind === 'user' || item.kind === 'agent'
      ? item.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : item.kind === 'notice'
        ? [item.text]
        : []
  )
}
function ended(id = 's'): Promise<void> {
  return new Promise((resolve) => {
    const off = manager.onTurnEnd((e) => {
      if (e.sessionId === id) {
        off()
        resolve()
      }
    })
  })
}
async function reply(text: string, id = 's'): Promise<void> {
  const done = ended(id)
  await manager.sendPrompt(id, text)
  await done
  await manager.transition(id, async () => {})
}
function pause(): void {
  store.update((d) => {
    d.sessions[0].pausedUntil = '2099-01-01T00:00:00Z'
    d.sessions[0].limitHit = {
      limitId: 'default:claude',
      at: '2030-01-01T00:00:00.000Z',
      window: null,
      resetsAt: '2099-01-01T00:00:00Z',
      estimated: false,
      error: 'limit'
    }
  })
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'switch-account-'))
  vi.stubEnv('MOLY_CLAUDE_BASE', join(root, 'base'))
  vi.stubEnv('MOLY_CODEX_BASE', join(root, 'codex-base'))
  events = []
  ControlledAgent.reset()
  store = new StateStore(join(root, 'state.json'))
  for (const id of ['A', 'B', 'C', 'X', 'Y']) await mkdir(join(root, id))
  store.update((d) => {
    d.projects.push({
      id: 'project',
      spaceId: d.spaces[0].id,
      name: 'Repo',
      slug: 'repo',
      repoPath: root,
      secrets: [],
      overrides: {}
    })
    d.tasks.push(taskOf('task', { title: 'Fix bug', worktreePath: root }))
    d.sessions.push(sessionOf('s', { taskId: 'task', accountId: 'A' }))
    d.spaces[0].identity.claudeAccountIds = ['A', 'B', 'C']
    d.spaces[0].identity.codexAccountIds = ['X', 'Y']
    for (const id of ['A', 'B', 'C', 'X', 'Y'])
      d.aiAccounts.push({
        id,
        label: id,
        vendor: ['X', 'Y'].includes(id) ? 'codex' : 'claude',
        configDir: join(root, id),
        email: null,
        createdAt: ''
      })
  })
  manager = makeManager()
})
afterEach(async () => {
  for (const item of managers.splice(0)) await item.shutdown()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
it('Claude A→B replays the earlier turn once and answers on B, leaving another adapter alone', async () => {
  await reply('earlier')
  const { session: other } = await manager.createSession('task', 'claude')
  const peer = manager.identity(other.id)
  const disposePeer = vi.spyOn(ControlledAgent.instances[1], 'dispose')
  expect(await manager.switchAccount('s', 'B')).toEqual({ mode: 'load', sessionId: 's' })
  await reply('ENV CLAUDE_CONFIG_DIR')
  const chat = texts(await manager.openSession('s'))
  expect(chat.filter((x) => x === 'echo: earlier')).toHaveLength(1)
  expect(chat).toContain(`env:CLAUDE_CONFIG_DIR=${join(root, 'B')}`)
  expect(manager.identity(other.id)).toEqual(peer)
  expect(disposePeer).not.toHaveBeenCalled()
})
it('two switches wait for the turn and run in order before the queued prompt', async () => {
  const ended: TurnEnd[] = []
  manager.onTurnEnd((event) => {
    if (event.sessionId === 's') ended.push(event)
  })
  await manager.sendPrompt('s', 'HOLD')
  const first = manager.switchAccount('s', 'B')
  const second = manager.switchAccount('s', 'C')
  await manager.sendPrompt('s', 'ENV CLAUDE_CONFIG_DIR')
  expect(store.get().sessions[0].accountId).toBe('A')
  ControlledAgent.instances[0].release()
  await Promise.all([first, second])
  expect(ended[0]).toMatchObject({
    origins: expect.arrayContaining(['user']),
    stopReason: 'end_turn'
  })
  await manager.transition('s', async () => {})
  expect(texts(await manager.openSession('s'))).toContain(
    `env:CLAUDE_CONFIG_DIR=${join(root, 'C')}`
  )
})
it('a paused session switches and continues once', async () => {
  await reply('earlier')
  pause()
  await manager.switchAccount('s', 'B')
  await manager.transition('s', async () => {})
  expect(store.get().sessions[0].pausedUntil).toBeNull()
  expect(store.get().sessions[0].limitHit).toBeNull()
  expect(
    texts(await manager.openSession('s')).filter((x) => x === 'echo: Continue where you left off.')
  ).toHaveLength(1)
})
it('unshared history cancels and restores A; a failed waiter does not strand the next', async () => {
  await reply('earlier')
  await symlink(join(root, 'elsewhere'), join(root, 'B', 'projects'))
  await manager.sendPrompt('s', 'HOLD')
  const first = expect(manager.switchAccount('s', 'B')).rejects.toThrow(
    'History of B is not shared'
  )
  const second = manager.switchAccount('s', 'C')
  ControlledAgent.instances[0].release()
  await first
  await second
  expect(store.get().sessions[0].accountId).toBe('C')
  await reply('works')
})
it('switchTarget throws for an account outside the identity or of another vendor', () => {
  const session = store.get().sessions[0]
  expect(switchTarget(store.get(), session, 'B')).toEqual(
    store.get().aiAccounts.find((a) => a.id === 'B')
  )
  expect(() => switchTarget(store.get(), session, 'X')).toThrow(
    'Account X is not assigned to this space'
  )
  store.update((d) => {
    d.spaces[0].identity.claudeAccountIds = ['A']
  })
  expect(() => switchTarget(store.get(), session, 'B')).toThrow(
    'Account B is not assigned to this space'
  )
})
it('Stop ends the turn and still runs the pending switch', async () => {
  await manager.sendPrompt('s', 'HOLD')
  const switching = manager.switchAccount('s', 'B')
  await manager.cancel('s')
  await switching
  expect(store.get().sessions[0].accountId).toBe('B')
})
describe('operator switch of a working session', () => {
  const sentTexts = (): string[] => ControlledAgent.sent.map(({ text }) => text)
  const stops: TurnEnd[] = []
  beforeEach(() => {
    stops.length = 0
    manager.onTurnEnd((event) => {
      if (event.sessionId === 's') stops.push(event)
    })
  })

  it('shows the target at once, stops the turn and continues on the new account', async () => {
    await manager.sendPrompt('s', 'HOLD')
    const switching = manager.switchAccount('s', 'B', { stopWork: true })
    expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBe('B')
    await vi.waitFor(() => expect(store.get().sessions[0].accountId).toBe('B'))
    await switching
    await manager.transition('s', async () => {})
    expect(stops[0]).toMatchObject({ stopReason: 'cancelled' })
    expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBeUndefined()
    await vi.waitFor(() => expect(sentTexts()).toHaveLength(2))
    expect(sentTexts()[1]).toBe(t('prompts.continue'))
    await vi.waitFor(() => expect(stops).toHaveLength(2))
    await reply('ENV CLAUDE_CONFIG_DIR')
    expect(texts(await manager.openSession('s'))).toContain(
      `env:CLAUDE_CONFIG_DIR=${join(root, 'B')}`
    )
  })

  it('stops an agent that ignores the stop request and still switches and continues', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await manager.sendPrompt('s', 'LONGCMD')
    const dispose = vi.spyOn(ControlledAgent.instances[0], 'dispose')
    const switching = manager.switchAccount('s', 'B', { stopWork: true })
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS)
    await switching
    await manager.transition('s', async () => {})
    expect(texts(await manager.openSession('s'))).toContain(t('switching.stoppedAgent'))
    expect(dispose).toHaveBeenCalled()
    expect(store.get().sessions[0].accountId).toBe('B')
    expect(stops[0]).toMatchObject({ stopReason: 'cancelled' })
    await vi.waitFor(() => expect(sentTexts()).toHaveLength(2))
    expect(sentTexts()[1]).toBe(t('prompts.continue'))
  })
  it('names background work when the agent ignores the stop request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await manager.sendPrompt('s', 'LONGCMD')
    spawnShell(ControlledAgent.instances[0])
    const switching = manager.switchAccount('s', 'B', { stopWork: true })
    await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS)
    await switching
    await vi.waitFor(() => expect(sentTexts()).toHaveLength(2))
    expect(sentTexts()[1]).toContain('Monitor — npm run checks')
  })

  it('waits for the turn to end when the stop request fails', async () => {
    await manager.sendPrompt('s', 'HOLD')
    const agent = ControlledAgent.instances[0]
    vi.spyOn(agent, 'cancel').mockRejectedValueOnce(new Error('Stop failed'))
    const switching = manager.switchAccount('s', 'B', { stopWork: true })
    const notice = t('switching.stopFailed', { message: 'Stop failed' })
    await vi.waitFor(async () => expect(texts(await manager.openSession('s'))).toContain(notice))
    expect(store.get().sessions[0].accountId).toBe('A')
    expect(texts(await manager.openSession('s'))).not.toContain(
      t('switching.cancelled', { message: 'Stop failed' })
    )
    agent.release()
    await switching
    expect(store.get().sessions[0].accountId).toBe('B')
  })

  it('withdraws pending permissions immediately when stopping for a switch', async () => {
    await manager.setPolicy('s', 'ask')
    await manager.sendPrompt('s', 'PERMISSION')
    await vi.waitFor(() => expect(manager.getPendingAttention().requests).toHaveLength(1))
    const switching = manager.switchAccount('s', 'B', { stopWork: true })
    expect(manager.getPendingAttention().requests).toEqual([])
    await switching
    expect(store.get().sessions[0].accountId).toBe('B')
  })
})
it('quit after the durable point keeps B and exactly one continuation on relaunch', async () => {
  await reply('earlier')
  pause()
  const gate = ControlledAgent.hold('session/load')
  const switching = manager.switchAccount('s', 'B')
  await gate.reached.promise
  manager.prepareQuit()
  gate.release.resolve()
  await switching
  expect(store.get().sessions[0].accountId).toBe('B')
  manager = makeManager()
  await manager.resumeAfterLaunch()
  await manager.transition('s', async () => {})
  expect(
    texts(await manager.openSession('s')).filter((x) => x === 'echo: Continue where you left off.')
  ).toHaveLength(1)
  await reply('ENV CLAUDE_CONFIG_DIR')
  await manager.openSession('s')
  await vi.waitFor(() =>
    expect(texts(manager.transcriptSnapshot('s'))).toContain(
      `env:CLAUDE_CONFIG_DIR=${join(root, 'B')}`
    )
  )
})
it('Codex handoff creates a session in the same task with the summary', async () => {
  store.update((d) => {
    d.sessions[0].agent = 'codex'
    d.sessions[0].accountId = 'X'
  })
  const session = await handoffToAccount(
    { store, sessions: manager, handoffsDir: join(root, 'handoffs') },
    's',
    { agent: 'codex', accountId: 'Y' },
    { summary: 'Fixed the parser' }
  )
  expect(session.taskId).toBe('task')
  expect(session.accountId).toBe('Y')
  const text = texts(await manager.openSession(session.id)).join('\n')
  expect(text).toContain('Fixed the parser')
  expect(text).toContain('Fix bug')
})
it("moves the task's builder to the session a handover creates", async () => {
  store.update((d) => {
    d.sessions[0].agent = 'codex'
    d.sessions[0].accountId = 'X'
    d.tasks[0].builderSessionId = 's'
  })
  const session = await handoffToAccount(
    { store, sessions: manager, handoffsDir: join(root, 'handoffs') },
    's',
    { agent: 'codex', accountId: 'Y' },
    { summary: 'Fixed the parser' }
  )
  expect(store.get().sessions[0].supersededBy).toBe(session.id)
  expect(store.get().tasks[0].builderSessionId).toBe(session.id)
})
it('transferToVendor(grok) in a space without a Grok account rejects and enqueues no summary turn', async () => {
  const enqueue = vi.spyOn(manager, 'enqueue')
  await expect(
    transferToVendor({ store, sessions: manager, handoffsDir: join(root, 'handoffs') }, 's', 'grok')
  ).rejects.toThrow("Grok can't run in this space. Add a Grok account in Space settings first.")
  expect(enqueue).not.toHaveBeenCalled()
})
it('paused Claude transfers to Codex using a digest and clears its pause', async () => {
  const ended: TurnEnd[] = []
  manager.onTurnEnd((event) => {
    if (event.sessionId === 's') ended.push(event)
  })
  await reply('earlier detail')
  pause()
  const session = await transferToVendor(
    { store, sessions: manager, handoffsDir: join(root, 'handoffs') },
    's',
    'codex'
  )
  expect(ended.some((event) => event.origins.includes('handoff'))).toBe(false)
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'chat',
      sessionId: 's',
      item: expect.objectContaining({ kind: 'notice', text: 'Continued in a new session on X.' })
    })
  )
  expect(session.agent).toBe('codex')
  expect(session.taskId).toBe('task')
  expect(texts(await manager.openSession(session.id)).join('\n')).toContain('earlier detail')
  expect(store.get().sessions[0].pausedUntil).toBeNull()
  expect(store.get().sessions[0].limitHit).toBeNull()
})
it('a foreign history link restores the old pause and leaves A usable', async () => {
  await reply('earlier')
  pause()
  await symlink(join(root, 'elsewhere'), join(root, 'B', 'projects'))
  await expect(manager.switchAccount('s', 'B')).rejects.toThrow('History of B is not shared')
  expect(store.get().sessions[0]).toMatchObject({
    accountId: 'A',
    pausedUntil: '2099-01-01T00:00:00Z'
  })
  expect(store.get().pendingPrompts).toHaveLength(0)
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'chat',
      item: expect.objectContaining({
        kind: 'notice',
        text: 'Switch cancelled: History of B is not shared'
      })
    })
  )
  await reply('ENV CLAUDE_CONFIG_DIR')
  expect(texts(await manager.openSession('s'))).toContain(
    `env:CLAUDE_CONFIG_DIR=${join(root, 'A')}`
  )
})
it('a switch waits for an autonomous root turn', async () => {
  await reply('earlier')
  const agent = ControlledAgent.instances[0]
  const id = store.get().sessions[0].acpSessionId
  agent.emit('update', {
    sessionId: id ?? '',
    update: { sessionUpdate: 'async_task_spawned', asyncTaskId: 'root-work', taskType: 'turn' }
  })
  agent.emit('update', {
    sessionId: id ?? '',
    update: { sessionUpdate: 'async_task_state_update', asyncTaskId: 'root-work', state: 'running' }
  })
  const switching = manager.switchAccount('s', 'B')
  await manager.transition('s', async () => {})
  expect(store.get().sessions[0].accountId).toBe('A')
  agent.emit('update', {
    sessionId: id ?? '',
    update: {
      sessionUpdate: 'async_task_state_update',
      asyncTaskId: 'root-work',
      state: 'completed'
    }
  })
  await switching
})
it('quit rejects a switch still waiting for a turn', async () => {
  await manager.sendPrompt('s', 'HOLD')
  const switching = expect(manager.switchAccount('s', 'B')).rejects.toThrow('quitting')
  await manager.transition('s', async () => {})
  manager.prepareQuit()
  await switching
  expect(store.get().sessions[0].accountId).toBe('A')
})
it('an adapter exit still runs its pending switch', async () => {
  const gate = ControlledAgent.hold('prompt')
  await manager.sendPrompt('s', 'CRASH')
  const continued = new Promise<void>((resolve) => {
    const off = manager.onTurnEnd((event) => {
      if (event.origins.includes('continue')) {
        off()
        resolve()
      }
    })
  })
  const switching = manager.switchAccount('s', 'B')
  await manager.transition('s', async () => {})
  gate.release.resolve()
  await switching
  await continued
  await reply('ENV CLAUDE_CONFIG_DIR')
  await manager.openSession('s')
  await vi.waitFor(() =>
    expect(texts(manager.transcriptSnapshot('s'))).toContain(
      `env:CLAUDE_CONFIG_DIR=${join(root, 'B')}`
    )
  )
})
it('does not switch while a steering claim remains open after the turn ends', async () => {
  await manager.sendPrompt('s', 'HOLD')
  await manager.sendPrompt('s', 'queued')
  const entry = store.get().pendingPrompts.find((p) => p.text === 'queued')
  if (!entry) throw new Error('Missing queued prompt')
  const gate = ControlledAgent.hold('_session/steering')
  const steering = manager.steerPrompt('s', entry.id)
  await gate.reached.promise
  const switching = manager.switchAccount('s', 'B')
  ControlledAgent.instances[0].release()
  await manager.transition('s', async () => {})
  expect(store.get().sessions[0].accountId).toBe('A')
  gate.release.resolve()
  await steering
  await switching
  expect(store.get().sessions[0].accountId).toBe('B')
})
it('quit while preparation waits keeps the durable switch and never spawns afterward', async () => {
  await reply('earlier')
  pause()
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const launch = await import('../../src/main/launch')
  const original = launch.prepareSessionLaunch
  vi.spyOn(launch, 'prepareSessionLaunch').mockImplementation(async (...args) => {
    reached.resolve()
    await release.promise
    return original(...args)
  })
  const switching = manager.switchAccount('s', 'B')
  await reached.promise
  manager.prepareQuit()
  release.resolve()
  await switching
  expect(ControlledAgent.instances).toHaveLength(1)
  expect(store.get().sessions[0].accountId).toBe('B')
  expect(store.get().pendingPrompts.filter((p) => p.origin === 'continue')).toHaveLength(1)
  vi.restoreAllMocks()
  manager = makeManager()
  await manager.resumeAfterLaunch()
  await manager.transition('s', async () => {})
  expect(
    texts(await manager.openSession('s')).filter((x) => x === 'echo: Continue where you left off.')
  ).toHaveLength(1)
  await reply('ENV CLAUDE_CONFIG_DIR')
  await manager.openSession('s')
  await vi.waitFor(() =>
    expect(texts(manager.transcriptSnapshot('s'))).toContain(
      `env:CLAUDE_CONFIG_DIR=${join(root, 'B')}`
    )
  )
})
it('an old reap step queued behind a switch never stops the new adapter', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    store.update((d) => {
      d.settings.idleReaperMinutes = 1
    })
    await reply('earlier')
    const gate = Promise.withResolvers<void>()
    const blocked = manager.transition('s', () => gate.promise)
    const switching = manager.switchAccount('s', 'B')
    vi.advanceTimersByTime(60_000)
    gate.resolve()
    await blocked
    await switching
    await manager.transition('s', async () => {})
    const count = ControlledAgent.instances.length
    await reply('ENV CLAUDE_CONFIG_DIR')
    expect(ControlledAgent.instances).toHaveLength(count)
  } finally {
    vi.useRealTimers()
  }
})
it('a live handoff turn waits behind existing work and uses its final answer', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-14T12:00:00.000Z'))
  await manager.sendPrompt('s', 'HOLD')
  const preview = {
    url: 'https://example.com/settings',
    device: 'phone' as const,
    placement: 'window' as const,
    open: true
  }
  store.update((draft) => {
    draft.sessions[0].preview = preview
  })
  const handing = handoffToAccount(
    { store, sessions: manager, handoffsDir: join(root, 'handoffs') },
    's',
    { agent: 'codex', accountId: 'X' }
  )
  ControlledAgent.instances[0].release()
  const next = await handing
  expect(store.get().sessions.find(({ id }) => id === next.id)?.preview).toEqual(preview)
  expect(store.get().sessions[0]).toMatchObject({
    preview: null,
    supersededBy: next.id,
    deleteAfter: '2026-12-14T12:00:00.000Z'
  })
  expect(texts(await manager.openSession(next.id)).join('\n')).toContain(
    `echo: ${t('prompts.handoff')}`
  )
})
it.each(['account switch', 'vendor transfer'] as const)(
  '%s saves and passes the whole handoff turn before a short status message',
  async (mode) => {
    if (mode === 'account switch') {
      store.update((draft) => {
        draft.sessions[0].agent = 'grok'
        draft.sessions[0].accountId = 'X'
        draft.spaces[0].identity.grokAccountId = 'Y'
        for (const account of draft.aiAccounts)
          if (account.id === 'X' || account.id === 'Y') account.vendor = 'grok'
      })
    }
    await reply('Earlier context')
    const agent = ControlledAgent.instances[0]
    const sessionId = store.get().sessions[0].acpSessionId
    if (!sessionId) throw new Error('Expected an ACP session')
    const summary = 'Preserve the parser decisions and remaining implementation work.'
    const status = 'Status: handoff complete.'
    vi.spyOn(agent, 'prompt').mockImplementationOnce(async () => {
      agent.say(summary)
      agent.emit('update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Prepare the status report' }
        }
      })
      agent.say(status)
      return { stopReason: 'end_turn' }
    })

    const nextId =
      mode === 'account switch'
        ? (await manager.switchAccount('s', 'Y')).sessionId
        : (await manager.transferToVendor('s', 'codex')).id

    expect(await readFile(join(root, 'handoffs', 's-1.md'), 'utf8')).toBe(`${summary}\n\n${status}`)
    expect(texts(await manager.openSession(nextId)).join('\n')).toContain(`${summary}\n\n${status}`)
  }
)
it('quit releases a handoff waiting for its summary turn', async () => {
  await reply('earlier')
  const gate = ControlledAgent.hold('prompt')
  const handing = expect(
    handoffToAccount({ store, sessions: manager, handoffsDir: join(root, 'handoffs') }, 's', {
      agent: 'codex',
      accountId: 'X'
    })
  ).rejects.toThrow('quitting')
  await gate.reached.promise
  manager.prepareQuit()
  await handing
})

it('checks assignment and continuation defaults after the running turn', async () => {
  await manager.sendPrompt('s', 'HOLD')
  const switching = manager.switchAccount('s', 'B')
  const continued = new Promise<void>((resolve) => {
    manager.onTurnEnd((e) => {
      if (e.sessionId === 's' && e.origins.includes('user')) pause()
      if (e.sessionId === 's' && e.origins.includes('continue')) resolve()
    })
  })
  ControlledAgent.instances[0].release()
  await switching
  await manager.transition('s', async () => {})
  expect(texts(await manager.openSession('s'))).toContain('echo: Continue where you left off.')
  await continued
  await manager.transition('s', async () => {})
  await manager.sendPrompt('s', 'HOLD')
  const refused = expect(manager.switchAccount('s', 'C')).rejects.toThrow('not assigned')
  store.update((d) => {
    d.spaces[0].identity.claudeAccountIds = ['A', 'B']
  })
  ControlledAgent.instances.at(-1)?.release()
  await refused
})
it('each handoff saves and uses a fresh digest after more work', async () => {
  const dir = join(root, 'handoffs')
  const deps = { store, sessions: manager, handoffsDir: dir }
  await reply('first work')
  pause()
  const first = await handoffToAccount(deps, 's', { agent: 'codex', accountId: 'X' })
  const firstHistory = texts(await manager.openSession(first.id)).join('\n')
  await manager.sendPrompt(first.id, 'later work')
  await vi.waitFor(() =>
    expect(texts(manager.transcriptSnapshot(first.id))).toContain('echo: later work')
  )
  await vi.waitFor(() => expect(manager.isWorking(first.id)).toBe(false))
  store.update((draft) => {
    const session = draft.sessions.find(({ id }) => id === first.id)
    if (session) session.pausedUntil = '2099-01-01T00:00:00Z'
  })
  const second = await handoffToAccount(deps, first.id, { agent: 'codex', accountId: 'Y' })
  await manager.openSession(second.id)
  await vi.waitFor(() =>
    expect(texts(manager.transcriptSnapshot(second.id)).join('\n')).toContain('later work')
  )
  expect(firstHistory).not.toContain('later work')
  const summaries = await Promise.all(
    (await readdir(dir))
      .filter((file) => file.endsWith('.md'))
      .map((file) => readFile(join(dir, file), 'utf8'))
  )
  expect(summaries).toHaveLength(2)
  expect(summaries.filter((text) => text.includes('later work'))).toHaveLength(1)
})

it.each(['transfer', 'switch'] as const)(
  'rolls back a failed %s handoff and preserves the source limit',
  async (operation) => {
    if (operation === 'switch')
      store.update((d) => {
        d.sessions[0].agent = 'codex'
        d.sessions[0].accountId = 'X'
      })
    await reply('previous work')
    pause()
    await manager.openSession('s')
    const before = structuredClone(store.get().sessions)
    await rm(join(root, operation === 'switch' ? 'Y' : 'X'), { recursive: true })
    await expect(
      operation === 'switch'
        ? manager.switchAccount('s', 'Y')
        : manager.transferToVendor('s', 'codex')
    ).rejects.toThrow()
    expect(store.get().sessions).toEqual(before)
    expect(store.get().pendingPrompts).toEqual([])
    expect(
      events.filter(
        (event) =>
          event.type === 'chat' &&
          event.item.kind === 'notice' &&
          event.item.text.startsWith('Continued in a new session')
      )
    ).toEqual([])
  }
)

it.each(['claude', 'codex'] as const)(
  'refuses switching to the current %s account without changes',
  async (agent) => {
    const accountId = agent === 'claude' ? 'A' : 'X'
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = accountId
    })
    await reply('previous work')
    pause()
    const before = structuredClone(store.get())
    const count = ControlledAgent.instances.length
    const notices = events.length
    await expect(manager.switchAccount('s', accountId)).rejects.toThrow(`Already on ${accountId}.`)
    expect(store.get()).toEqual(before)
    expect(ControlledAgent.instances).toHaveLength(count)
    expect(events).toHaveLength(notices + 1)
  }
)
it('bounds a transcript digest and ignores notices', () => {
  const items: ChatItem[] = [
    { id: '1', turnId: 't', kind: 'user', content: [{ type: 'text', text: 'old' }] },
    { id: '2', turnId: null, kind: 'notice', text: 'notice' },
    { id: '3', turnId: 't', kind: 'agent', content: [{ type: 'text', text: 'answer' }] }
  ]
  expect(transcriptDigest(items, 1)).toBe('agent: answer')
  expect(transcriptDigest(items, 10, 6)).toBe('answer')
  expect(transcriptDigest(items, 0)).toBe('')
  expect(transcriptDigest(items, 10, 0)).toBe('')
})

it('quit during PATH resolution never spawns the replacement adapter', async () => {
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let calls = 0
  manager = makeManager({
    pathValue: async () => {
      if (++calls > 1) {
        reached.resolve()
        await release.promise
      }
      return ''
    }
  })
  await reply('earlier')
  pause()
  const switching = manager.switchAccount('s', 'B')
  await reached.promise
  manager.prepareQuit()
  release.resolve()
  await switching
  expect(ControlledAgent.instances).toHaveLength(1)
  expect(store.get().sessions[0].accountId).toBe('B')
})

it('switchAccount resumes Codex in the same session on the requested account', async () => {
  store.update((d) => {
    d.sessions[0].agent = 'codex'
    d.sessions[0].accountId = 'X'
  })
  await reply('previous work')
  pause()
  const result = await manager.switchAccount('s', 'Y')
  expect(result.mode).toBe('load')
  expect(result.sessionId).toBe('s')
  expect(store.get().sessions.find((s) => s.id === result.sessionId)).toMatchObject({
    taskId: 'task',
    agent: 'codex',
    accountId: 'Y'
  })
  expect(texts(await manager.openSession(result.sessionId)).join('\n')).toContain('previous work')
})

it('a stopped summary turn is not saved and leaves no queued handoff', async () => {
  const gate = ControlledAgent.hold('prompt')
  const handing = expect(
    handoffToAccount({ store, sessions: manager, handoffsDir: join(root, 'handoffs') }, 's', {
      agent: 'codex',
      accountId: 'X'
    })
  ).rejects.toThrow('The handoff summary turn did not finish')
  await gate.reached.promise
  await manager.cancel('s')
  gate.release.resolve()
  await handing
  const files = await readdir(join(root, 'handoffs')).catch(() => [])
  expect(files.filter((file) => file.endsWith('.md'))).toEqual([])
  expect(store.get().pendingPrompts.filter((p) => p.origin === 'handoff')).toEqual([])
})

it.each(['switch', 'transfer'] as const)(
  'a %s worker retains its parent and settings and reports completion',
  async (mode) => {
    const { Messenger } = await import('../../src/main/comms/messenger')
    store.update((d) => {
      d.sessions.push(sessionOf('parent', { taskId: 'task' }))
      Object.assign(d.sessions[0], {
        agent: 'codex',
        accountId: 'X',
        spawnedBySessionId: 'parent',
        options: { model: 'small' },
        policy: 'ask'
      })
    })
    const messenger = new Messenger({
      store,
      sessions: manager,
      limits: { snapshot: () => null, exhaustedUntil: () => null }
    })
    try {
      const switched =
        mode === 'switch'
          ? await manager.switchAccount('s', 'Y')
          : { sessionId: (await manager.transferToVendor('s', 'claude')).id }
      await manager.transition(switched.sessionId, async () => {})
      expect(store.get().sessions.find((s) => s.id === switched.sessionId)).toMatchObject({
        spawnedBySessionId: 'parent',
        policy: 'ask'
      })
      const options = store.get().sessions.find((s) => s.id === switched.sessionId)?.options
      if (mode === 'switch') expect(options).toEqual({ model: 'small' })
      else expect(options).not.toMatchObject({ model: 'small' })
      await reply('worker done', switched.sessionId)
      expect(store.get().pendingPrompts).toContainEqual(
        expect.objectContaining({
          sessionId: 'parent',
          fromSessionId: switched.sessionId,
          text: expect.stringContaining('worker done')
        })
      )
    } finally {
      messenger.dispose()
    }
  }
)

it('a rejected assignment posts exactly one cancellation notice', async () => {
  await expect(manager.switchAccount('s', 'X')).rejects.toThrow('not assigned')
  expect(
    events.filter(
      (e) =>
        e.type === 'chat' && e.item.kind === 'notice' && e.item.text.startsWith('Switch cancelled')
    )
  ).toHaveLength(1)
})

it('does not convert messages outside either digest bound', () => {
  const old: ChatItem = {
    id: 'old',
    turnId: 't',
    kind: 'user',
    get content(): never {
      throw new Error('unneeded conversion')
    }
  }
  const recent: ChatItem = {
    id: 'recent',
    turnId: 't',
    kind: 'agent',
    content: [{ type: 'text', text: 'answer' }]
  }
  expect(transcriptDigest([old, recent], 1)).toBe('agent: answer')
  expect(transcriptDigest([old, recent], 10, 6)).toBe('answer')
})

it('starts timing before launch and keeps that timestamp through dispatch, completion and stop', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-11-14T12:00:00Z')
  const gate = ControlledAgent.hold('initialize')
  const sending = manager.sendPrompt('s', 'HOLD')
  await gate.reached.promise
  const started = manager.getPendingAttention().liveActivities?.s?.turnStartedAt
  expect(Number.isFinite(Date.parse(started ?? ''))).toBe(true)
  expect(started).toBe('2026-11-14T12:00:00.000Z')
  vi.setSystemTime('2026-11-14T12:01:00Z')
  gate.release.resolve()
  await sending
  expect(manager.getPendingAttention().liveActivities?.s?.turnStartedAt).toBe(started)
  expect(store.get().sessions[0]).not.toHaveProperty('turnStartedAt')
  const done = ended()
  ControlledAgent.instances[0].release()
  await done
  await manager.transition('s', async () => {})
  expect(manager.getPendingAttention().liveActivities?.s?.turnStartedAt).toBeUndefined()
  await manager.sendPrompt('s', 'HOLD')
  expect(manager.getPendingAttention().liveActivities?.s?.turnStartedAt).toBeDefined()
  await manager.cancel('s')
  expect(manager.getPendingAttention().liveActivities?.s?.turnStartedAt).toBeUndefined()
})

it.each([false, true])(
  'publishes the target account only during load and clears it on failure=%s',
  async (fail) => {
    await reply('earlier')
    const gate = ControlledAgent.hold('session/load')
    const switching = manager.switchAccount('s', 'B')
    const result = fail ? expect(switching).rejects.toThrow('load failed') : switching
    await gate.reached.promise
    expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBe('B')
    expect(store.get().sessions[0]).not.toHaveProperty('switchingAccount')
    if (fail) gate.release.reject(new Error('load failed'))
    else gate.release.resolve()
    await result
    expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBeUndefined()
  }
)

it('publishes the target throughout a Codex resume and clears it afterwards', async () => {
  store.update((draft) => {
    draft.sessions[0].agent = 'codex'
    draft.sessions[0].accountId = 'X'
  })
  await reply('previous work')
  const gate = ControlledAgent.hold('session/load')
  const switching = manager.switchAccount('s', 'Y')
  await gate.reached.promise
  expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBe('Y')
  gate.release.resolve()
  await expect(switching).resolves.toMatchObject({ mode: 'load' })
  expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBeUndefined()
})

it('preserves the load error when the source disappears before cleanup', async () => {
  await reply('earlier')
  const gate = ControlledAgent.hold('session/load')
  const switching = manager.switchAccount('s', 'B')
  const result = expect(switching).rejects.toThrow('load failed')
  await gate.reached.promise
  store.update((draft) => {
    draft.sessions = []
  })
  gate.release.reject(new Error('load failed'))
  await result
  expect(manager.getPendingAttention().liveActivities?.s?.switchingAccount).toBeUndefined()
})

it('operator switch resets exhaustion and the retry budget', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const prompt = vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
    this: ControlledAgent
  ) {
    this.emit('exit', 3, new Error('Agent process exited'))
    throw new Error('Agent process exited')
  })
  await reply('work')
  for (const delay of [1000, 3000, 9000]) {
    const settled = new Promise<void>((resolve) => {
      const off = manager.onTurnEnd(() => {
        off()
        resolve()
      })
    })
    await vi.advanceTimersByTimeAsync(delay)
    await settled
    await manager.transition('s', async () => {})
  }
  expect(store.get().sessions[0].recoveryExhausted).toBe(true)
  prompt.mockRestore()
  const continued = new Promise<void>((resolve) => {
    const off = manager.onTurnEnd((event) => {
      if (event.origins.includes('continue')) {
        off()
        resolve()
      }
    })
  })
  await manager.switchAccount('s', 'B', { thenContinue: true })
  expect(store.get().sessions[0].recoveryExhausted).toBe(false)
  await continued
  await manager.transition('s', async () => {})
  expect(store.get().sessions[0].recoveryExhausted).toBe(false)
  expect(store.get().pendingPrompts).toEqual([])
  expect(ControlledAgent.sent.at(-1)?.text).toContain('Continue where you left off.')
  const crash = vi
    .spyOn(ControlledAgent.prototype, 'prompt')
    .mockRejectedValue(new Error('Connection reset'))
  const failed = new Promise<void>((resolve) => {
    const off = manager.onTurnEnd(() => {
      off()
      resolve()
    })
  })
  await manager.enqueue('s', { origin: 'message', text: 'helper work', startsTurn: true })
  await failed
  await manager.transition('s', async () => {})
  expect(store.get().sessions[0].recoveryExhausted).toBe(false)
  const retried = new Promise<void>((resolve) => {
    const off = manager.onTurnEnd(() => {
      off()
      resolve()
    })
  })
  await vi.advanceTimersByTimeAsync(1000)
  await retried
  await manager.transition('s', async () => {})
  expect(crash).toHaveBeenCalledTimes(2)
})

async function codexHistory(): Promise<string> {
  store.update((draft) => {
    draft.sessions[0].agent = 'codex'
    draft.sessions[0].accountId = 'X'
  })
  await reply('previous work')
  const id = store.get().sessions[0].acpSessionId
  const file = join(root, 'X', 'sessions', `rollout-${id}.jsonl`)
  await writeFile(
    file,
    [
      { type: 'session_meta', payload: { id } },
      {
        type: 'response_item',
        payload: { type: 'reasoning', encrypted_content: 'private-reasoning' }
      },
      { type: 'response_item', payload: { type: 'message', content: 'previous work' } },
      { type: 'response_item', payload: { type: 'function_call', name: 'tool', arguments: '{}' } }
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')
  )
  return file
}

it.each(['load', 'prompt'] as const)(
  'Codex retries an encrypted reasoning rejection at %s once and keeps the chat and queued prompts',
  async (phase) => {
    const file = await codexHistory()
    const original = await readFile(file, 'utf8')
    const { logCodexResume } = await import('../../src/main/codex/resume-log')
    const id = store.get().sessions[0].acpSessionId
    if (phase === 'load') {
      vi.spyOn(ControlledAgent.prototype, 'loadSession').mockRejectedValueOnce(
        new Error('The encrypted content could not be verified.')
      )
    }
    await manager.switchAccount('s', 'Y')
    if (phase === 'prompt')
      vi.spyOn(ControlledAgent.prototype, 'prompt').mockRejectedValueOnce(
        new Error('invalid_encrypted_content')
      )
    const done = ended()
    await manager.sendPrompt('s', 'ENV CODEX_HOME')
    await done
    await manager.transition('s', async () => {})
    expect(store.get().sessions).toHaveLength(1)
    expect(store.get().sessions[0]).toMatchObject({ accountId: 'Y', acpSessionId: id })
    expect(texts(await manager.openSession('s'))).toContain(`env:CODEX_HOME=${join(root, 'Y')}`)
    expect(store.get().pendingPrompts).toEqual([])
    expect(await readFile(file, 'utf8')).not.toContain('private-reasoning')
    expect(await readFile(file, 'utf8')).toContain('function_call')
    const backups = await readdir(join(root, 'codex-base', '.moly-reasoning-backups'))
    expect(backups).toHaveLength(1)
    expect(
      await readFile(join(root, 'codex-base', '.moly-reasoning-backups', backups[0]), 'utf8')
    ).toBe(original)
    expect(logCodexResume).toHaveBeenCalledWith('continued after dropping reasoning', 'end_turn')
  }
)

it.each([false, true])(
  'Codex falls back after a rejected resume (reasoning rejection=%s), carrying queued prompts',
  async (reasoning) => {
    await codexHistory()
    const { logCodexResume } = await import('../../src/main/codex/resume-log')
    await manager.sendPrompt('s', 'HOLD')
    const load = vi
      .spyOn(ControlledAgent.prototype, 'loadSession')
      .mockRejectedValue(new Error(reasoning ? 'invalid_encrypted_content' : 'Thread unavailable'))
    const switching = manager.switchAccount('s', 'Y')
    await manager.sendPrompt('s', 'queued work')
    ControlledAgent.instances[0].release()
    const result = await switching
    expect(result.mode).toBe('handoff')
    expect(result.sessionId).not.toBe('s')
    expect(load).toHaveBeenCalledTimes(reasoning ? 2 : 1)
    expect(ControlledAgent.sent.map((item) => item.text).join('\n')).not.toMatch(
      /account|limit|switch/i
    )
    await vi.waitFor(() => expect(store.get().pendingPrompts).toEqual([]))
    expect(texts(await manager.openSession(result.sessionId))).toContain('echo: queued work')
    expect(store.get().sessions[0].supersededBy).toBe(result.sessionId)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({
          kind: 'notice',
          text: expect.stringContaining('queued prompts were kept')
        })
      })
    )
    expect(logCodexResume).toHaveBeenCalledWith('fell back to handover', 'resume unavailable')
  }
)

it('records a successful first Codex turn without logging history or credentials', async () => {
  const file = await codexHistory()
  const original = await readFile(file, 'utf8')
  const { logCodexResume } = await import('../../src/main/codex/resume-log')
  await manager.switchAccount('s', 'Y')
  expect(logCodexResume).not.toHaveBeenCalled()
  await reply('next')
  expect(logCodexResume).toHaveBeenCalledExactlyOnceWith('continued', 'end_turn')
  expect(await readFile(file, 'utf8')).toBe(original)
})

it('Codex falls back when the first turn still rejects cleaned history and carries all prompts', async () => {
  await codexHistory()
  store.update((draft) => {
    draft.sessions[0].frontend = true
  })
  ControlledAgent.sent.length = 0
  const { logCodexResume } = await import('../../src/main/codex/resume-log')
  await manager.switchAccount('s', 'Y')
  const prompt = vi
    .spyOn(ControlledAgent.prototype, 'prompt')
    .mockRejectedValueOnce(new Error('invalid_encrypted_content'))
    .mockRejectedValueOnce(new Error('invalid_encrypted_content'))
  await manager.sendPrompt('s', 'retry this work')
  await manager.sendPrompt('s', 'also this')
  await vi.waitFor(() => expect(store.get().sessions[0].supersededBy).not.toBeNull())
  const successor = store.get().sessions[0].supersededBy
  if (!successor) throw new Error('Expected handover')
  await vi.waitFor(() => expect(store.get().pendingPrompts).toEqual([]))
  expect(texts(await manager.openSession(successor))).toEqual(
    expect.arrayContaining(['echo: retry this work', 'echo: also this'])
  )
  expect(ControlledAgent.sent.map(({ text }) => text)).toEqual([
    expect.stringContaining('Handoff summary:'),
    'retry this work',
    'also this'
  ])
  expect(prompt).toHaveBeenCalledTimes(5)
  expect(logCodexResume).toHaveBeenCalledWith('fell back to handover', 'resume unavailable')
})

it('a Codex switch from old state migrates the source history before loading the target', async () => {
  store.update((draft) => {
    Object.assign(draft.sessions[0], {
      agent: 'codex',
      accountId: 'X',
      acpSessionId: 'old-thread',
      hasRunTurn: true
    })
  })
  await mkdir(join(root, 'X', 'sessions'))
  await writeFile(join(root, 'X', 'sessions', 'rollout-old-thread.jsonl'), 'old history')
  await manager.switchAccount('s', 'Y')
  expect(await readFile(join(root, 'Y', 'sessions', 'rollout-old-thread.jsonl'), 'utf8')).toBe(
    'old history'
  )
  expect(store.get().sessions[0].acpSessionId).toBe('old-thread')
})

it('Grok account switches keep the handover path', async () => {
  store.update((draft) => {
    draft.spaces[0].identity.grokAccountId = 'X'
    for (const account of draft.aiAccounts) if (account.vendor === 'codex') account.vendor = 'grok'
    Object.assign(draft.sessions[0], { agent: 'grok', accountId: 'X' })
  })
  await reply('prior work')
  store.update((draft) => {
    draft.spaces[0].identity.grokAccountId = 'Y'
  })
  pause()
  const result = await manager.switchAccount('s', 'Y')
  expect(result.mode).toBe('handoff')
  expect(result.sessionId).not.toBe('s')
  expect(texts(await manager.openSession(result.sessionId)).join('\n')).toContain('prior work')
})

it.each(['truncated', 'missing', 'wrong-thread'])(
  'Codex preserves %s history and queued work when reasoning cannot be removed safely',
  async (condition) => {
    const file = await codexHistory()
    if (condition === 'missing') await rm(file)
    else
      await writeFile(
        file,
        condition === 'truncated'
          ? '{'
          : JSON.stringify({
              type: 'session_meta',
              payload: { id: 'different-thread' }
            })
      )
    const original = condition === 'missing' ? null : await readFile(file, 'utf8')
    const load = vi
      .spyOn(ControlledAgent.prototype, 'loadSession')
      .mockRejectedValueOnce(new Error('invalid_encrypted_content'))
    const result = await manager.switchAccount('s', 'Y')
    expect(result.mode).toBe('handoff')
    expect(load).toHaveBeenCalledTimes(1)
    if (original !== null) expect(await readFile(file, 'utf8')).toBe(original)
  }
)

it.each(['rate limit exceeded', 'Connection reset'])(
  'Codex leaves %s inside the check window to normal turn handling',
  async (message) => {
    const file = await codexHistory()
    const original = await readFile(file, 'utf8')
    await manager.switchAccount('s', 'Y')
    const error =
      message === 'Connection reset'
        ? new Error(message)
        : new RequestError(-32000, message, { codexErrorInfo: 'usageLimitExceeded' })
    const turns: TurnEnd[] = []
    manager.onTurnEnd((event) => {
      turns.push(event)
    })
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockRejectedValueOnce(error)
    await reply('next')
    expect(turns[0]).toMatchObject({
      sessionId: 's',
      error,
      retrying: message === 'Connection reset'
    })
    expect(store.get().sessions).toHaveLength(1)
    expect(store.get().sessions[0].supersededBy).toBeNull()
    expect(await readFile(file, 'utf8')).toBe(original)
    expect(manager['codexChecks'].has('s')).toBe(false)
  }
)

it.each(['cancelled', 'max_tokens', 'refusal'])(
  'Codex closes the check after %s without an error',
  async (stopReason) => {
    await codexHistory()
    await manager.switchAccount('s', 'Y')
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockResolvedValueOnce({ stopReason })
    await reply('next')
    expect(manager['codexChecks'].has('s')).toBe(false)
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockRejectedValueOnce(
      new Error('invalid_encrypted_content')
    )
    await reply('later')
    expect(store.get().sessions).toHaveLength(1)
  }
)

it('Codex falls back when the source shared history cannot be prepared', async () => {
  await codexHistory()
  await rm(join(root, 'X', 'sessions'))
  await mkdir(join(root, 'X', 'sessions'))
  const result = await manager.switchAccount('s', 'Y')
  expect(result.mode).toBe('handoff')
  expect(result.sessionId).not.toBe('s')
})

it('Codex keeps the retry failure cause', async () => {
  const file = await codexHistory()
  await manager.switchAccount('s', 'Y')
  await writeFile(file, '{')
  await expect(
    manager['retryCodexResume']('s', new Error('invalid_encrypted_content'))
  ).rejects.toMatchObject({ cause: { cause: expect.any(SyntaxError) } })
})

it('Codex does not stop an adapter when the retry has no session id', async () => {
  await codexHistory()
  await manager.switchAccount('s', 'Y')
  store.update((draft) => {
    draft.sessions[0].acpSessionId = null
  })
  const stop = vi.spyOn(ControlledAgent.prototype, 'dispose')
  expect(await manager['retryCodexResume']('s', new Error('invalid_encrypted_content'))).toBe(false)
  expect(stop).not.toHaveBeenCalled()
})

it('Codex releases idle waiters and drains even when handover throws', async () => {
  await codexHistory()
  await manager.switchAccount('s', 'Y')
  manager['codexChecks'].set('s', true)
  const failure = new Error('handover failed')
  vi.spyOn(manager, 'duringHandoff').mockRejectedValueOnce(failure)
  const internals = manager as unknown as {
    runIdleWaiters: (id: string) => Promise<void>
    drain: (id: string) => Promise<void>
  }
  const idle = vi.spyOn(internals, 'runIdleWaiters')
  const drain = vi.spyOn(internals, 'drain').mockResolvedValue(undefined)
  await expect(
    manager['finishCodexCheck']('s', undefined, new Error('invalid_encrypted_content'), 'error')
  ).rejects.toBe(failure)
  expect(idle).toHaveBeenCalledWith('s')
  expect(drain).toHaveBeenCalledWith('s')
  expect(manager['runtime']('s').held).toBe(false)
  expect(manager['runtime']('s').ending).toBeNull()
})

it.each(['history.wrongLink', 'history.differentDisks'])(
  'Codex falls back when preparing source history fails with %s',
  async (reason) => {
    await codexHistory()
    const history = await import('../../src/main/accounts/history-share')
    const failure = new Error(reason)
    vi.spyOn(history, 'prepareSharedHistory').mockRejectedValueOnce(failure)
    const result = await manager.switchAccount('s', 'Y')
    expect(result.mode).toBe('handoff')
    const { logCodexResume } = await import('../../src/main/codex/resume-log')
    expect(logCodexResume).toHaveBeenCalledWith('handover required', failure)
  }
)

it('a failed Grok handover leaves the existing hold alone', async () => {
  store.update((draft) => {
    draft.spaces[0].identity.grokAccountId = 'Y'
    for (const account of draft.aiAccounts) if (account.vendor === 'codex') account.vendor = 'grok'
    Object.assign(draft.sessions[0], { agent: 'grok', accountId: 'X' })
  })
  manager['runtime']('s').held = true
  const failure = new Error('handover failed')
  vi.spyOn(manager, 'duringHandoff').mockRejectedValueOnce(failure)
  await expect(manager.switchAccount('s', 'Y')).rejects.toBe(failure)
  expect(manager['runtime']('s').held).toBe(true)
})

it('drains the old session when resume retry and the subsequent handover fail', async () => {
  await codexHistory()
  vi.spyOn(ControlledAgent.prototype, 'loadSession')
    .mockRejectedValueOnce(new Error('invalid_encrypted_content'))
    .mockRejectedValueOnce(new Error('retry failed'))
  const failure = new Error('handover failed')
  const drain = vi
    .spyOn(manager as unknown as { drain: (id: string) => Promise<void> }, 'drain')
    .mockResolvedValue(undefined)
  vi.spyOn(manager, 'duringHandoff').mockImplementationOnce(async () => {
    drain.mockClear()
    throw failure
  })
  await expect(manager.switchAccount('s', 'Y')).rejects.toBe(failure)
  expect(manager['runtime']('s').held).toBe(false)
  expect(drain).toHaveBeenLastCalledWith('s')
  expect(drain).toHaveBeenCalledOnce()
})

describe.each(['claude', 'codex'] as const)('%s operator Stop', (agent) => {
  const from = agent === 'claude' ? 'A' : 'X'
  const to = agent === 'claude' ? 'B' : 'Y'
  const continues = (): boolean =>
    ControlledAgent.sent.some(({ text }) => text === t('prompts.continue'))
  const queuedContinue = (): boolean =>
    store.get().pendingPrompts.some(({ origin }) => origin === 'continue')
  beforeEach(() => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = from
    })
  })

  it('beats an automatic continuation of a paused session', async () => {
    await reply('hello')
    pause()
    await manager.cancel('s')
    await manager.switchAccount('s', to, { thenContinue: true, from })
    await manager.transition('s', async () => {})
    expect(continues()).toBe(false)
    expect(queuedContinue()).toBe(false)
  })

  it('beats a continuation requested while the switch waits for the turn', async () => {
    await manager.sendPrompt('s', 'HOLD')
    pause()
    const switching = manager.switchAccount('s', to, { thenContinue: true, from })
    await manager.cancel('s')
    await switching
    await manager.transition('s', async () => {})
    expect(continues()).toBe(false)
    expect(queuedContinue()).toBe(false)
  })

  it('still lets a new operator prompt run after the switch', async () => {
    await reply('hello')
    pause()
    await manager.cancel('s')
    await manager.switchAccount('s', to, { thenContinue: true, from })
    await reply('next')
    expect(ControlledAgent.sent.map(({ text }) => text)).toContain('next')
  })
})

it.each(['claude', 'codex'] as const)(
  '%s does not continue a turn that ends cleanly while the switch waits',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await manager.sendPrompt('s', 'HOLD')
    const switching = manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    const before = ControlledAgent.sent.length
    ControlledAgent.instances[0].release()
    await switching
    await manager.transition('s', async () => {})
    expect(ControlledAgent.sent).toHaveLength(before)
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({
          kind: 'notice',
          text: `Now on ${agent === 'claude' ? 'B' : 'Y'} · continuing`
        })
      })
    )
  }
)

it.each(['claude', 'codex'] as const)(
  '%s does not resume a turn the operator stopped while the switch waits',
  async (agent) => {
    const target = agent === 'claude' ? 'B' : 'Y'
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await manager.sendPrompt('s', 'HOLD')
    const switching = manager.switchAccount('s', target)
    await manager.cancel('s')
    await switching
    await manager.transition('s', async () => {})
    expect(store.get().sessions[0].accountId).toBe(target)
    expect(store.get().pendingPrompts.filter(({ origin }) => origin === 'continue')).toEqual([])
    expect(ControlledAgent.sent.map(({ text }) => text)).not.toContain(t('prompts.continue'))
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({ kind: 'notice', text: `Now on ${target}.` })
      })
    )
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({ text: `Now on ${target} · continuing` })
      })
    )
  }
)

it.each(['claude', 'codex'] as const)(
  '%s reports stopped background commands and waits for disposal before continuing',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await reply('earlier')
    const old = ControlledAgent.instances[0]
    spawnShell(old)
    const gate = ControlledAgent.hold('dispose')
    const switching = manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    await gate.reached.promise
    expect(ControlledAgent.instances).toHaveLength(1)
    gate.release.resolve()
    await switching
    await manager.transition('s', async () => {})
    const prompt = ControlledAgent.sent.at(-1)?.text ?? ''
    expect(prompt).toContain('Background work stopped:')
    expect(prompt).not.toContain('shell-1')
    expect(prompt).toContain('Monitor — npm run checks')
    expect(prompt).not.toMatch(/account|switch|limit|restarted|the restart/i)
    expect(prompt).toContain('restart them or check their results')
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({ kind: 'user', origin: 'continue', reason: 'switch' })
      })
    )
  }
)

it.each(['claude', 'codex'] as const)(
  '%s switches an idle session without starting work',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await reply('earlier')
    const before = ControlledAgent.sent.length
    await manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    await manager.transition('s', async () => {})
    expect(ControlledAgent.sent).toHaveLength(before)
  }
)

it.each(['claude', 'codex'] as const)(
  '%s carries queued prompts through a switch without an extra continuation',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await reply('earlier')
    pause()
    await manager.sendPrompt('s', 'queued work')
    await manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    await manager.transition('s', async () => {})
    const chat = texts(await manager.openSession('s'))
    expect(chat).toContain('echo: queued work')
    expect(chat).not.toContain('Continue where you left off.')
  }
)

it.each(['claude', 'codex'] as const)(
  '%s does not continue a paused session the operator stopped',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await reply('earlier')
    pause()
    await manager.cancel('s')
    await manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    await manager.transition('s', async () => {})
    expect(texts(await manager.openSession('s'))).not.toContain(
      'echo: Continue where you left off.'
    )
    expect(ControlledAgent.sent).toHaveLength(1)
  }
)

it.each(['claude', 'codex'] as const)(
  '%s continues a turn interrupted while the switch waits',
  async (agent) => {
    store.update((d) => {
      d.sessions[0].agent = agent
      d.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await manager.sendPrompt('s', 'HOLD')
    const switching = manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    await ControlledAgent.instances[0].cancel()
    await switching
    await manager.transition('s', async () => {})
    expect(texts(await manager.openSession('s'))).toContain('echo: Continue where you left off.')
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'chat',
        item: expect.objectContaining({
          kind: 'notice',
          text: `Now on ${agent === 'claude' ? 'B' : 'Y'} · continuing`
        })
      })
    )
  }
)

function spawnShell(agent: ControlledAgent): void {
  const sessionId = store.get().sessions[0].acpSessionId ?? ''
  agent.emit('update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'air-tool',
      title: 'Bash',
      rawInput: { command: 'npm run checks' }
    }
  })
  agent.emit('update', {
    sessionId,
    update: {
      sessionUpdate: 'async_task_spawned',
      asyncTaskId: 'shell-1',
      name: 'Monitor',
      taskType: 'shell',
      toolCallId: 'air-tool',
      canStop: true
    }
  })
}

const idleContinuation = {
  turnRunning: false,
  turnEndedCleanly: false,
  turnStoppedByOperator: false,
  stopped: [],
  queued: false,
  thenContinue: undefined,
  paused: false
}

function stoppedItem(patch: Partial<BackgroundItem> = {}): BackgroundItem {
  return {
    id: 'internal-id',
    kind: 'task',
    name: 'Monitor',
    taskType: 'shell',
    command: 'npm run checks',
    state: 'running',
    canStop: true,
    startedAt: null,
    usage: null,
    context: null,
    ...patch
  }
}

it.each([
  { input: {}, expected: { continuing: false, prompt: null } },
  {
    input: { turnRunning: true },
    expected: { continuing: true, prompt: 'Continue where you left off.' }
  },
  {
    input: { turnRunning: true, turnEndedCleanly: true },
    expected: { continuing: false, prompt: null }
  },
  {
    input: { turnRunning: true, turnEndedCleanly: true, queued: true },
    expected: { continuing: true, prompt: null }
  },
  {
    input: {
      turnRunning: true,
      turnEndedCleanly: true,
      stopped: [stoppedItem()].map(stoppedWorkLine)
    },
    expected: { continuing: true, prompt: expect.stringContaining('Monitor — npm run checks') }
  },
  {
    input: { turnRunning: true, turnStoppedByOperator: true },
    expected: { continuing: false, prompt: null }
  },
  {
    input: { turnRunning: true, turnStoppedByOperator: true, queued: true },
    expected: { continuing: true, prompt: null }
  },
  {
    input: {
      turnRunning: true,
      turnStoppedByOperator: true,
      stopped: [stoppedItem()].map(stoppedWorkLine)
    },
    expected: { continuing: false, prompt: null }
  },
  {
    input: { paused: true, turnStoppedByOperator: true },
    expected: { continuing: false, prompt: null }
  },
  {
    input: { paused: true, turnStoppedByOperator: true, thenContinue: true },
    expected: { continuing: false, prompt: null }
  },
  { input: { paused: true, queued: true }, expected: { continuing: true, prompt: null } },
  { input: { thenContinue: false }, expected: { continuing: false, prompt: null } },
  { input: { paused: true, thenContinue: false }, expected: { continuing: false, prompt: null } }
])('switchContinuation applies the continuation policy for $input', ({ input, expected }) => {
  expect(switchContinuation({ ...idleContinuation, ...input })).toEqual(expected)
})

it('switchContinuation lists stopped work by name and command, including helpers', () => {
  const result = switchContinuation({
    ...idleContinuation,
    queued: true,
    stopped: [
      stoppedItem(),
      stoppedItem({ name: 'same', command: 'same' }),
      stoppedItem({ name: '', command: 'command alone' }),
      stoppedItem({ name: '', command: undefined }),
      stoppedItem({ kind: 'helper', name: 'Research', taskType: null, command: undefined })
    ].map(stoppedWorkLine)
  })
  expect(result).toEqual({
    continuing: true,
    prompt:
      'Background work stopped:\n- Monitor — npm run checks\n- same\n- command alone\n- Research\nYou can restart them or check their results.\nContinue where you left off.'
  })
  expect(result.prompt).not.toMatch(/account|internal-id/i)
})

it('switchContinuation omits an empty stopped-work list when prompts are queued', () => {
  expect(
    switchContinuation({
      ...idleContinuation,
      queued: true,
      stopped: [stoppedItem({ name: '', command: undefined })].map(stoppedWorkLine)
    })
  ).toEqual({ continuing: true, prompt: null })
})

for (const outcome of ['released', 'timeout', 'refused'] as const) {
  it.each(['claude', 'codex'] as const)(
    `%s asks background work to stop before restarting (${outcome})`,
    async (agent) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      store.update((draft) => {
        draft.sessions[0].agent = agent
        draft.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
      })
      await reply('earlier')
      const old = ControlledAgent.instances[0]
      spawnShell(old)
      const stop = vi.spyOn(old, 'ext')
      const gate = ControlledAgent.hold('_session/async_task/stop')
      const switching = manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
      await gate.reached.promise
      expect(ControlledAgent.instances).toHaveLength(1)
      expect(stop).toHaveBeenCalledWith('_session/async_task/stop', {
        sessionId: store.get().sessions[0].acpSessionId,
        asyncTaskId: 'shell-1'
      })
      if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS)
      else if (outcome === 'refused') gate.release.reject(new Error('Cannot stop'))
      else gate.release.resolve()
      await switching
      await manager.transition('s', async () => {})
      expect(ControlledAgent.instances).toHaveLength(2)
      expect(ControlledAgent.sent.at(-1)?.text).toContain('Monitor — npm run checks')
    }
  )
}

it.each(['claude', 'codex'] as const)(
  '%s sends stopped-work continuation ahead of queued work without a pause',
  async (agent) => {
    store.update((draft) => {
      draft.sessions[0].agent = agent
      draft.sessions[0].accountId = agent === 'claude' ? 'A' : 'X'
    })
    await manager.sendPrompt('s', 'HOLD')
    spawnShell(ControlledAgent.instances[0])
    await manager.sendPrompt('s', 'queued work')
    expect(store.get().sessions[0].pausedUntil).toBeNull()
    const queuedDone = new Promise<void>((resolve) => {
      const off = manager.onTurnEnd((event) => {
        if (event.sessionId === 's' && event.finalMessage === 'echo: queued work') {
          off()
          resolve()
        }
      })
    })
    const switching = manager.switchAccount('s', agent === 'claude' ? 'B' : 'Y')
    ControlledAgent.instances[0].release()
    await switching
    await queuedDone
    await manager.transition('s', async () => {})
    const sent = ControlledAgent.sent.map(({ text }) => text)
    expect(sent.slice(1)).toEqual([
      expect.stringContaining('Monitor — npm run checks'),
      'queued work'
    ])
    expect(texts(await manager.openSession('s'))).toContain('echo: queued work')
    expect(store.get().pendingPrompts).toEqual([])
  }
)

function spaceOffer(): SpaceSwitchOffer {
  const event = events.findLast((event) => event.type === 'space-switch-offer' && event.offer)
  if (!event || event.type !== 'space-switch-offer' || !event.offer)
    throw new Error('Missing space switch offer')
  return event.offer
}

it('offers only live peers in the same space on the old account after a manual switch', async () => {
  store.update((d) => {
    d.sessions.push(
      sessionOf('peer', { taskId: 'task', accountId: 'A' }),
      sessionOf('archived', { taskId: 'task', accountId: 'A', archivedAt: 'yesterday' }),
      sessionOf('moved', { taskId: 'task', accountId: 'C' }),
      sessionOf('removed', { taskId: 'task', accountId: 'A', removing: true })
    )
    d.projects.push({ ...d.projects[0], id: 'same-space' })
    d.tasks.push(taskOf('same-space', { projectId: 'same-space', worktreePath: root }))
    d.sessions.push(sessionOf('same-space-peer', { taskId: 'same-space', accountId: 'A' }))
    d.projects.push({
      ...d.projects[0],
      id: 'restricted',
      overrides: { claudeAccountIds: ['A', 'C'] }
    })
    d.tasks.push(taskOf('restricted', { projectId: 'restricted', worktreePath: root }))
    d.sessions.push(sessionOf('restricted-peer', { taskId: 'restricted', accountId: 'A' }))
    d.projects.push({ ...d.projects[0], id: 'elsewhere', spaceId: 'elsewhere' })
    d.tasks.push(taskOf('elsewhere', { projectId: 'elsewhere', worktreePath: root }))
    d.sessions.push(sessionOf('outside', { taskId: 'elsewhere', accountId: 'A' }))
  })
  await manager.switchAccount('s', 'B')
  expect(spaceOffer()).toMatchObject({
    fromAccountId: 'A',
    toAccountId: 'B',
    sessionIds: ['peer', 'same-space-peer']
  })
  expect(store.get().sessions.find((s) => s.id === 'peer')?.accountId).toBe('A')
  expect(store.get().spaces[0].identity.claudeAccountIds).toEqual(['A', 'B', 'C'])
})

it('one decision moves every offered peer, continues paused work and makes new sessions use B', async () => {
  store.update((d) => {
    for (const id of ['peer1', 'peer2'])
      d.sessions.push(sessionOf(id, { taskId: 'task', accountId: 'A', pausedUntil: '2099-01-01' }))
  })
  await manager.switchAccount('s', 'B')
  const offer = spaceOffer()
  await manager.answerSpaceSwitchOffer('s', offer.id, true)
  for (const id of offer.sessionIds) {
    await manager.transition(id, async () => {})
    expect(store.get().sessions.find((s) => s.id === id)?.accountId).toBe('B')
    expect(texts(await manager.openSession(id))).toContain(t('prompts.continue'))
  }
  expect(store.get().spaces[0].identity.claudeAccountIds).toEqual(['B', 'A', 'C'])
  const { session } = await manager.createSession('task', 'claude')
  expect(session.accountId).toBe('B')
})

it.each(['decline', 'message'] as const)(
  '%s expires the choice without moving peers or changing the primary',
  async (action) => {
    store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
    await manager.switchAccount('s', 'B')
    const offer = spaceOffer()
    if (action === 'decline') await manager.answerSpaceSwitchOffer('s', offer.id, false)
    else await reply('next message')
    await manager.answerSpaceSwitchOffer('s', offer.id, true)
    expect(store.get().sessions.find((s) => s.id === 'peer')?.accountId).toBe('A')
    expect(store.get().spaces[0].identity.claudeAccountIds).toEqual(['A', 'B', 'C'])
    expect(events).toContainEqual({ type: 'space-switch-offer', sessionId: 's', offer: null })
  }
)

it('offers the space switch before the agent restart finishes', async () => {
  await reply('earlier')
  store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
  const gate = ControlledAgent.hold('session/load')
  const switching = manager.switchAccount('s', 'B')
  await gate.reached.promise
  expect(spaceOffer()).toMatchObject({ fromAccountId: 'A', toAccountId: 'B', sessionIds: ['peer'] })
  expect(manager.getPendingAttention().spaceSwitchOffers.s).toEqual(spaceOffer())
  gate.release.resolve()
  await switching
  expect(manager.getPendingAttention().spaceSwitchOffers.s).toEqual(spaceOffer())
})

it('accepting while the first session still switches moves the peers in parallel', async () => {
  await reply('earlier')
  store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
  const gate = ControlledAgent.hold('session/load')
  const switching = manager.switchAccount('s', 'B')
  await gate.reached.promise
  await manager.answerSpaceSwitchOffer('s', spaceOffer().id, true)
  expect(store.get().sessions.find((s) => s.id === 'peer')?.accountId).toBe('B')
  gate.release.resolve()
  await switching
})

it('withdraws the space switch offer when the switch fails and the old account returns', async () => {
  await reply('earlier')
  store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
  await symlink(join(root, 'elsewhere'), join(root, 'B', 'projects'))
  await expect(manager.switchAccount('s', 'B')).rejects.toThrow('History of B is not shared')
  expect(store.get().sessions[0].accountId).toBe('A')
  expect(events.findLast((e) => e.type === 'space-switch-offer')).toEqual({
    type: 'space-switch-offer',
    sessionId: 's',
    offer: null
  })
  expect(events.some((e) => e.type === 'space-switch-offer' && e.offer)).toBe(true)
  expect(manager.getPendingAttention().spaceSwitchOffers.s).toBeUndefined()
})

it('a Codex switch that falls back to handover leaves one offer, on the new session', async () => {
  await codexHistory()
  store.update((d) =>
    d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'X', agent: 'codex' }))
  )
  const history = await import('../../src/main/accounts/history-share')
  vi.spyOn(history, 'prepareSharedHistory').mockRejectedValueOnce(new Error('history.wrongLink'))
  const result = await manager.switchAccount('s', 'Y')
  expect(result.mode).toBe('handoff')
  const offers = events.filter((e) => e.type === 'space-switch-offer')
  expect(offers.map((e) => [e.sessionId, Boolean(e.offer)])).toEqual([
    ['s', true],
    ['s', false],
    [result.sessionId, true]
  ])
  expect(Object.keys(manager.getPendingAttention().spaceSwitchOffers)).toEqual([result.sessionId])
})

it('does not offer a space switch without peers', async () => {
  await manager.switchAccount('s', 'B')
  expect(events.some((e) => e.type === 'space-switch-offer' && e.offer)).toBe(false)
})

it('rechecks peers that moved or were archived before the decision', async () => {
  store.update((d) => {
    d.sessions.push(
      sessionOf('moved', { taskId: 'task', accountId: 'A' }),
      sessionOf('archived', { taskId: 'task', accountId: 'A' })
    )
  })
  await manager.switchAccount('s', 'B')
  const offer = spaceOffer()
  store.update((d) => {
    d.sessions[1].accountId = 'C'
    d.sessions[2].archivedAt = 'yesterday'
  })
  await manager.answerSpaceSwitchOffer('s', offer.id, true)
  expect(store.get().sessions.map((s) => s.accountId)).toEqual(['B', 'C', 'A'])
})

it('attempts every peer and reports failures while the primary still changes', async () => {
  store.update((d) => {
    d.sessions.push(
      sessionOf('fails', { taskId: 'task', accountId: 'A' }),
      sessionOf('works', { taskId: 'task', accountId: 'A' })
    )
  })
  await manager.switchAccount('s', 'B')
  const offer = spaceOffer()
  const switchAccount = manager.switchAccount.bind(manager)
  vi.spyOn(manager, 'switchAccount').mockImplementation((id, target, options) =>
    id === 'fails' ? Promise.reject(new Error('Resume failed')) : switchAccount(id, target, options)
  )
  await expect(manager.answerSpaceSwitchOffer('s', offer.id, true)).rejects.toThrow(
    'Could not switch all sessions: Resume failed'
  )
  expect(store.get().sessions.map((s) => s.accountId)).toEqual(['B', 'A', 'B'])
  expect(store.get().spaces[0].identity.claudeAccountIds).toEqual(['B', 'A', 'C'])
})

it('keeps unanswered choices through continuation until the next operator message', async () => {
  pause()
  store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
  const done = ended()
  await manager.switchAccount('s', 'B')
  const offer = spaceOffer()
  await done
  await manager.transition('s', async () => {})
  expect(manager.getPendingAttention().spaceSwitchOffers.s).toEqual(offer)
  await reply('next message')
  expect(manager.getPendingAttention().spaceSwitchOffers.s).toBeUndefined()
})

it('rechecks a busy peer after waiting for its turn to end', async () => {
  store.update((d) => d.sessions.push(sessionOf('peer', { taskId: 'task', accountId: 'A' })))
  await manager.sendPrompt('peer', 'HOLD')
  const peerAgent = ControlledAgent.instances[0]
  await manager.switchAccount('s', 'B')
  const switching = manager.answerSpaceSwitchOffer('s', spaceOffer().id, true)
  store.update((d) => {
    d.sessions[1].archivedAt = 'yesterday'
  })
  peerAgent.release()
  await switching
  expect(store.get().sessions[1].accountId).toBe('A')
})

it('transfers to the first free account of the target vendor', async () => {
  store.update((draft) => {
    for (const account of draft.aiAccounts)
      if (account.id === 'X') account.freeze = { spaceId: draft.spaces[0].id, until: null }
  })
  const session = await manager.transferToVendor('s', 'codex')
  expect(session.accountId).toBe('Y')
})

it('keeps freeze Move continuation free of account details', async () => {
  await manager.sendPrompt('s', 'HOLD')
  store.update((draft) => {
    draft.aiAccounts[0].freeze = { spaceId: draft.spaces[0].id, until: null }
  })
  await manager.switchAccount('s', 'B', { stopWork: true })
  await manager.transition('s', async () => {})
  await vi.waitFor(() => expect(ControlledAgent.sent).toHaveLength(2))
  const continuation = ControlledAgent.sent[1].text
  expect(continuation).toBe(t('prompts.continue'))
  expect(continuation).not.toMatch(/freez|account/i)
})

it.each(['manual switch', 'automatic switch', 'freeze Move', 'operator stop'] as const)(
  '%s attributes stopped background tasks only in the operator transcript',
  async (cause) => {
    await reply('earlier')
    const agent = ControlledAgent.instances[0]
    spawnShell(agent)
    const stop = vi.spyOn(agent, 'ext').mockImplementation(async () => {
      agent.emit('update', {
        sessionId: store.get().sessions[0].acpSessionId ?? '',
        update: {
          sessionUpdate: 'notice',
          severity: 'info',
          title: 'Task stopped by user',
          description: 'Monitor.'
        }
      })
      return { stopped: true }
    })
    if (cause === 'operator stop') await manager.stopTask('s', 'shell-1')
    else {
      if (cause === 'freeze Move') {
        await manager.sendPrompt('s', 'HOLD')
        store.update((draft) => {
          draft.aiAccounts[0].freeze = { spaceId: draft.spaces[0].id, until: null }
        })
      }
      await manager.switchAccount(
        's',
        'B',
        cause === 'automatic switch'
          ? { from: 'A', thenContinue: true }
          : { stopWork: cause === 'freeze Move' }
      )
      await manager.transition('s', async () => {})
    }
    expect(stop).toHaveBeenCalledWith('_session/async_task/stop', {
      sessionId: expect.any(String),
      asyncTaskId: 'shell-1'
    })
    const items = await manager.openSession('s')
    expect(items.filter((item) => item.kind === 'notice' && item.tasks)).toMatchObject([
      {
        text:
          cause === 'operator stop'
            ? 'You stopped 1 background task'
            : 'Moly stopped 1 background task to switch accounts',
        tasks: ['Monitor']
      }
    ])
    expect(ControlledAgent.sent.map(({ text }) => text).join('\n')).not.toMatch(/account/i)
    expect(transcriptDigest(items)).not.toMatch(/account/i)
  }
)
