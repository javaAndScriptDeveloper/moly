import { describe, expect, it } from 'vitest'
import {
  type CheckRound,
  checkingLine,
  lastAutoTryLine,
  offersTestsGoal,
  stuckAutoTryLines,
  stuckText,
  taskRounds,
  testsGoalText
} from '../../src/renderer/src/orchestrator-checks'
import { t } from '../../src/renderer/src/strings/t'
import {
  newOrchestrator,
  type OrchestratorTask,
  type RoundFailure,
  type TaskCheck,
  type TaskPull
} from '../../src/shared/orchestrator/state'
import type { LiveStage, LiveTestRun } from '../../src/shared/orchestrator/test-progress'
import type { SessionWork, WorkChecks, WorkItem } from '../../src/shared/types'
import { TESTS_ONLY_STEP } from '../../src/shared/work-step'
import { orchestratorTask } from '../fixtures/orchestrator'
import { doneItem, evidenceOf, LAST_ACTIVE_AT, workItem, workOf } from '../fixtures/work-item'

const task = orchestratorTask
const check = (patch: Partial<TaskCheck>): TaskCheck => ({
  phase: 'tests',
  failedRounds: 0,
  extraRounds: 0,
  ...patch
})

const pull: TaskPull = {
  number: 7,
  url: 'u',
  target: 'main',
  head: 'h',
  pushedAt: '2026-11-16T09:00:00Z',
  remarks: 0,
  by: 'author'
}

const latestRound = (
  shown: OrchestratorTask,
  work: SessionWork | undefined,
  reported: WorkChecks | undefined,
  live?: LiveTestRun
): CheckRound['lines'] => taskRounds(shown, work, evidenceOf(), reported, live).at(-1)?.lines ?? []

describe('checkingLine', () => {
  it('says what a checking task does, with its round once one failed', () => {
    expect(checkingLine(task({ check: check({ phase: 'checks' }) }))).toBe('Checking')
    expect(checkingLine(task({ check: check({}) }))).toBe('Running the tests')
    expect(checkingLine(task({ check: check({ phase: 'fixing', failedRounds: 1 }) }))).toBe(
      'Fixing · round 2'
    )
    expect(checkingLine(task({ check: check({ failedRounds: 1 }) }))).toBe(
      'Running the tests · round 2'
    )
    expect(checkingLine(task({ check: check({ phase: 'pull' }), pull }))).toBe(
      'Pull request #7 · GitHub checks'
    )
    expect(checkingLine(task({ check: check({ waitsForRoom: 'load' }) }))).toBe(
      'Waits for room on this Mac · the Mac is busy'
    )
    expect(checkingLine(task({ check: check({ waitsForRoom: 'memory' }) }))).toBe(
      'Waits for room on this Mac · the Mac’s memory is full'
    )
    expect(checkingLine(task({ status: 'stuck', check: check({}) }))).toBeNull()
    expect(checkingLine(task({ step: 'building' }))).toBeNull()
  })
})

describe('stuckText', () => {
  it('names the failed rounds when they ran out, and says to look otherwise', () => {
    expect(stuckText(task({ status: 'stuck', check: check({ failedRounds: 3 }) }))).toBe(
      t('orchestrator.stuck.rounds', { count: 3 })
    )
    expect(stuckText(task({ status: 'stuck', step: 'building' }))).toBe(
      t('orchestrator.stuck.other')
    )
  })

  it('says why the task is stuck when that is known', () => {
    const stuckReason = 'Grok could not start: grok not found on PATH'
    expect(stuckText(task({ status: 'stuck', step: 'building', stuckReason }))).toBe(stuckReason)
  })

  it('names why a pull request stopped, or its rounds when they ran out', () => {
    const stopped = (stop: TaskPull['stop']): string =>
      stuckText(task({ status: 'stuck', check: check({ phase: 'pull' }), pull: { ...pull, stop } }))
    expect(stopped({ reason: 'review' })).toBe(
      'Pull request #7 waits for a person to review it on GitHub.'
    )
    expect(stopped({ reason: 'failed', detail: 'HTTP 502' })).toBe(
      'Pull request #7 could not go on: HTTP 502'
    )
    expect(
      stuckText(task({ status: 'stuck', check: check({ phase: 'pull', failedRounds: 3 }), pull }))
    ).toBe('Pull request #7 still could not merge after 3 rounds of fixes.')
  })
})

