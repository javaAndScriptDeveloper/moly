import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionManager } from '../../../src/main/agents/session-manager'
import { PromptImageStash } from '../../../src/main/agents/prompt-images'
import { StateStore } from '../../../src/main/store'
import { t } from '../../../src/renderer/src/strings/t'
import { ControlledAgent } from '../../fixtures/controlled-agent'
import { fixtureGitEnv, runGit } from '../../fixtures/git'
import { sessionOf, taskOf } from '../../fixtures/session'

vi.mock('../../../src/main/agents/acp-session', async (original) => ({
  ...(await original<typeof import('../../../src/main/agents/acp-session')>()),
  AcpSession: (await import('../../fixtures/controlled-agent')).ControlledAgent
}))

const FLOW = { id: 'flow', name: 'Build flow', skills: ['review', 'audit'], kind: 'code' as const }
const OWN = { id: 'own', name: 'Own', skills: ['lint'], kind: 'code' as const }
let root: string
let store: StateStore
let manager: SessionManager
const placeInSpace = vi.fn(async () => ({ changed: 2, skipped: 0, kept: 0, failed: [] }))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-session-work-'))
  ControlledAgent.reset()
  const env = fixtureGitEnv(root)
  const repo = join(root, 'repo')
  await mkdir(repo)
  await runGit(env, repo, 'init', '-b', 'main')
  await writeFile(join(repo, 'file'), 'x')
  await runGit(env, repo, 'add', '.')
  await runGit(env, repo, 'commit', '-m', 'Fixture')
  store = new StateStore(join(root, 'state.json'))
  store.update((draft) => {
    draft.projects.push({
      id: 'project',
      spaceId: draft.spaces[0].id,
      name: 'repo',
      slug: 'repo',
      repoPath: repo,
      secrets: [],
      overrides: {}
    })
    draft.tasks.push(
      taskOf('ticket', {
        worktreePath: repo,
        ticket: {
          provider: 'linear',
          id: 'ENG-20',
          title: 'Add a dark theme',
          url: 'https://linear.app/x/issue/ENG-20'
        }
      }),
      taskOf('plain', { worktreePath: repo })
    )
  })
  manager = new SessionManager({
    nodeRunner: process.execPath,
    store,
    images: new PromptImageStash(join(root, 'images')),
    agentLogs: { target: async () => null, remove: async () => {} },
    notifier: { notify: () => {} },
    handoffsDir: join(root, 'handoffs'),
    worktreeRoot: root,
    pathValue: async () => process.env['PATH'] ?? '',
    emit: () => {},
    gitEnv: async () => env,
    launchDeps: {
      baseEnv: env,
      readSecret: async () => null,
      readAccountConfig: async () => ({ file: join(root, '.claude.json'), names: [] }),
      hasRemote: async () => false,
      repoBaseRef: async () => 'refs/heads/main',
      provision: async () => {}
    },
    isOnline: () => true,
    memoryUsedPct: async () => 0,
    skillFlows: async () => [FLOW, OWN],
    placeInSpace
  })
})
afterEach(async () => {
  await manager.shutdown()
  vi.restoreAllMocks()
  placeInSpace.mockClear()
  await rm(root, { recursive: true, force: true })
})

it('a session started from a ticket with a skill flow begins with a work item for the ticket', async () => {
  const { session } = await manager.createSession('ticket', 'claude', { skillFlowId: 'flow' })
  expect(session.work).toEqual({
    chain: session.id,
    unchecked: [],
    items: [
      expect.objectContaining({
        id: 'W1',
        title: 'Add a dark theme',
        ticket: 'ENG-20',
        state: 'building'
      })
    ]
  })
  const plain = await manager.createSession('plain', 'claude', { skillFlowId: 'flow' })
  expect(plain.session.work).toBeUndefined()
  const none = await manager.createSession('ticket', 'claude', { skillFlowId: null })
  expect(none.session).not.toHaveProperty('work')
})

it('turns the flow skills on in the session space before the session starts, and starts it if that fails', async () => {
  const spaceId = store.get().spaces[0].id
  await manager.createSession('plain', 'claude', { skillFlowId: null })
  expect(placeInSpace).not.toHaveBeenCalled()
  await manager.createSession('plain', 'claude', { skillFlowId: 'flow' })
  expect(placeInSpace).toHaveBeenCalledExactlyOnceWith(spaceId, ['review', 'audit'])
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  placeInSpace.mockRejectedValueOnce(new Error('disk full'))
  const { session } = await manager.createSession('plain', 'claude', { skillFlowId: 'flow' })
  expect(session.skillFlow).toEqual({ name: 'Build flow', skills: ['review', 'audit'] })
  expect(logged).toHaveBeenCalledWith('Turning on the skill flow skills failed', expect.any(Error))
})

