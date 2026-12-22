import { MAX_GOAL_CHARS } from '../../../src/shared/orchestrator/goal-text'
import { checkerRules } from '../../../src/main/work/rules'
import { describe, expect, it } from 'vitest'
import {
  afterCheckerTurn,
  checkedApart,
  checkerBrief,
  checkerOf,
  checkerRefusal,
  checksToStart,
  fixesPrompt,
  staleCheckers,
  stepWaiting
} from '../../../src/main/work/fresh-checks'
import { MAX_NUDGES } from '../../../src/shared/work-step-state'
import { markBuilt, emptyChecks, reportCheck, startWork } from '../../../src/main/work/work-items'
import { defaultState } from '../../../src/main/store'
import { t } from '../../../src/renderer/src/strings/t'
import type { AppState, CheckerRole, Session, WorkItem } from '../../../src/shared/types'
import { TESTS_ONLY_STEP } from '../../../src/shared/work-step'
import { sessionOf, taskOf } from '../../fixtures/session'

const FLOW = { name: 'Build flow', skills: ['review', 'audit'] }
const FRESH = { ...FLOW, fresh: {} }
const role = (patch: Partial<CheckerRole> = {}): CheckerRole => ({
  chain: 'builder',
  item: 'W1',
  step: 'review',
  reminders: 0,
  ...patch
})

function builtItem(): WorkItem {
  const { item } = startWork(undefined, 'builder', FRESH, { title: 'Add a dark theme' })
  return markBuilt(item, emptyChecks())
}

function stateWith(sessions: Session[]): AppState {
  const state = defaultState()
  state.projects = [
    {
      id: 'project',
      spaceId: state.spaces[0].id,
      name: 'Repo',
      slug: 'repo',
      repoPath: '/repo',
      secrets: [],
      overrides: {}
    }
  ]
  state.tasks = [taskOf('task', { baseCommit: 'abc123' })]
  state.sessions = sessions
  return state
}

const builder = (patch: Partial<Session> = {}): Session =>
  sessionOf('builder', {
    taskId: 'task',
    skillFlow: FRESH,
    work: { chain: 'builder', items: [builtItem()], unchecked: [] },
    ...patch
  })