describe('offersTestsGoal', () => {
  it('offers the goal while a task waits untested, until the goal is there', () => {
    const state = newOrchestrator('p', [])
    state.tasks.push(task({ step: 'ready', status: 'idle' }))
    expect(offersTestsGoal(state)).toBe(false)
    state.tasks.push(task({ id: 'u', step: 'ready', status: 'idle', untested: true }))
    expect(offersTestsGoal(state)).toBe(true)
    state.goals.push({
      id: 'g2',
      text: testsGoalText(),
      source: { kind: 'words' },
      urgent: false,
      addedAt: '2026-11-16T09:00:00.000Z',
      plan: { state: 'planning', plannerSessionId: null }
    })
    expect(offersTestsGoal(state)).toBe(false)
  })
})

describe('taskRounds', () => {
  it.each([
    { item: workItem(), summary: 'checking' },
    { item: workItem({ state: 'building' }), summary: 'waiting' },
    { item: doneItem(), summary: 'no remarks' }
  ])('summarizes a round as $summary from its rows', ({ item, summary }) => {
    expect(taskRounds(task(), workOf([item]), evidenceOf(), undefined, undefined)[0].summary).toBe(
      `Round 1 · ${summary}`
    )
  })

  it('shows a check no report came for as silent, not running', () => {
    const silent = evidenceOf({ status: 'idle' }, { now: LAST_ACTIVE_AT + 20 * 60_000 })
    expect(taskRounds(task(), workOf([workItem()]), silent)[0].lines[2]).toMatchObject({
      glyph: 'warning',
      text: 'no report for 20 min'
    })
    expect(taskRounds(task(), workOf([workItem()]), null)[0].lines[2].glyph).toBe('idle')
  })

  it('keeps the empty placeholder round summary', () => {
    expect(taskRounds(task(), undefined, evidenceOf(), undefined, undefined)[0].summary).toBe(
      'Round 1 · no remarks'
    )
    expect(taskRounds(task(), workOf([]), evidenceOf(), undefined, undefined)[0].summary).toBe(
      'Round 1 · no remarks'
    )
  })

  const reported: WorkChecks = {
    W1: [
      {
        skill: 'alpha',
        remarks: [
          {
            id: 'F1',
            text: 'Twice',
            important: false,
            outside: false,
            outcome: 'fixed',
            dismissed: false
          },
          {
            id: 'F2',
            text: 'Name',
            important: false,
            outside: false,
            outcome: 'declined',
            reason: 'Fine',
            dismissed: false
          }
        ]
      }
    ]
  }

  it('lists every check with its remarks, the fixes, then the tests', () => {
    const work = workOf([
      doneItem({
        steps: [
          { skill: 'alpha', status: 'passed', findings: 2 },
          { skill: 'beta', status: 'passed', findings: 0 }
        ],
        fixes: 'passed'
      })
    ])
    const ready = task({ step: 'ready', status: 'idle' })
    expect(latestRound(ready, work, reported)).toEqual([
      { name: 'alpha', glyph: 'done', text: '2 remarks · 1 fixed · 1 declined' },
      { name: 'beta', glyph: 'done', text: 'no remarks' },
      { name: 'Fixes', glyph: 'done', text: 'done' },
      { name: 'Tests', glyph: 'done', text: 'passed' }
    ])
  })

  it('shows the running check and the tests waiting after it', () => {
    const checking = task({
      step: 'checking',
      check: { phase: 'checks', failedRounds: 0, extraRounds: 0 }
    })
    expect(latestRound(checking, workOf([workItem()]), undefined)).toEqual([
      { name: 'alpha', glyph: 'done', text: 'no remarks' },
      { name: 'beta', glyph: 'done', text: 'no remarks' },
      { name: 'gamma', glyph: 'running', text: 'running…' },
      { name: 'Fixes', glyph: 'idle', text: 'after the checks' },
      { name: 'Tests', glyph: 'idle', text: 'after the checks' }
    ])
  })

  const testsOnly = (
    status: WorkItem['steps'][number]['status'],
    findings: number,
    patch: Partial<WorkItem> = {}
  ): WorkItem => doneItem({ steps: [{ skill: TESTS_ONLY_STEP, status, findings }], ...patch })

  it('names a tests-only check and says what it checked', () => {
    const ready = task({ step: 'ready', status: 'idle' })
    expect(latestRound(ready, workOf([testsOnly('passed', 0)]), undefined)[0]).toEqual({
      name: 'Tests only',
      glyph: 'done',
      text: 'checked that the tests still check the same'
    })
  })

  it('shows the remarks of a tests-only check and its fixes like any round', () => {
    const ready = task({ step: 'ready', status: 'idle' })
    const round = taskRounds(
      ready,
      workOf([testsOnly('passed', 2, { fixes: 'passed' })]),
      evidenceOf(),
      { W1: [{ ...reported.W1[0], skill: TESTS_ONLY_STEP }] },
      undefined
    )[0]
    expect(round.summary).toBe('Round 1 · 2 remarks · 1 fixed · 1 declined')
    expect(round.lines.slice(0, 2)).toEqual([
      {
        name: 'Tests only',
        glyph: 'done',
        text: 'checked that the tests still check the same · 2 remarks · 1 fixed · 1 declined'
      },
      { name: 'Fixes', glyph: 'done', text: 'done' }
    ])
  })

  it.each([
    { state: 'checking' as const, glyph: 'running', text: 'running…' },
    { state: 'building' as const, glyph: 'idle', text: 'waiting' }
  ])('shows a tests-only check $text while its item is $state', ({ state, glyph, text }) => {
    const checking = task({ check: check({ phase: 'checks' }) })
    expect(
      latestRound(checking, workOf([testsOnly('waiting', 0, { state })]), undefined)[0]
    ).toEqual({ name: 'Tests only', glyph, text })
  })

  it('follows the rounds of the tests', () => {
    const tests = (patch: Partial<OrchestratorTask>): unknown =>
      latestRound(task({ step: 'checking', ...patch }), undefined, undefined)
    expect(tests({ check: { phase: 'tests', failedRounds: 0, extraRounds: 0 } })).toEqual([
      { name: 'Tests', glyph: 'running', text: 'running' }
    ])
    expect(tests({ check: { phase: 'tests', failedRounds: 1, extraRounds: 0 } })).toEqual([
      { name: 'Tests', glyph: 'running', text: 'running · round 2' }
    ])
    expect(tests({ check: { phase: 'fixing', failedRounds: 2, extraRounds: 0 } })).toEqual([
      { name: 'Tests', glyph: 'running', text: 'round 2 failed · being fixed' }
    ])
    expect(
      tests({ status: 'stuck', check: { phase: 'tests', failedRounds: 3, extraRounds: 0 } })
    ).toEqual([{ name: 'Tests', glyph: 'error', text: 'failed 3 times in a row' }])
    expect(
      latestRound(task({ step: 'ready', status: 'idle', untested: true }), undefined, undefined)
    ).toEqual([{ name: 'Tests', glyph: 'idle', text: 'this project has no tests' }])
  })

  describe('while its tests run', () => {
    const stage = (patch: Partial<LiveStage> = {}): LiveStage => ({
      name: 'tests',
      kind: 'tests',
      status: 'running',
      elapsedMs: 240_000,
      counts: { passed: 312, failed: 0, total: null },
      mode: 'counts',
      percent: 92,
      leftMs: 20_000,
      total: 340,
      totalApprox: true,
      ...patch
    })
    const live = (patch: Partial<LiveTestRun> = {}): LiveTestRun => ({
      mode: 'counts',
      percent: 92,
      leftMs: 20_000,
      stages: [stage()],
      failedTests: [],
      ...patch
    })
    const testsLine = (
      run: LiveTestRun,
      failedRounds = 0
    ): CheckRound['lines'][number] | undefined =>
      latestRound(task({ check: check({ failedRounds }) }), undefined, undefined, run)[0]

    it('shows how many passed of the total, the percentage and the time left', () => {
      expect(testsLine(live())).toEqual({
        name: 'Tests',
        glyph: 'running',
        text: '312 of ~340 passed · 92% · ~20s left'
      })
    })

    it('names the tests failed so far, with the round once one failed', () => {
      const run = live({
        stages: [stage({ counts: { passed: 312, failed: 1, total: 340 }, totalApprox: false })],
        failedTests: ['tests/board.test.ts > board > reads a number']
      })
      expect(testsLine(run, 1)).toEqual({
        name: 'Tests',
        glyph: 'running',
        text: 'round 2: 312 of 340 passed · 1 failed · 92% · ~20s left',
        failedTests: ['tests/board.test.ts > board > reads a number']
      })
    })

    it('names a stage it cannot count, and says about how far it is by the last run', () => {
      const run = live({
        mode: 'time',
        percent: 40,
        leftMs: 90_000,
        stages: [
          stage({ name: 'typecheck', kind: 'build', counts: null, total: null }),
          stage({ status: 'waiting', counts: null })
        ]
      })
      expect(testsLine(run)?.text).toBe('Typecheck · about 40% · ~2m left')
    })

    it('tells the time so far on a first run, with nothing to measure against', () => {
      const run = live({
        mode: 'first-run',
        percent: null,
        leftMs: null,
        stages: [
          stage({
            elapsedMs: 65_000,
            counts: { passed: 40, failed: 0, total: null },
            total: null,
            mode: 'first-run'
          })
        ]
      })
      expect(testsLine(run)?.text).toBe('40 passed · 1m 05s so far')
    })

    it('says running until a stage started', () => {
      expect(testsLine(live({ stages: [stage({ status: 'waiting' })] }))?.text).toBe('running')
    })

    it('says it waits for room, with the reason, instead of running', () => {
      const tests = (
        patch: Partial<TaskCheck>,
        run?: LiveTestRun
      ): CheckRound['lines'][number] | undefined =>
        latestRound(task({ check: check(patch) }), undefined, undefined, run)[0]
      expect(tests({ waitsForRoom: 'load' })).toMatchObject({
        glyph: 'idle',
        text: 'waiting for room · the Mac is busy'
      })
      expect(tests({ waitsForRoom: 'memory' }, live())).toMatchObject({
        glyph: 'idle',
        text: 'waiting for room · the Mac’s memory is full'
      })
    })
  })

  it('says how many tests a failed round failed and names them', () => {
    const fixing = (failure: RoundFailure): CheckRound['lines'][number] | undefined =>
      latestRound(
        task({ check: check({ phase: 'fixing', failedRounds: 1, fixingTests: true, failure }) }),
        undefined,
        undefined
      )[0]
    expect(
      fixing({ failed: 1, total: 128, tests: ['tests/board.test.ts > board > reads a number'] })
    ).toEqual({
      name: 'Tests',
      glyph: 'running',
      text: 'round 1: 1 of 128 failed · being fixed',
      note: 'After a test fix only the tests run again.',
      failedTests: ['tests/board.test.ts > board > reads a number']
    })
    // A tool that never named its total.
    expect(fixing({ failed: 25, total: null, tests: [] })?.text).toBe(
      'round 1: 25 failed · being fixed'
    )
    // A typecheck counts and names no test.
    expect(fixing({ failed: 0, total: null, tests: [] })).toEqual({
      name: 'Tests',
      glyph: 'running',
      text: 'round 1 failed · being fixed',
      note: 'After a test fix only the tests run again.'
    })
  })

  it('names the first tests a task got stuck on, and how many more failed', () => {
    const tests = ['a', 'b', 'c', 'd', 'e']
    const stuck = task({
      status: 'stuck',
      check: check({ failedRounds: 3, failure: { failed: 7, total: 9, tests } })
    })
    expect(latestRound(stuck, undefined, undefined)[0]).toEqual({
      name: 'Tests',
      glyph: 'error',
      text: 'failed 3 times in a row',
      failedTests: ['a', 'b', 'c', 'and 4 more']
    })
  })

  it('adds GitHub checks once the task has a pull request, until it merged', () => {
    const github = (patch: Partial<OrchestratorTask>): unknown =>
      latestRound(task({ step: 'checking', pull, ...patch }), undefined, undefined).at(-1)
    const round = (phase: 'pull' | 'fixing'): OrchestratorTask['check'] => ({
      phase,
      failedRounds: 1,
      extraRounds: 0
    })
    expect(github({ check: round('pull') })).toEqual({
      name: 'GitHub checks',
      glyph: 'running',
      text: 'running'
    })
    expect(github({ check: round('fixing') })).toEqual({
      name: 'GitHub checks',
      glyph: 'idle',
      text: 'fixes on the way'
    })
    expect(github({ status: 'stuck', check: round('pull') })).toMatchObject({ glyph: 'error' })
    expect(github({ step: 'merged', status: 'idle' })).toEqual({
      name: 'GitHub checks',
      glyph: 'done',
      text: 'merged'
    })
    expect(
      latestRound(task({ step: 'checking', check: round('pull'), pull }), undefined, undefined)[0]
    ).toEqual({
      name: 'Tests',
      glyph: 'done',
      text: 'passed'
    })
  })
  it('keeps every round of a ready task, the tests and GitHub closing the latest', () => {
    const work = workOf([
      doneItem({ steps: [{ skill: 'alpha', status: 'passed', findings: 2 }], fixes: 'passed' }),
      doneItem({ id: 'W2', steps: [{ skill: 'alpha', status: 'passed', findings: 1 }] })
    ])
    expect(
      taskRounds(
        task({ step: 'ready', status: 'idle', pull }),
        work,
        evidenceOf(),
        reported,
        undefined
      )
    ).toEqual([
      {
        lines: [
          { name: 'alpha', glyph: 'done', text: '2 remarks · 1 fixed · 1 declined' },
          { name: 'Fixes', glyph: 'done', text: 'done' }
        ],
        summary: 'Round 1 · 2 remarks · 1 fixed · 1 declined'
      },
      {
        lines: [
          { name: 'alpha', glyph: 'done', text: '1 remark' },
          { name: 'Tests', glyph: 'done', text: 'passed' },
          { name: 'GitHub checks', glyph: 'idle', text: 'fixes on the way' }
        ],
        summary: 'Round 2 · 1 remark'
      }
    ])
  })

  it('shows a re-check of fixes as one row in the round it re-checked, the tests after it', () => {
    const recheck: WorkItem['recheck'] = {
      commit: 'c',
      remarks: [
        { id: 'F1', where: 'a.ts', finding: 'Twice', severity: 'minor' },
        { id: 'F2', where: 'b.ts', finding: 'Name', severity: 'minor' }
      ]
    }
    const work = workOf([
      doneItem({ steps: [{ skill: 'alpha', status: 'passed', findings: 2 }], fixes: 'passed' }),
      doneItem({
        id: 'W2',
        steps: [{ skill: 'lean-review', status: 'passed', findings: 1 }],
        fixes: 'passed',
        recheck
      })
    ])
    const checks: WorkChecks = {
      ...reported,
      W2: [
        {
          skill: 'lean-review',
          confirmed: 2,
          remarks: [{ ...reported.W1[0].remarks[0], id: 'F3' }]
        }
      ]
    }
    const fixing = task({ check: check({ phase: 'fixing', failedRounds: 1, fixingTests: true }) })
    expect(taskRounds(fixing, work, evidenceOf(), checks, undefined)).toEqual([
      {
        lines: [
          { name: 'alpha', glyph: 'done', text: '2 remarks · 1 fixed · 1 declined' },
          { name: 'Fixes', glyph: 'done', text: 'done' },
          {
            name: 'Re-check of fixes',
            glyph: 'done',
            text: 'only the changes · 2 of 2 confirmed · 1 new remark, fixed'
          },
          {
            name: 'Tests',
            glyph: 'running',
            text: 'round 1 failed · being fixed',
            note: 'After a test fix only the tests run again.'
          }
        ],
        summary: 'Round 1 · 2 remarks · 1 fixed · 1 declined'
      }
    ])
    const running = workOf([work.items[0], { ...work.items[1], state: 'checking', fixes: 'none' }])
    running.items[1].steps = [{ skill: 'lean-review', status: 'waiting', findings: 0 }]
    expect(latestRound(task({ check: check({ phase: 'checks' }) }), running, reported)[2]).toEqual({
      name: 'Re-check of fixes',
      glyph: 'running',
      text: 'running…'
    })
  })

  it('says only what a re-check reported, and when it stopped', () => {
    const recheckItem = doneItem({
      id: 'W2',
      steps: [{ skill: 'alpha', status: 'passed', findings: 0 }],
      recheck: { commit: 'c', remarks: [] }
    })
    const line = (item: WorkItem): unknown =>
      latestRound(task({ step: 'ready', status: 'idle' }), workOf([doneItem(), item]), {
        W2: [{ skill: 'alpha', remarks: [] }]
      }).at(-2)
    expect(line(recheckItem)).toEqual({
      name: 'Re-check of fixes',
      glyph: 'done',
      text: 'only the changes · no new remarks'
    })
    expect(line({ ...recheckItem, state: 'stuck' })).toEqual({
      name: 'Re-check of fixes',
      glyph: 'error',
      text: 'stopped'
    })
  })

  it('leaves out an item opened to fix failed tests, which no check ran on', () => {
    const fixItem = workItem({
      id: 'W2',
      steps: [{ skill: 'alpha', status: 'waiting', findings: 0 }]
    })
    const fixing = task({ check: check({ phase: 'fixing', failedRounds: 1, fixingTests: true }) })
    expect(
      taskRounds(fixing, workOf([doneItem(), fixItem]), evidenceOf(), undefined, undefined)
    ).toHaveLength(1)
    const after = task({ check: check({ failedRounds: 1 }) })
    expect(
      taskRounds(
        after,
        workOf([doneItem(), { ...fixItem, state: 'done' }]),
        evidenceOf(),
        undefined,
        undefined
      )
    ).toHaveLength(1)
  })

  it('keeps an item the author closed before any check reported as a round', () => {
    const closed = workItem({
      id: 'W2',
      state: 'done',
      closed: true,
      steps: [{ skill: 'alpha', status: 'waiting', findings: 0 }]
    })
    expect(
      taskRounds(task(), workOf([doneItem(), closed]), evidenceOf(), undefined, undefined)
    ).toHaveLength(2)
  })
})

