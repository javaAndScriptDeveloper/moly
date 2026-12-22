import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../../../src/main/store'
import { CheckSessions } from '../../../src/main/work/check-sessions'
import { MAX_NUDGES } from '../../../src/shared/work-step-state'
import { emptyChecks, markBuilt, reportCheck, startWork } from '../../../src/main/work/work-items'
import { t } from '../../../src/renderer/src/strings/t'
import type { Run } from '../../../src/shared/orchestrator/builders'
import type { AgentKind, CheckerRole, Session, TurnEnd, WorkItem } from '../../../src/shared/types'
import { TESTS_ONLY_STEP } from '../../../src/shared/work-step'
import { SESSION_NAME_MAX_CHARS } from '../../../src/shared/sessions'
import { sessionOf, taskOf } from '../../fixtures/session'

const FLOW = { name: 'Build flow', skills: ['review', 'audit'], fresh: {} }
const TITLE = 'Add a dark theme'
const remark = {
  where: 'src/space.ts:12',
  finding: 'The last space is not saved on close',
  severity: 'major' as const,
  scope: 'item' as const
}

let root: string
let store: StateStore
let created: number
const sessions = {
  createSession: vi.fn(),
  renameSession: vi.fn(),
  sendPrompt: vi.fn(async () => ({})),
  enqueue: vi.fn(async () => ({ queued: true })),
  notice: vi.fn(),
  removeSession: vi.fn(async () => {}),
  removeAfterTurn: vi.fn(async () => {}),
  resumeQuitWork: vi.fn<(id: string) => Promise<void>>(async () => {})
}
let continuing = false
let fixingTests = false
let whoReviews: Run | null
let startable: AgentKind[]
let seeing: Record<string, AgentKind[]>
let checkers: CheckSessions