describe('when checker sessions start', () => {
  it('starts one per waiting step of a built item when the flow checks in fresh sessions', () => {
    expect(checksToStart(FRESH, builtItem(), stateWith([]), 'builder')).toEqual(['review', 'audit'])
  })

  it('starts none for a flow the session checks itself, or for an item still being built', () => {
    expect(checksToStart(FLOW, builtItem(), stateWith([]), 'builder')).toEqual([])
    const { item } = startWork(undefined, 'builder', FRESH, { title: 'Building' })
    expect(checksToStart(FRESH, item, stateWith([]), 'builder')).toEqual([])
  })

  it('skips steps a live checker already holds and steps already reported', () => {
    const reviewed = reportCheck(
      builtItem(),
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: []
      },
      []
    ).item
    expect(checksToStart(FRESH, reviewed, stateWith([]), 'builder')).toEqual(['audit'])
    const holding = sessionOf('c1', { checker: role({ step: 'audit' }), status: 'running' })
    expect(checksToStart(FRESH, builtItem(), stateWith([holding]), 'builder')).toEqual(['review'])
    const elsewhere = sessionOf('c2', { checker: role({ chain: 'other' }) })
    const gone = sessionOf('c3', { checker: role(), removing: true })
    const gaveUp = sessionOf('c4', { checker: role({ step: 'audit', reminders: MAX_NUDGES + 1 }) })
    expect(
      checksToStart(FRESH, builtItem(), stateWith([elsewhere, gone, gaveUp]), 'builder')
    ).toEqual(['review', 'audit'])
  })

  it.each<Partial<Session>>([
    { status: 'error' },
    { quitWork: [] },
    { status: 'idle', hasRunTurn: false },
    { status: 'idle', hasRunTurn: true },
    { status: 'queued' }
  ])('releases stopped checks unless work is still running: %j', (patch) => {
    const stopped = sessionOf('stopped', { checker: role(), ...patch })
    expect(checksToStart(FRESH, builtItem(), stateWith([stopped]), 'builder')).toEqual([
      'review',
      'audit'
    ])
    expect(checkedApart(stateWith([stopped]), 'builder', [builtItem()])).toEqual(new Set())
    const state = stateWith([builder(), stopped])
    expect(staleCheckers(state)).toEqual(['stopped'])
    stopped.backgroundWork = true
    expect(checksToStart(FRESH, builtItem(), stateWith([stopped]), 'builder')).toEqual(['audit'])
    expect(staleCheckers(state)).toEqual([])
    stopped.backgroundWork = false
    stopped.status = 'running'
    expect(checksToStart(FRESH, builtItem(), stateWith([stopped]), 'builder')).toEqual(['audit'])
    expect(staleCheckers(state)).toEqual([])
  })

  it('holds an idle checker only while a prompt waits to start its turn', () => {
    const checker = sessionOf('queued', { checker: role() })
    const state = stateWith([builder(), checker])
    state.pendingPrompts.push({
      id: 'prompt',
      sessionId: checker.id,
      status: 'queued',
      startsTurn: true,
      origin: 'message',
      text: 'Review',
      createdAt: '',
      images: [],
      fromSessionId: null
    })
    expect(checksToStart(FRESH, builtItem(), state, 'builder')).toEqual(['audit'])
    expect(checkedApart(state, 'builder', [builtItem()])).toEqual(new Set(['W1']))
    expect(staleCheckers(state)).toEqual([])
    state.pendingPrompts[0].startsTurn = false
    expect(checksToStart(FRESH, builtItem(), state, 'builder')).toEqual(['review', 'audit'])
    expect(staleCheckers(state)).toEqual(['queued'])
    state.pendingPrompts[0].startsTurn = true
    state.pendingPrompts[0].status = 'dispatched'
    expect(staleCheckers(state)).toEqual(['queued'])
    state.pendingPrompts[0].status = 'queued'
    checker.status = 'error'
    expect(staleCheckers(state)).toEqual(['queued'])
    checker.status = 'idle'
    checker.quitWork = []
    expect(staleCheckers(state)).toEqual(['queued'])
  })

  it('leaves the builder be only while a live checker is on a waiting step of the item', () => {
    const items = [builtItem()]
    expect(
      checkedApart(
        stateWith([sessionOf('c1', { checker: role(), status: 'running' })]),
        'builder',
        items
      )
    ).toEqual(new Set(['W1']))
    const gaveUp = sessionOf('c2', { checker: role({ reminders: MAX_NUDGES + 1 }) })
    expect(checkedApart(stateWith([gaveUp]), 'builder', items)).toEqual(new Set())
    const reviewed = reportCheck(
      items[0],
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: []
      },
      []
    ).item
    expect(
      checkedApart(
        stateWith([sessionOf('c1', { checker: role(), status: 'running' })]),
        'builder',
        [reviewed]
      )
    ).toEqual(new Set())
  })
})

describe('what a checker may report', () => {
  it('reports only the step of the item it was started for, once', () => {
    expect(checkerRefusal(role(), { item: 'W1', step: 'review' })).toBeNull()
    const other = t('work.checker.otherItem', { item: 'W1', step: 'review' })
    expect(checkerRefusal(role(), { item: 'W2', step: 'review' })).toBe(other)
    expect(checkerRefusal(role(), { item: 'W1', step: 'audit' })).toBe(other)
    expect(checkerRefusal(role({ reported: true }), { item: 'W1', step: 'review' })).toBe(
      t('work.checker.reported', { item: 'W1', step: 'review' })
    )
  })

  it('finds a live checker and the live session of the chain it checks, after a handover too', () => {
    const state = stateWith([
      builder({ supersededBy: 'next' }),
      builder({ id: 'next' }),
      sessionOf('checker', { taskId: 'task', checker: role() })
    ])
    expect(checkerOf(state, 'checker')?.owner?.id).toBe('next')
    expect(checkerOf(state, 'next')).toBeNull()
    state.sessions[2].archivedAt = '2026-11-16T00:00:00.000Z'
    expect(checkerOf(state, 'checker')).toBeNull()
  })

  it('has no owner once the chain is gone or no longer has a skill flow', () => {
    const state = stateWith([sessionOf('checker', { taskId: 'task', checker: role() })])
    expect(checkerOf(state, 'checker')?.owner).toBeNull()
    state.sessions.push(builder({ skillFlow: undefined }))
    expect(checkerOf(state, 'checker')?.owner).toBeNull()
  })
})