it('a successor keeps the flow and work items and gets the rules rebuilt in its first prompt', async () => {
  const { session } = await manager.createSession('ticket', 'claude', { skillFlowId: 'flow' })
  const successor = (await manager.createSession('ticket', 'claude', { namedAfter: session.id }))
    .session
  expect(successor).toMatchObject({ skillFlow: session.skillFlow, work: session.work })
  const ended = Promise.withResolvers<void>()
  manager.onTurnEnd(({ sessionId }) => {
    if (sessionId === successor.id) ended.resolve()
  })
  await manager.sendPrompt(successor.id, 'Carry on')
  await ended.promise
  const sent = ControlledAgent.sent.at(-1)?.text ?? ''
  expect(sent).toContain(t('work.preamble.items'))
  expect(sent).toContain(t('work.preamble.steps', { steps: 'review, audit, fixes' }))
})

it('a session asked for fresh checks carries them in its flow copy, and only with a flow', async () => {
  const fresh = { document: 'docs/plan.md' }
  const { session } = await manager.createSession('plain', 'claude', {
    skillFlowId: 'flow',
    freshChecks: fresh
  })
  expect(session.skillFlow).toEqual({ name: 'Build flow', skills: ['review', 'audit'], fresh })
  const none = await manager.createSession('plain', 'claude', { freshChecks: fresh })
  expect(none.session).not.toHaveProperty('skillFlow')
})

it('a checker session is told only its check, and goes with its predecessors once the turn that reported ends', async () => {
  const builder = (await manager.createSession('ticket', 'claude', { skillFlowId: 'flow' })).session
  store.update((draft) => {
    const item = draft.sessions.find(({ id }) => id === builder.id)?.work?.items[0]
    if (item) item.state = 'checking'
  })
  const role = { chain: builder.id, item: 'W1', step: 'review', reminders: 0 }
  const checker = (await manager.createSession('ticket', 'claude', { checker: role })).session
  expect(checker).toMatchObject({ checker: role })
  expect(checker).not.toHaveProperty('skillFlow')
  store.update((draft) => {
    draft.sessions.push(
      sessionOf('handed-on', { taskId: 'ticket', checker: role, supersededBy: checker.id })
    )
  })
  const removed = Promise.withResolvers<void>()
  manager.onRemoved((ids) => {
    if (ids.has(checker.id)) removed.resolve()
  })
  manager.onTurnEnd(({ sessionId }) => {
    if (sessionId === checker.id) void manager.removeAfterTurn(checker.id)
  })
  await manager.sendPrompt(checker.id, 'Check it')
  await removed.promise
  const sent = ControlledAgent.sent.at(-1)?.text ?? ''
  expect(sent).toContain(t('work.checker.rules.skill', { skill: 'review' }))
  expect(sent).not.toContain(t('work.preamble.items'))
  expect(store.get().sessions.map(({ id }) => id)).toEqual([builder.id])
})

it('a session handed to the orchestrator takes the flow given in place of its own, its item still being built taking the new steps', async () => {
  const { session } = await manager.createSession('ticket', 'claude', { skillFlowId: 'own' })
  placeInSpace.mockClear()
  await manager.takeSkillFlow(session.id, {
    name: 'Build flow',
    skills: ['review', 'audit'],
    fresh: {}
  })
  const taken = store.get().sessions.find(({ id }) => id === session.id)
  expect(taken?.skillFlow).toEqual({ name: 'Build flow', skills: ['review', 'audit'], fresh: {} })
  expect(taken?.work?.items.map(({ state, steps }) => ({ state, steps }))).toEqual([
    {
      state: 'building',
      steps: ['review', 'audit'].map((skill) => ({ skill, status: 'waiting', findings: 0 }))
    }
  ])
  expect(placeInSpace).toHaveBeenCalledExactlyOnceWith(store.get().spaces[0].id, [
    'review',
    'audit'
  ])
  await manager.takeSkillFlow(session.id, null)
  const off = store.get().sessions.find(({ id }) => id === session.id)
  expect(off?.skillFlow).toBeUndefined()
  expect(off?.work?.flow).toEqual({ name: 'Build flow', skills: ['review', 'audit'], fresh: {} })
})