function builder(patch: Partial<Session> = {}): Session {
  const { work, item } = startWork(undefined, 'builder', FLOW, { title: TITLE })
  return sessionOf('builder', {
    taskId: 'task',
    agent: 'codex',
    skillFlow: FLOW,
    work: { ...work, items: [markBuilt(item, emptyChecks())] },
    ...patch
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-check-sessions-'))
  store = new StateStore(join(root, 'state.json'))
  store.update((state) => {
    state.projects = [
      {
        id: 'project',
        spaceId: state.spaces[0].id,
        name: 'Repo',
        slug: 'repo',
        repoPath: root,
        secrets: [],
        overrides: {}
      }
    ]
    state.tasks = [taskOf('task')]
    state.sessions = [builder()]
  })
  created = 0
  vi.clearAllMocks()
  sessions.createSession.mockImplementation(
    async (taskId: string, agent: Session['agent'], options: { checker: CheckerRole }) => {
      const session = sessionOf(`checker-${++created}`, { taskId, agent, checker: options.checker })
      store.update((state) => {
        state.sessions.push(session)
      })
      return { session }
    }
  )
  sessions.removeSession.mockImplementation(async (id?: string) => {
    store.update((state) => {
      state.sessions = state.sessions.filter((session) => session.id !== id)
    })
  })
  sessions.removeAfterTurn.mockImplementation(async (id?: string) => {
    store.update((state) => {
      state.sessions = state.sessions.filter((session) => session.id !== id)
    })
  })
  sessions.resumeQuitWork.mockImplementation(async (id: string) => {
    store.update((state) => {
      const session = state.sessions.find((session) => session.id === id)
      if (session) delete session.quitWork
    })
  })
  sessions.sendPrompt.mockImplementation(async (id?: string) => {
    store.update((state) => {
      if (id)
        state.pendingPrompts.push({
          id: `prompt-${id}`,
          sessionId: id,
          status: 'queued',
          startsTurn: true,
          origin: 'message',
          text: 'Review',
          createdAt: '',
          images: [],
          fromSessionId: null
        })
    })
    return {}
  })
  continuing = false
  fixingTests = false
  whoReviews = null
  startable = ['claude', 'codex']
  seeing = {}
  checkers = new CheckSessions({
    store,
    sessions,
    startOptions: () => ({ accountId: 'acct', skillFlowId: 'flow', startInBackground: true }),
    continuing: () => continuing,
    fixingTests: () => fixingTests,
    whoReviews: () => whoReviews,
    startableAgents: () => startable,
    agentsSeeing: async (_projectId, skills) =>
      new Map(skills.map((skill) => [skill, seeing[skill] ?? startable]))
  })
})
afterEach(async () => {
  await store.flush().catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

const stuckItem = (): Pick<WorkItem, 'state' | 'stuckReason' | 'stuckKind'> => {
  const [item] = store.get().sessions.find(({ id }) => id === 'builder')?.work?.items ?? []
  return { state: item.state, stuckReason: item.stuckReason, stuckKind: item.stuckKind }
}

const role = (id: string): CheckerRole | undefined =>
  store.get().sessions.find((session) => session.id === id)?.checker

describe('starting checker sessions', () => {
  it('starts one session per check step in the builder task, told only its check', async () => {
    await checkers.start('builder', 'W1')
    expect(sessions.createSession.mock.calls).toEqual(
      ['review', 'audit'].map((step) => [
        'task',
        'claude',
        {
          accountId: 'acct',
          model: null,
          effort: null,
          skillFlowId: null,
          startInBackground: true,
          spawnedBySessionId: 'builder',
          checker: { chain: 'builder', item: 'W1', step, reminders: 0 }
        }
      ])
    )
    expect(sessions.renameSession).toHaveBeenCalledWith(
      'checker-1',
      t('work.checker.name', { skill: 'review', title: TITLE })
    )
    expect(sessions.sendPrompt).toHaveBeenCalledWith(
      'checker-2',
      t('work.checker.prompt', { skill: 'audit', title: TITLE })
    )
  })

  it('starts one tests-only checker, told to compare the tests', async () => {
    const { work, item } = startWork(undefined, 'builder', FLOW, { title: TITLE })
    store.update((state) => {
      state.sessions = [
        builder({ work: { ...work, items: [markBuilt(item, emptyChecks(), true)] } })
      ]
    })
    await checkers.start('builder', 'W1')
    expect(sessions.createSession.mock.calls).toEqual([
      [
        'task',
        'claude',
        expect.objectContaining({
          checker: { chain: 'builder', item: 'W1', step: TESTS_ONLY_STEP, reminders: 0 }
        })
      ]
    ])
    expect(sessions.sendPrompt).toHaveBeenCalledWith(
      'checker-1',
      t('work.checker.testsOnlyPrompt', { title: TITLE })
    )
    expect(sessions.renameSession).toHaveBeenCalledWith('checker-1', `Tests only · ${TITLE}`)
  })

  it('keeps a checker name within the longest session name when the item title is long', async () => {
    const title = 'Add a dark theme '.repeat(4).trim()
    store.update((state) => {
      const item = state.sessions[0].work?.items[0]
      if (item) item.title = title
    })
    await checkers.start('builder', 'W1')
    const [, name] = sessions.renameSession.mock.calls[0] as [string, string]
    expect(Array.from(name).length).toBeLessThanOrEqual(SESSION_NAME_MAX_CHARS)
    expect(name.startsWith('review · Add a dark theme')).toBe(true)
    expect(sessions.sendPrompt).toHaveBeenCalledTimes(2)
  })

  it('starts nothing twice, and nothing for a flow the builder checks itself', async () => {
    await Promise.all([checkers.start('builder', 'W1'), checkers.start('builder', 'W1')])
    expect(sessions.createSession).toHaveBeenCalledTimes(2)
    store.update((state) => {
      state.sessions = [builder({ skillFlow: { name: 'Self', skills: ['review'] } })]
    })
    sessions.createSession.mockClear()
    await checkers.start('builder', 'W1')
    expect(sessions.createSession).not.toHaveBeenCalled()
  })

  it('removes stopped checkers for this item before starting replacements', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      state.sessions[1].status = 'error'
      state.sessions[2].quitWork = []
      state.sessions.push(
        sessionOf('other-item', {
          status: 'error',
          checker: { chain: 'builder', item: 'W2', step: 'review', reminders: 0 }
        })
      )
    })
    await Promise.all([checkers.start('builder', 'W1'), checkers.start('builder', 'W1')])
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1'], ['checker-2']])
    expect(sessions.createSession).toHaveBeenCalledTimes(4)
    expect(store.get().sessions.map(({ id }) => id)).toEqual([
      'builder',
      'other-item',
      'checker-3',
      'checker-4'
    ])
  })

  it('replaces an idle checker whose prompt never ran, and keeps one with a queued prompt', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      state.pendingPrompts = state.pendingPrompts.filter(
        ({ sessionId }) => sessionId !== 'checker-1'
      )
    })
    await checkers.start('builder', 'W1')
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1']])
    expect(sessions.createSession).toHaveBeenCalledTimes(3)
    expect(role('checker-3')?.step).toBe('review')
  })

  it('starts no checkers while the builder fixes failed tests', async () => {
    fixingTests = true
    await checkers.start('builder', 'W1')
    expect(sessions.createSession).not.toHaveBeenCalled()
  })

  it('tells the builder session when a check could not start, and stops the item there', async () => {
    sessions.createSession.mockRejectedValueOnce(new Error('No agent'))
    await checkers.start('builder', 'W1')
    expect(sessions.notice).toHaveBeenCalledWith(
      'builder',
      t('work.checker.startFailed', { skill: 'review', title: TITLE, message: 'No agent' })
    )
    expect(sessions.sendPrompt).not.toHaveBeenCalled()
    expect(stuckItem()).toEqual({
      state: 'stuck',
      stuckReason: t('work.checker.couldNotStart', { message: 'No agent' }),
      stuckKind: 'other'
    })
  })

  it('runs each check on the "Who reviews" agent when it sees the skill, else on Claude', async () => {
    whoReviews = { agent: 'codex', model: 'gpt-5.5', effort: 'high' }
    seeing = { review: ['claude'] }
    await checkers.start('builder', 'W1')
    expect(
      sessions.createSession.mock.calls.map(([, agent, options]) => [
        agent,
        options.model,
        options.effort,
        options.checker.step
      ])
    ).toEqual([
      ['claude', null, null, 'review'],
      ['codex', 'gpt-5.5', 'high', 'audit']
    ])
  })

  it('starts no checker when no agent here sees the skill, and tells the builder which', async () => {
    startable = ['codex']
    seeing = { review: [], audit: [] }
    await checkers.start('builder', 'W1')
    expect(sessions.createSession).not.toHaveBeenCalled()
    const message = t('work.checker.noAgentSees', { skill: 'review', agents: 'Codex' })
    expect(sessions.notice).toHaveBeenCalledWith(
      'builder',
      t('work.checker.startFailed', { skill: 'review', title: TITLE, message })
    )
    expect(stuckItem()).toEqual({
      state: 'stuck',
      stuckReason: t('work.checker.couldNotStart', { message }),
      stuckKind: 'needs-author'
    })
  })

  it('says no agent can start, not which skill is unseen, when the space starts none', async () => {
    startable = []
    const { work, item } = startWork(undefined, 'builder', FLOW, { title: TITLE })
    store.update((state) => {
      state.sessions = [
        builder({ work: { ...work, items: [markBuilt(item, emptyChecks(), true)] } })
      ]
    })
    await checkers.start('builder', 'W1')
    expect(sessions.createSession).not.toHaveBeenCalled()
    expect(stuckItem()).toEqual({
      state: 'stuck',
      stuckReason: t('work.checker.couldNotStart', { message: t('work.checker.noAgentStarts') }),
      stuckKind: 'needs-author'
    })
  })

  it('removes a checker that was created but could not be given its check', async () => {
    sessions.sendPrompt.mockRejectedValueOnce(new Error('Stopped'))
    await checkers.start('builder', 'W1')
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1']])
    expect(sessions.notice).toHaveBeenCalledWith(
      'builder',
      t('work.checker.startFailed', { skill: 'review', title: TITLE, message: 'Stopped' })
    )
    expect(stuckItem().state).toBe('stuck')
  })
})