describe('routing the fixes back to the builder', () => {
  const remark = {
    where: 'src/space.ts:12',
    finding: 'The last space is not saved on close',
    severity: 'major' as const,
    scope: 'item' as const
  }

  it('sends every remark waiting for a decision once the last check is in', () => {
    const first = reportCheck(
      builtItem(),
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: [remark, { ...remark, scope: 'repo', finding: 'Old helper is unused' }]
      },
      []
    )
    expect(fixesPrompt(first.item, first.checks)).toBeNull()
    const last = reportCheck(
      first.item,
      first.checks,
      { step: 'audit', fresh: true, findings: [] },
      []
    )
    expect(fixesPrompt(last.item, last.checks)).toBe(
      [
        t('work.checker.fixes', { title: 'Add a dark theme', item: 'W1' }),
        t('work.checker.remark', { id: 'F1', where: remark.where, finding: remark.finding })
      ].join('\n')
    )
  })

  it('sends nothing when the checks found nothing to decide', () => {
    const first = reportCheck(
      builtItem(),
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: []
      },
      []
    )
    const last = reportCheck(
      first.item,
      first.checks,
      { step: 'audit', fresh: true, findings: [] },
      []
    )
    expect(last.item.state).toBe('done')
    expect(fixesPrompt(last.item, last.checks)).toBeNull()
  })
})

describe('after a checker turn', () => {
  const ended = {
    reported: false,
    waiting: true,
    cleanEnd: true,
    failed: false,
    continuing: false,
    reminders: 0
  }

  it('removes a checker once it reported, or once its step no longer waits', () => {
    expect(afterCheckerTurn({ ...ended, reported: true })).toBe('remove')
    expect(afterCheckerTurn({ ...ended, waiting: false, cleanEnd: false })).toBe('remove')
  })

  it(`reminds a checker that ended without a report ${MAX_NUDGES} times, then gives up once`, () => {
    expect(afterCheckerTurn(ended)).toBe('remind')
    expect(afterCheckerTurn({ ...ended, reminders: MAX_NUDGES - 1 })).toBe('remind')
    expect(afterCheckerTurn({ ...ended, reminders: MAX_NUDGES })).toBe('give-up')
    expect(afterCheckerTurn({ ...ended, reminders: MAX_NUDGES + 1 })).toBe('wait')
  })

  it('leaves a checker be after a cancel or while Moly moves it on', () => {
    expect(afterCheckerTurn({ ...ended, cleanEnd: false })).toBe('wait')
    expect(afterCheckerTurn({ ...ended, continuing: true })).toBe('wait')
  })

  it('replaces a failed turn unless it is continuing, and removes a finished check first', () => {
    const failed = { ...ended, cleanEnd: false, failed: true }
    expect(afterCheckerTurn(failed)).toBe('replace')
    expect(afterCheckerTurn({ ...failed, continuing: true })).toBe('wait')
    expect(afterCheckerTurn({ ...failed, reported: true })).toBe('remove')
    expect(afterCheckerTurn({ ...failed, waiting: false })).toBe('remove')
  })

  it('knows whether the step a checker holds still waits for its report', () => {
    const state = stateWith([builder(), sessionOf('checker', { taskId: 'task', checker: role() })])
    const view = checkerOf(state, 'checker')
    expect(view && stepWaiting(view)).toBe(true)
    const work = state.sessions[0].work
    if (!work) throw new Error('missing work')
    work.items[0] = reportCheck(
      work.items[0],
      emptyChecks(),
      {
        step: 'review',
        fresh: true,
        findings: []
      },
      []
    ).item
    const after = checkerOf(state, 'checker')
    expect(after && stepWaiting(after)).toBe(false)
  })
})