describe('automatic tries on a card', () => {
  const NOW = new Date('2026-12-11T14:00:00')
  const stuckOn = (
    kind: 'tests-failed' | 'limit' | 'needs-author',
    patch: Partial<OrchestratorTask> = {}
  ): OrchestratorTask => task({ status: 'stuck', stop: { kind, at: NOW.toISOString() }, ...patch })

  it('says what a stuck task waits for, and nothing when it waits for the author', () => {
    expect(stuckAutoTryLines(stuckOn('tests-failed'), NOW)).toEqual([
      t('orchestrator.stuck.autoNext.mainMoves')
    ])
    expect(stuckAutoTryLines(stuckOn('limit'), NOW)).toEqual([
      t('orchestrator.stuck.autoNext.at', { time: '14:30' })
    ])
    expect(stuckAutoTryLines(stuckOn('needs-author'), NOW)).toEqual([])
  })

  it('says it tries any moment once its wait is over', () => {
    expect(stuckAutoTryLines(stuckOn('limit'), new Date('2026-12-11T14:31:00'))).toEqual([
      t('orchestrator.stuck.autoNext.now')
    ])
  })

  it('counts the last try, and stops promising another once the tries are used', () => {
    const lastAutoTry = { cause: 'main-moved', at: '2026-12-11T13:00:00Z' } as const
    expect(lastAutoTryLine(task({ autoTries: 1, lastAutoTry }))).toBe(
      'Tried again by itself after main moved on (1 of 2)'
    )
    expect(lastAutoTryLine(task())).toBeNull()
    expect(stuckAutoTryLines(stuckOn('tests-failed', { autoTries: 2, lastAutoTry }), NOW)).toEqual([
      'Tried again by itself after main moved on (2 of 2)'
    ])
  })
})