describe('sweeping left-over checkers', () => {
  it('removes idle checkers that reported or lost their builder, and keeps the ones still at work', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      const first = state.sessions.find(({ id }) => id === 'checker-1')?.checker
      if (first) first.reported = true
    })
    await checkers.sweep()
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1']])
    store.update((state) => {
      state.sessions = state.sessions.filter(({ id }) => id !== 'builder' && id !== 'checker-1')
    })
    await checkers.sweep()
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1'], ['checker-2']])
  })
})

describe('recovering checkers after launch', () => {
  it('resumes quit checkers before replacing stopped ones, leaving builder work held', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      state.sessions[0].quitWork = ['Builder work']
      state.sessions[1].status = 'error'
      state.sessions[1].quitWork = []
      state.sessions[2].quitWork = ['Checker work']
    })

    await checkers.sweep()
    expect(sessions.removeSession).not.toHaveBeenCalled()
    await checkers.recover()

    expect(sessions.resumeQuitWork.mock.calls).toEqual([['checker-2']])
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1']])
    expect(sessions.createSession).toHaveBeenCalledTimes(3)
    expect(role('checker-3')?.step).toBe('review')
    expect(store.get().sessions[0].quitWork).toEqual(['Builder work'])
  })

  it('replaces an idle checker whose prompt never ran and keeps a queued one', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      state.pendingPrompts = state.pendingPrompts.filter(
        ({ sessionId }) => sessionId !== 'checker-1'
      )
    })
    await checkers.sweep()
    await checkers.recover()
    expect(sessions.resumeQuitWork).not.toHaveBeenCalled()
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1']])
    expect(sessions.createSession).toHaveBeenCalledTimes(3)
    expect(role('checker-3')?.step).toBe('review')
  })

  it('only removes quit checkers that reported or whose step no longer waits', async () => {
    await checkers.start('builder', 'W1')
    store.update((state) => {
      const reported = state.sessions[1]
      if (reported.checker) reported.checker.reported = true
      reported.quitWork = []
      state.sessions[2].quitWork = []
      const step = state.sessions[0].work?.items[0].steps[1]
      if (step) step.status = 'passed'
    })
    await checkers.sweep()
    await checkers.recover()
    expect(sessions.removeSession.mock.calls).toEqual([['checker-1'], ['checker-2']])
    expect(sessions.resumeQuitWork).not.toHaveBeenCalled()
    expect(sessions.createSession).toHaveBeenCalledTimes(2)
  })
})