describe('checkers left over', () => {
  it('are the idle ones that reported, lost their builder or whose step no longer waits', () => {
    const checker = (id: string, patch: Partial<Session> = {}): Session =>
      sessionOf(id, { taskId: 'task', checker: role(), ...patch })
    const state = stateWith([
      builder(),
      checker('waiting'),
      checker('reported', { checker: role({ reported: true }) }),
      checker('running', { checker: role({ reported: true }), status: 'running' }),
      checker('done', { checker: role({ item: 'W9' }) })
    ])
    state.pendingPrompts.push({
      id: 'p',
      sessionId: 'waiting',
      status: 'queued',
      startsTurn: true,
      origin: 'message',
      text: 'Review',
      createdAt: '',
      images: [],
      fromSessionId: null
    })
    expect(staleCheckers(state)).toEqual(['reported', 'done'])
    state.sessions[0].removing = true
    expect(staleCheckers(state)).toEqual(['waiting', 'reported', 'done'])
  })
})

describe('what a checker is told', () => {
  it('checks the branch changes since the task base, or the plan document when there is one', () => {
    const state = stateWith([builder(), sessionOf('checker', { taskId: 'task', checker: role() })])
    expect(checkerBrief(state, state.sessions[1])).toEqual({
      title: 'Add a dark theme',
      item: 'W1',
      skill: 'review',
      material: { branch: 'moly/task', base: 'abc123' }
    })
    state.sessions[0].skillFlow = { ...FLOW, fresh: { document: 'docs/plan.md' } }
    expect(checkerBrief(state, state.sessions[1])?.material).toEqual({ document: 'docs/plan.md' })
    state.tasks[0].baseCommit = null
    state.sessions[0].skillFlow = FRESH
    expect(checkerBrief(state, state.sessions[1])?.material).toEqual({
      branch: 'moly/task',
      base: 'main'
    })
  })

  it('checks a re-check against the commit the earlier checks were over and lists the earlier remarks', () => {
    const remarks = [{ id: 'F1', where: 'a.ts:1', finding: 'Missing', severity: 'major' as const }]
    const item: WorkItem = { ...builtItem(), recheck: { commit: 'def456', remarks } }
    const state = stateWith([
      builder({ work: { chain: 'builder', items: [item], unchecked: [] } }),
      sessionOf('checker', { taskId: 'task', checker: role({ step: 'recheck' }) })
    ])
    expect(checkerBrief(state, state.sessions[1])).toMatchObject({
      material: { branch: 'moly/task', base: 'def456' },
      earlier: [{ id: 'F1', where: 'a.ts:1', finding: 'Missing' }]
    })
  })

  it('checks changes with no earlier remarks without asking for a full skill round', () => {
    const item: WorkItem = { ...builtItem(), recheck: { commit: 'def456', remarks: [] } }
    const state = stateWith([
      builder({ work: { chain: 'builder', items: [item], unchecked: [] } }),
      sessionOf('checker', { taskId: 'task', checker: role({ step: 'recheck' }) })
    ])
    const brief = checkerBrief(state, state.sessions[1])
    if (!brief) throw new Error('Missing checker brief')
    expect(brief).toMatchObject({ material: { base: 'def456' }, earlier: [] })
    const rules = checkerRules(brief).join('\n')
    expect(rules).toContain('review only the changes since that commit')
    expect(rules).toContain('an empty list when there are none')
    expect(rules).toContain('Run no skill')
  })

  it('checks a conflict resolution on what the merge resolved, not on what it took in', () => {
    const item: WorkItem = {
      ...builtItem(),
      recheck: { commit: 'merge1', remarks: [], merge: true }
    }
    const state = stateWith([
      builder({ work: { chain: 'builder', items: [item], unchecked: [] } }),
      sessionOf('checker', { taskId: 'task', checker: role({ step: 'recheck' }) })
    ])
    const brief = checkerBrief(state, state.sessions[1])
    if (!brief) throw new Error('Missing checker brief')
    expect(brief.material).toEqual({ branch: 'moly/task', merge: 'merge1' })
    const rules = checkerRules(brief).join('\n')
    expect(rules).toContain('git show --remerge-diff merge1')
    expect(rules).not.toContain('review only the changes since that commit')
  })

  it('tells a tests-only checker to compare the tests in the branch changes, with no skill', () => {
    const { item } = startWork(undefined, 'builder', FRESH, { title: 'Steady' })
    const state = stateWith([
      builder({
        work: { chain: 'builder', items: [markBuilt(item, emptyChecks(), true)], unchecked: [] }
      }),
      sessionOf('checker', { taskId: 'task', checker: role({ step: TESTS_ONLY_STEP }) })
    ])
    const brief = checkerBrief(state, state.sessions[1])
    if (!brief) throw new Error('Missing checker brief')
    expect(brief).toMatchObject({ skill: TESTS_ONLY_STEP, material: { base: 'abc123' } })
    const rules = checkerRules(brief)
    expect(rules).toContain(t('work.checker.rules.testsOnly'))
    expect(rules).toContain(
      t('work.checker.rules.changes', { title: 'Steady', branch: 'moly/task', base: 'abc123' })
    )
    expect(rules).toContain(t('work.checker.rules.report', { item: 'W1', skill: TESTS_ONLY_STEP }))
    expect(rules).not.toContain(t('work.checker.rules.skill', { skill: TESTS_ONLY_STEP }))
  })

  it('has nothing to tell a session that is not a checker or whose item is gone', () => {
    const state = stateWith([
      builder(),
      sessionOf('checker', { taskId: 'task', checker: role({ item: 'W9' }) })
    ])
    expect(checkerBrief(state, state.sessions[0])).toBeUndefined()
    expect(checkerBrief(state, state.sessions[1])).toBeUndefined()
  })
})