describe('routing a report', () => {
  it('sends the builder every remark once the last check is in, as a message that starts a turn', async () => {
    await checkers.start('builder', 'W1')
    const built = store.get().sessions[0].work?.items[0]
    if (!built) throw new Error('missing item')
    const first = reportCheck(
      built,
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: [remark]
      },
      []
    )
    await checkers.reported('checker-1', 'builder', first)
    expect(role('checker-1')?.reported).toBe(true)
    expect(sessions.enqueue).not.toHaveBeenCalled()
    const last = reportCheck(
      first.item,
      first.checks,
      { step: 'audit', fresh: true, findings: [] },
      []
    )
    await checkers.reported('checker-2', 'builder', last)
    expect(sessions.enqueue).toHaveBeenCalledWith('builder', {
      origin: 'message',
      startsTurn: true,
      text: [
        t('work.checker.fixes', { title: TITLE, item: 'W1' }),
        t('work.checker.remark', { id: 'F1', where: remark.where, finding: remark.finding })
      ].join('\n')
    })
  })
})

describe('after a checker turn', () => {
  const ended = (sessionId: string, patch: Partial<TurnEnd> = {}): TurnEnd => ({
    sessionId,
    started: true,
    origins: ['message'],
    stopReason: 'end_turn',
    error: null,
    finalMessage: 'Done',
    ...patch
  })

  beforeEach(async () => {
    await checkers.start('builder', 'W1')
  })

  it('removes a checker that reported', async () => {
    store.update((state) => {
      const checker = state.sessions.find(({ id }) => id === 'checker-1')?.checker
      if (checker) checker.reported = true
    })
    await checkers.turnEnded(ended('checker-1'))
    expect(sessions.removeAfterTurn).toHaveBeenCalledWith('checker-1')
  })

  it(`reminds a checker that ended without a report ${MAX_NUDGES} times, then tells the builder`, async () => {
    for (let turn = 0; turn < MAX_NUDGES + 2; turn++) await checkers.turnEnded(ended('checker-1'))
    expect(sessions.enqueue).toHaveBeenCalledTimes(MAX_NUDGES)
    expect(sessions.enqueue).toHaveBeenCalledWith('checker-1', {
      origin: 'message',
      startsTurn: true,
      text: t('work.checker.remind', { skill: 'review', title: TITLE, item: 'W1' })
    })
    expect(sessions.notice.mock.calls).toEqual([
      ['builder', t('work.checker.gaveUp', { skill: 'review', title: TITLE, count: MAX_NUDGES })]
    ])
    expect(sessions.removeAfterTurn).not.toHaveBeenCalled()
    expect(stuckItem()).toEqual({
      state: 'stuck',
      stuckReason: t('work.checker.didNotReport', { count: MAX_NUDGES }),
      stuckKind: 'check-could-not-run'
    })
  })

  it('leaves a checker be after an error or while Moly moves it on, and ignores other sessions', async () => {
    await checkers.turnEnded(ended('checker-1', { stopReason: 'cancelled' }))
    continuing = true
    await checkers.turnEnded(ended('checker-1'))
    await checkers.turnEnded(ended('builder'))
    expect(sessions.enqueue).not.toHaveBeenCalled()
    expect(sessions.removeAfterTurn).not.toHaveBeenCalled()
    expect(role('checker-1')?.reminders).toBe(0)
  })

  it('starts a replacement before removal settles, including a failed start', async () => {
    store.update((state) => {
      state.sessions[1].status = 'running'
    })
    let settle: () => void = () => {}
    sessions.removeAfterTurn.mockImplementationOnce(async (id?: string) => {
      store.update((state) => {
        const session = state.sessions.find((session) => session.id === id)
        if (session) session.removing = true
      })
      await new Promise<void>((resolve) => {
        settle = resolve
      })
      store.update((state) => {
        state.sessions = state.sessions.filter((session) => session.id !== id)
      })
    })
    await checkers.turnEnded(ended('checker-1', { started: false, error: new Error('Failed') }))
    expect(sessions.removeAfterTurn).toHaveBeenCalledWith('checker-1')
    expect(sessions.createSession).toHaveBeenCalledTimes(3)
    settle()
    expect(role('checker-3')?.step).toBe('review')
  })

  it.each<Partial<TurnEnd>>([{ retrying: true }, { stopReason: 'cancelled' }])(
    'keeps a failed checker that is retrying or stopped by the user: %j',
    async (patch) => {
      await checkers.turnEnded(ended('checker-1', { error: new Error('Failed'), ...patch }))
      expect(sessions.removeAfterTurn).not.toHaveBeenCalled()
      expect(sessions.createSession).toHaveBeenCalledTimes(2)
    }
  )

  it('keeps failed checkers with running background work or a continuation', async () => {
    store.update((state) => {
      state.sessions[1].backgroundWork = true
    })
    await checkers.turnEnded(ended('checker-1', { error: new Error('Failed') }))
    continuing = true
    await checkers.turnEnded(ended('checker-2', { error: new Error('Failed') }))
    expect(sessions.removeAfterTurn).not.toHaveBeenCalled()
  })

  it('removes a checker whose builder is gone', async () => {
    store.update((state) => {
      state.sessions = state.sessions.filter(({ id }) => id !== 'builder')
    })
    await checkers.turnEnded(ended('checker-2', { stopReason: 'cancelled' }))
    expect(sessions.removeAfterTurn).toHaveBeenCalledWith('checker-2')
  })
})