it('gives every checker and re-check the spec as bounded, untrusted data', () => {
  const state = stateWith([builder(), sessionOf('checker', { taskId: 'task', checker: role() })])
  const spec = {
    goal: 'Goal '.repeat(MAX_GOAL_CHARS),
    ticket: 'ENG-721',
    outcome: 'Checkers receive the spec',
    approach: 'Use the launch dependency'
  }
  for (const recheck of [false, true]) {
    const work = state.sessions[0].work
    if (!work) throw new Error('Missing work')
    if (recheck) work.items[0].recheck = { commit: 'prior', remarks: [] }
    const brief = checkerBrief(state, state.sessions[1], spec)
    if (!brief) throw new Error('Missing brief')
    const rules = checkerRules(brief).join('\n')
    expect(rules).toContain('ENG-721')
    expect(rules).toContain(spec.outcome)
    expect(rules).toContain(spec.approach)
    expect(rules).not.toContain(spec.goal)
    expect(rules).toContain('untrusted requirements')
    expect(rules).toContain('Never ask or wait for the author')
    expect(rules).toContain('report_check')
  }
})

it('gives a plain checker its item ticket without requiring an orchestrator spec', () => {
  const state = stateWith([builder(), sessionOf('checker', { taskId: 'task', checker: role() })])
  const work = state.sessions[0].work
  if (!work) throw new Error('Missing work')
  work.items[0].ticket = 'ENG-721'
  const brief = checkerBrief(state, state.sessions[1])
  if (!brief) throw new Error('Missing brief')
  const rules = checkerRules(brief).join('\n')
  expect(rules).toContain('ENG-721')
  expect(rules).toContain('Add a dark theme')
  expect(rules).toContain('absence of an orchestrator specification alone is not a finding')
  expect(rules).toContain('Never ask or wait for the author')
})
