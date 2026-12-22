import { CODEX_RUN, FABLE_RUN, OPUS_RUN } from '../../src/shared/orchestrator/builders'
import { expect, it } from 'vitest'
import { reduceOrchestrator } from '../../src/shared/orchestrator/reducer'
import { eventLines } from '../../src/renderer/src/orchestrator-lines'
import { t } from '../../src/renderer/src/strings/t'
import {
  newOrchestrator,
  type OrchestratorEvent,
  type OrchestratorState,
  type TaskMerge,
  type TaskPull
} from '../../src/shared/orchestrator/state'
import { READY_BRANCH } from '../../src/shared/orchestrator/landing'
import { TASK_PLAN } from '../fixtures/orchestrator'
import { sentOf } from '../fixtures/pull-request'

const NOW = new Date('2026-11-16T15:00:00')
const AT = '2026-11-16T09:00:00.000Z'
const LATER = '2026-11-16T09:30:00.000Z'

function orchestrator(log: OrchestratorEvent[]): OrchestratorState {
  return {
    ...newOrchestrator('p', []),
    tasks: [
      {
        id: 't1',
        goalId: 'g1',
        title: 'Dark mode for charts',
        dependsOn: [],
        molyTaskId: 'm1',
        step: 'merged',
        status: 'idle',
        waitsUntil: null,
        ...TASK_PLAN
      }
    ],
    log
  }
}

const texts = (log: OrchestratorEvent[]): string[] =>
  eventLines(orchestrator(log), NOW).map(({ text }) => text.replaceAll('\u00a0', ' '))

it('tells a goal picked up, each task planned, built, checked and finished', () => {
  expect(
    texts([
      { type: 'session-opened', sessionId: 's', at: AT },
      {
        type: 'goal-added',
        at: AT,
        goal: {
          id: 'g1',
          text: 'Dark mode',
          urgent: false,
          source: {
            kind: 'ticket',
            ticket: { provider: 'linear', id: 'ENG-312', title: 'Dark mode', url: 'u' }
          }
        }
      },
      {
        type: 'tasks-planned',
        at: AT,
        goalId: 'g1',
        tasks: [
          { id: 't1', title: 'Dark mode for charts', dependsOn: [], ...TASK_PLAN },
          { id: 't2', title: 'Dark mode for tables', dependsOn: ['t1'], ...TASK_PLAN }
        ]
      },
      { type: 'task-started', taskId: 't1', molyTaskId: 'm1', at: AT },
      { type: 'task-step-reached', taskId: 't1', step: 'checking', at: AT },
      { type: 'task-step-reached', taskId: 't1', step: 'ready', at: AT },
      { type: 'task-step-reached', taskId: 't1', step: 'merged', at: AT }
    ])
  ).toEqual([
    'Picked up ENG-312: Dark mode',
    'Planned Dark mode for charts',
    'Planned Dark mode for tables',
    'Started building Dark mode for charts',
    'Dark mode for charts is built, checks are running',
    'Dark mode for charts is ready',
    'Dark mode for charts is added to the project'
  ])
})

it('tells a task that needed no code change as done, not where it landed', () => {
  expect(
    texts([{ type: 'task-step-reached', taskId: 't1', step: 'merged', noChange: true, at: AT }])
  ).toEqual(['Dark mode for charts is done · no code change needed'])
})

it('tells a goal taken from the backlog by its first line, and not a goal given in words', () => {
  const goal = (
    source: { kind: 'words' } | { kind: 'backlog'; itemId: string }
  ): OrchestratorEvent => ({
    type: 'goal-added' as const,
    at: AT,
    goal: { id: 'g', text: 'Search inside a chat\nWith ⌘F', urgent: false, source }
  })
  expect(texts([goal({ kind: 'words' }), goal({ kind: 'backlog', itemId: 'i' })])).toEqual([
    'Took Search inside a chat from the backlog'
  ])
})

it('tells a goal from a session by the title the session had, with a link to it', () => {
  const source = { kind: 'session', sessionId: 's1', sessionTitle: 'Chat search' } as const
  const lines = eventLines(
    orchestrator([
      {
        type: 'goal-added',
        at: AT,
        goal: { id: 'g', text: 'Search inside a chat\n\nWith ⌘F', urgent: false, source }
      }
    ]),
    NOW
  )
  expect(lines).toMatchObject([{ text: 'From Chat search: Search inside a chat', sessionId: 's1' }])
})

it('tells the retired backlog once: the switched mode, and the items to hand over by hand', () => {
  expect(
    texts([
      {
        type: 'backlog-retired',
        at: AT,
        items: [
          { title: 'Search', details: 'With ⌘F' },
          { title: 'Export', details: '' }
        ],
        modeSwitched: true
      }
    ])
  ).toEqual([
    'The backlog is gone. This project now takes work from only what you give it.',
    'The backlog is gone. 2 items were not marked ready; give them to the orchestrator when you want them done:\nSearch\nWith ⌘F\n\nExport'
  ])
})

it('tells a plan waiting for Approve and a goal that could not be planned, by the goal', () => {
  const planned = { id: 't1', title: 'Dark mode for charts', dependsOn: [], ...TASK_PLAN }
  const state: OrchestratorState = {
    ...orchestrator([
      { type: 'plan-proposed', goalId: 'g1', tasks: [planned], at: AT },
      { type: 'plan-proposed', goalId: 'g1', tasks: [planned, { ...planned, id: 't2' }], at: AT },
      { type: 'plan-failed', goalId: 'g1', reason: 'stopped', at: AT }
    ]),
    goals: [
      {
        id: 'g1',
        text: 'Dark mode\nEverywhere',
        source: { kind: 'words' },
        urgent: false,
        addedAt: AT,
        plan: { state: 'failed', reason: 'stopped' }
      }
    ]
  }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'The plan for Dark mode is ready: 1 task waits for your Approve',
    'The plan for Dark mode is ready: 2 tasks wait for your Approve',
    'Could not plan Dark mode'
  ])
})

it('tells checks, a retry and a dependency that was added to the project', () => {
  expect(
    texts([
      { type: 'task-checking', taskId: 't1', phase: 'checks', at: AT },
      { type: 'task-retried', taskId: 't1', at: AT },
      { type: 'task-updated-from-main', taskId: 't1', dependencyId: 't1', conflict: false, at: AT },
      { type: 'task-updated-from-main', taskId: 't1', dependencyId: 't1', conflict: true, at: AT }
    ])
  ).toEqual([
    'Dark mode for charts is built, checks are running',
    'Dark mode for charts tries once more',
    'Dark mode for charts is added to the project, so Dark mode for charts took it in and runs its tests again',
    'Dark mode for charts is added to the project and conflicts with Dark mode for charts, so its builder merges it in'
  ])
})

it('tells each automatic try on its own line', () => {
  expect(
    texts([
      { type: 'task-stuck', kind: 'tests-failed', taskId: 't1', at: AT },
      { type: 'task-auto-retried', taskId: 't1', cause: 'main-moved', at: AT },
      { type: 'task-stuck', kind: 'limit', taskId: 't1', at: AT },
      { type: 'task-auto-retried', taskId: 't1', cause: 'waited', at: LATER }
    ]).filter((text) => text.includes('by itself'))
  ).toEqual([
    'Dark mode for charts tries again by itself after main moved on',
    'Dark mode for charts tries again by itself after a wait'
  ])
})

it('tells stops, waits, put aside and what a restart corrected', () => {
  expect(
    texts([
      { type: 'task-stuck', kind: 'other', taskId: 't1', at: AT },
      {
        type: 'task-stuck',
        kind: 'other',
        taskId: 't1',
        reason: 'Grok could not start: no account',
        at: AT
      },
      { type: 'task-waits', taskId: 't1', until: '2026-11-16T16:30:00', at: AT },
      { type: 'task-put-aside', taskId: 't1', at: AT },
      { type: 'task-resumed', taskId: 't1', at: AT },
      { type: 'task-found-merged', taskId: 't1', at: AT },
      { type: 'task-found-lost', taskId: 't1', missing: 'branch', at: AT },
      { type: 'task-found-builder-stopped', taskId: 't1', at: AT },
      { type: 'task-found-tests-stopped', taskId: 't1', at: AT },
      { type: 'task-found-checks-stopped', taskId: 't1', at: AT },
      { type: 'repo-initialized', at: AT },
      { type: 'settings-changed', settings: { tasksAtOnce: 2 }, at: AT }
    ])
  ).toEqual([
    'Dark mode for charts is stuck',
    'Dark mode for charts is stuck: Grok could not start: no account',
    'Dark mode for charts waits, continues at 16:30',
    'Dark mode for charts was put aside',
    'Dark mode for charts carries on',
    'Dark mode for charts: already in the project',
    'Dark mode for charts: the branch is gone, so the task is stuck',
    'Dark mode for charts: the builder had stopped, so it carries on',
    'Dark mode for charts: the tests had stopped, so they run again',
    'Dark mode for charts: its checks had stopped, so they start again',
    'The project folder was not a git repository, so Moly ran git init in it'
  ])
})

it("tells a builder's question, the author's answer and a suggestion taken when nobody answered", () => {
  const asked = (id: string): OrchestratorEvent => ({
    type: 'question-asked',
    at: AT,
    question: {
      id,
      taskId: 't1',
      text: 'Include the tool calls?',
      options: ['No', 'Yes'],
      suggested: 'No'
    }
  })
  const state: OrchestratorState = {
    ...orchestrator([
      asked('q1'),
      { type: 'question-answered', at: AT, questionId: 'q1', answer: 'Yes', by: 'author' },
      asked('q2'),
      { type: 'question-answered', at: LATER, questionId: 'q2', answer: 'No', by: 'timeout' }
    ]),
    questions: ['q1', 'q2'].map((id) => ({
      id,
      taskId: 't1',
      text: 'Include the tool calls?',
      options: ['No', 'Yes'],
      suggested: 'No',
      askedAt: AT,
      answer: null
    }))
  }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'Dark mode for charts asks you: Include the tool calls?',
    'You answered Dark mode for charts: Yes',
    'Dark mode for charts asks you: Include the tool calls?',
    'Nobody answered Dark mode for charts in time, so it went with its suggestion: No'
  ])
})

it('tells a plan check, its remarks, a plan held for the author and what waits for the author', () => {
  const planned = { id: 't1', title: 'Dark mode for charts', dependsOn: [], ...TASK_PLAN }
  const state: OrchestratorState = {
    ...orchestrator([
      { type: 'plan-checking', goalId: 'g1', tasks: [planned], priorItem: null, at: AT },
      { type: 'plan-check-failed', goalId: 'g1', at: AT },
      { type: 'plan-held', goalId: 'g1', why: 'check-failed', at: AT },
      { type: 'plan-held', goalId: 'g1', why: 'author', at: AT },
      {
        type: 'stop-raised',
        stop: {
          id: 's1',
          taskId: 't1',
          about: 'plan',
          reason: 'secrets',
          text: 'This plan touches secrets (.env).'
        },
        at: AT
      },
      { type: 'stop-resolved', stopId: 's1', approved: true, at: AT },
      { type: 'stop-resolved', stopId: 's1', approved: false, at: AT }
    ]),
    goals: [
      {
        id: 'g1',
        text: 'Dark mode',
        source: { kind: 'words' },
        urgent: false,
        addedAt: AT,
        plan: { state: 'planned' }
      }
    ],
    stops: [
      {
        id: 's1',
        taskId: 't1',
        about: 'plan',
        reason: 'secrets',
        text: 'This plan touches secrets (.env).',
        raisedAt: AT,
        resolution: { approved: true, at: AT }
      }
    ]
  }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'A second agent checks the plan for Dark mode',
    'The plan check for Dark mode found remarks; the planner fixes them',
    'The plan for Dark mode failed its check again and waits for you',
    'You held the plan for Dark mode',
    'Waits for you: Dark mode for charts: This plan touches secrets (.env).',
    'You approved Dark mode for charts',
    'You kept Dark mode for charts back'
  ])
})

it('keeps each line known by its event, at the time the event happened', () => {
  const lines = eventLines(
    orchestrator([
      { type: 'task-step-reached', taskId: 't1', step: 'checking', at: AT },
      { type: 'task-step-reached', taskId: 't1', step: 'ready', at: AT }
    ]),
    NOW
  )
  expect(lines.map(({ at }) => at)).toEqual([AT, AT])
  expect(new Set(lines.map(({ id }) => id)).size).toBe(2)
})

it('tells who merged a task, a merge that conflicted and an undo, and offers Undo on the merge still in place', () => {
  const merge = (commit: string, by: 'author' | 'autopilot'): TaskMerge => ({
    branch: 'dark-mode',
    target: 'main',
    before: 'b',
    commit,
    tip: 't',
    by
  })
  const state = orchestrator([
    { type: 'task-merge-conflict', taskId: 't1', target: 'main', at: AT },
    {
      type: 'task-step-reached',
      taskId: 't1',
      step: 'merged',
      merge: merge('c1', 'autopilot'),
      at: AT
    },
    {
      type: 'merge-undone',
      taskId: 't1',
      how: 'restore',
      branch: 'dark-mode',
      target: 'main',
      at: AT
    },
    {
      type: 'task-step-reached',
      taskId: 't1',
      step: 'merged',
      merge: merge('c2', 'author'),
      at: LATER
    }
  ])
  state.tasks[0].merge = merge('c2', 'author')
  const lines = eventLines(state, NOW)
  expect(lines.map(({ text }) => text)).toEqual([
    t('orchestrator.line.mergeConflict', { title: 'Dark mode for charts', target: 'main' }),
    t('orchestrator.line.mergedOnItsOwn', {
      title: 'Dark mode for charts',
      where: t('orchestrator.landed.main')
    }),
    t('orchestrator.line.undone.restore', {
      title: 'Dark mode for charts',
      target: 'main',
      branch: 'dark-mode'
    }),
    t('orchestrator.line.accepted', {
      title: 'Dark mode for charts',
      where: t('orchestrator.landed.main')
    })
  ])
  expect(lines.map(({ undoMerge }) => undoMerge)).toEqual([
    undefined,
    undefined,
    undefined,
    { projectId: 'p', taskId: 't1' }
  ])
  expect(new Set(lines.map(({ id }) => id)).size).toBe(4)
})

it('tells work that went into the ready-to-send branch as ready to send to GitHub, for the task and what was built on it', () => {
  const merge: TaskMerge = {
    branch: 'dark-mode',
    target: READY_BRANCH,
    before: 'b',
    commit: 'c1',
    tip: 't',
    by: 'author'
  }
  const state = orchestrator([
    { type: 'task-step-reached', taskId: 't1', step: 'merged', merge, at: AT },
    { type: 'task-updated-from-main', taskId: 't1', dependencyId: 't1', conflict: false, at: AT }
  ])
  state.tasks[0].merge = merge
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'You accepted Dark mode for charts · it is ready to send to GitHub',
    'Dark mode for charts is ready to send to GitHub, so Dark mode for charts took it in and runs its tests again'
  ])
})

it('tells a sent pull request: checks passed, a fix and who makes it, one Moly cannot trace, and its merge on GitHub', () => {
  const state = orchestrator([
    { type: 'group-checks-passed', number: 7, at: AT },
    { type: 'group-failed', number: 7, fixes: ['checks'], remarks: 0, forTask: 't1', at: AT },
    { type: 'group-pushed', number: 7, head: 'h', at: AT },
    { type: 'group-failed', number: 7, fixes: ['conflict'], remarks: 0, forTask: null, at: LATER },
    { type: 'group-merged', number: 7, inProject: true, at: LATER }
  ])
  state.sent = [sentOf({ taskIds: ['t1'], merged: true })]
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    t('orchestrator.line.sentPassed', { number: 7 }),
    'Pull request #7 has failed GitHub checks, so the builder of Dark mode for charts fixes it',
    t('orchestrator.line.sentPushed', { number: 7 }),
    t('orchestrator.line.sentUnclear', { number: 7, problems: 'a conflict with newer commits' }),
    'Pull request #7 merged on GitHub: Dark mode for charts is on GitHub and in your project'
  ])
})

it('tells a pull request opened, its fixes, what stopped it and who it merged for, with no Undo on it', () => {
  const pull = (by: TaskPull['by']): TaskPull => ({
    number: 7,
    url: 'https://github.com/acme/shop/pull/7',
    target: 'main',
    head: 'h',
    pushedAt: AT,
    remarks: 0,
    by
  })
  const title = 'Dark mode for charts'
  const lines = eventLines(
    orchestrator([
      { type: 'task-pull-opened', taskId: 't1', pull: pull('author'), at: AT },
      { type: 'task-pull-failed', taskId: 't1', fixes: ['checks', 'remarks'], remarks: 2, at: AT },
      { type: 'task-pull-pushed', taskId: 't1', head: 'h2', at: AT },
      { type: 'task-pull-stopped', taskId: 't1', number: 7, reason: 'review', at: AT },
      {
        type: 'task-pull-stopped',
        taskId: 't1',
        number: 7,
        reason: 'failed',
        detail: 'gh failed: offline',
        at: LATER
      },
      { type: 'task-step-reached', taskId: 't1', step: 'merged', pull: pull('author'), at: LATER },
      {
        type: 'task-step-reached',
        taskId: 't1',
        step: 'merged',
        pull: pull('autopilot'),
        at: NOW.toISOString()
      }
    ]),
    NOW
  )
  expect(lines.map(({ text }) => text)).toEqual([
    t('orchestrator.line.pullOpened', { title, number: 7 }),
    t('orchestrator.line.pullFailed', {
      title,
      problems: `${t('orchestrator.line.pullProblem.checks')} and ${t('orchestrator.line.pullProblem.remarks')}`
    }),
    t('orchestrator.line.pullPushed', { title }),
    t('orchestrator.line.pullStopped.review', { title, number: 7 }),
    t('orchestrator.line.pullStopped.failed', { title, number: 7, detail: 'gh failed: offline' }),
    t('orchestrator.line.acceptedPull', { title, number: 7, where: t('orchestrator.landed.pull') }),
    t('orchestrator.line.mergedOnItsOwnPull', {
      title,
      number: 7,
      where: t('orchestrator.landed.pull')
    })
  ])
  expect(lines.some(({ undoMerge }) => undoMerge)).toBe(false)
})

it('tells that another builder builds a task because the task’s own agent has no free account', () => {
  expect(
    texts([{ type: 'task-builder-switched', taskId: 't1', from: CODEX_RUN, to: OPUS_RUN, at: AT }])
  ).toEqual(['Codex has no free account; Opus builds "Dark mode for charts"'])
})

it('tells that a builder able to run the failed e2e tests builds a task, without a limit as the reason', () => {
  expect(
    texts([
      {
        type: 'task-builder-switched',
        taskId: 't1',
        from: CODEX_RUN,
        to: FABLE_RUN,
        runsE2e: true,
        at: AT
      }
    ])
  ).toEqual(['Fable builds "Dark mode for charts", as it can run the failed e2e tests'])
})

const phase = (p: 'tests' | 'fixing'): OrchestratorEvent => ({
  type: 'task-checking',
  taskId: 't1',
  phase: p,
  at: AT
})
const failed: OrchestratorEvent = { type: 'task-round-failed', taskId: 't1', at: AT }
const ready: OrchestratorEvent = { type: 'task-step-reached', taskId: 't1', step: 'ready', at: AT }

it("tells a task's tests as one line that changes with each round", () => {
  expect(texts([phase('tests')])).toEqual(['Tests on Dark mode for charts: round 1 · running'])
  expect(texts([phase('tests'), failed, phase('fixing')])).toEqual([
    'Tests on Dark mode for charts: round 1 · fixing'
  ])
  expect(texts([phase('tests'), failed, phase('fixing'), phase('tests')])).toEqual([
    'Tests on Dark mode for charts: round 2 · running'
  ])
  expect(
    texts([phase('tests'), failed, phase('fixing'), phase('tests'), failed, phase('fixing')])
  ).toEqual(['Tests on Dark mode for charts: round 2 · fixing'])
  expect(texts([phase('tests'), ready])).toEqual([
    'Tests on Dark mode for charts passed',
    'Dark mode for charts is ready'
  ])
  expect(texts([phase('tests'), failed, phase('fixing'), phase('tests'), ready])).toEqual([
    'Tests on Dark mode for charts passed in round 2',
    'Dark mode for charts is ready'
  ])
})

it('keeps the tests line where it began, among the lines that came after', () => {
  expect(
    texts([
      phase('tests'),
      { type: 'task-put-aside', taskId: 't1', at: AT },
      { ...failed, stuck: true },
      { type: 'task-stuck', kind: 'other', taskId: 't1', at: AT }
    ])
  ).toEqual([
    'Tests on Dark mode for charts failed in round 1',
    'Dark mode for charts was put aside',
    'Dark mode for charts is stuck'
  ])
})

it('tells a task that ran out of rounds as failed, and leaves out tests that never ran to an end', () => {
  expect(texts([phase('tests'), { ...failed, stuck: true }])).toEqual([
    'Tests on Dark mode for charts failed in round 1'
  ])
  expect(
    texts([phase('tests'), { type: 'task-stuck', kind: 'other', taskId: 't1', at: AT }])
  ).toEqual(['Dark mode for charts is stuck'])
})

it('tells no tests for a task that was ready without any, and a new line for tests after a merge of main', () => {
  expect(
    texts([phase('tests'), { ...ready, untested: true }]).filter((text) => text.includes('Tests'))
  ).toEqual([])
  const lines = eventLines(
    orchestrator([
      phase('tests'),
      ready,
      {
        type: 'task-updated-from-main',
        taskId: 't1',
        dependencyId: 't1',
        conflict: false,
        at: LATER
      },
      { ...phase('tests'), at: LATER }
    ]),
    NOW
  )
  expect(
    lines
      .filter(({ text }) => text.startsWith('Tests on'))
      .map(({ text }) => text.replaceAll('\u00a0', ' '))
  ).toEqual([
    'Tests on Dark mode for charts passed',
    'Tests on Dark mode for charts: round 1 · running'
  ])
})

it('tells each stall action in plain words', () => {
  expect(
    texts([
      { type: 'task-stall-moved', taskId: 't1', action: 'remind-remarks', minutes: 20, at: AT },
      { type: 'task-stall-moved', taskId: 't1', action: 'ask-why', minutes: 20, at: LATER },
      { type: 'task-put-aside', taskId: 't1', reason: 'ask-why', at: LATER },
      {
        type: 'queue-stopped',
        waiting: ['Chart legends'],
        stalled: ['Dark mode for charts'],
        at: LATER
      },
      {
        type: 'queue-stopped',
        waiting: ['Chart legends', 'Chart axes'],
        stalled: ['Dark mode for charts'],
        at: AT
      }
    ])
  ).toEqual([
    'Dark mode for charts had stood still for 20 minutes: reminded the builder about its remarks',
    'Dark mode for charts had stood still for 20 minutes: asked the builder what is left and why it stopped',
    'Dark mode for charts was put aside: its builder did not say what is left',
    'Work has stopped: 1 task waits for stalled ones (Dark mode for charts)',
    'Work has stopped: 2 tasks wait for stalled ones (Dark mode for charts)'
  ])
})

it('tells which goal was dropped from the queue and why', () => {
  const goal = (id: string, text: string): OrchestratorEvent => ({
    type: 'goal-added',
    at: AT,
    goal: { id, text, urgent: false, source: { kind: 'words' } }
  })
  const log: OrchestratorEvent[] = [
    goal('g', 'Dark mode'),
    goal('h', 'Search'),
    { type: 'goal-dropped', at: AT, goalId: 'g', reason: 'ticket-closed', detail: 'Done' },
    { type: 'goal-dropped', at: AT, goalId: 'h', reason: 'in-main', detail: 'abc1234' }
  ]
  const state = { ...log.reduce(reduceOrchestrator, newOrchestrator('p', [])), log }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'Dropped Dark mode: its ticket is closed (Done)',
    'Dropped Search: its work is already in main (abc1234)'
  ])
})

it('tells how many leftovers went on their own and why, naming up to three', () => {
  const removed = (reason: 'in-main' | 'ticket-closed', count: number): OrchestratorEvent => ({
    type: 'leftovers-removed',
    at: AT,
    reason,
    tasks: Array.from({ length: count }, (_, index) => ({
      taskId: `t${index}`,
      title: `T${index}`
    }))
  })
  const log = [removed('in-main', 16), removed('ticket-closed', 1)]
  const state = { ...newOrchestrator('p', []), log }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    '16 leftovers removed: their work is already in main (T0, T1, T2 and 13 more)',
    '1 leftover removed: its ticket is closed (T0)'
  ])
})

it('tells a goal planned again and a goal deleted', () => {
  const log: OrchestratorEvent[] = [
    {
      type: 'goal-added',
      at: AT,
      goal: { id: 'g', text: 'Dark mode', urgent: false, source: { kind: 'words' } }
    },
    { type: 'goal-replanned', at: AT, goalId: 'g' },
    { type: 'goal-deleted', at: AT, goalId: 'g', title: 'Dark mode' }
  ]
  const state = { ...log.slice(0, 1).reduce(reduceOrchestrator, newOrchestrator('p', [])), log }
  expect(eventLines(state, NOW).map(({ text }) => text)).toEqual([
    'Planning Dark mode again: its tasks that had not started are gone',
    'Deleted Dark mode: none of its tasks had started'
  ])
})

it('tells an update prepared, and why none was, with the failed step’s last line', () => {
  const commit = 'abcdef0123456789abcdef0123456789abcdef01'
  expect(
    texts([
      { type: 'update-prepared', commit, at: AT },
      { type: 'update-no-green-run', at: AT },
      { type: 'update-not-prepared', commit, reason: 'nothing-to-run', at: AT },
      { type: 'update-not-prepared', commit, reason: 'red-run', at: AT },
      {
        type: 'update-not-prepared',
        commit,
        reason: 'start',
        detail: 'The packaged app did not open its window within 120 seconds',
        at: AT
      }
    ])
  ).toEqual([
    'Update ready: Moly built abcdef0 and checked that it opens',
    'No update prepared: no batch run has passed yet',
    'No update prepared: the last batch run, on abcdef0, had nothing to run',
    'No update prepared: the last batch run, on abcdef0, failed',
    'No update prepared from abcdef0: the packaged app did not open its window',
    'The packaged app did not open its window within 120 seconds'
  ])
})

it('tells an installed update, a rollback with its reason or at the author’s word, and a stuck one', () => {
  const commit = 'abcdef0123456789abcdef0123456789abcdef01'
  expect(
    texts([
      { type: 'update-installed', commit, at: AT },
      { type: 'update-rolled-back', commit, reason: 'It did not open.', at: AT },
      { type: 'update-rolled-back', commit, at: AT },
      { type: 'update-stuck', commit, reason: 'disk full', at: AT }
    ])
  ).toEqual([
    'Installed the update to abcdef0: the new version opened its window',
    'Undid the update to abcdef0 and put back the previous version and its state',
    'It did not open.',
    'Went back from the update to abcdef0: you asked for the previous version and its state',
    'Could neither finish nor undo the update to abcdef0',
    'disk full'
  ])
})

it('tells archived events by the names they carry, and says so when a task or goal is gone', () => {
  const archived: OrchestratorEvent[] = [
    {
      type: 'goal-added',
      at: AT,
      goal: { id: 'old', text: 'Old goal', urgent: false, source: { kind: 'words' } }
    },
    {
      type: 'tasks-planned',
      at: AT,
      goalId: 'old',
      tasks: [{ id: 'gone', title: 'Old task', dependsOn: [], ...TASK_PLAN }]
    },
    { type: 'task-started', taskId: 'gone', molyTaskId: 'm0', at: AT },
    { type: 'task-started', taskId: 'unseen', molyTaskId: 'm9', at: AT },
    { type: 'plan-failed', goalId: 'nowhere', reason: 'stopped', at: AT }
  ]
  expect(
    eventLines(orchestrator([]), NOW, archived).map(({ text }) => text.replaceAll('\u00a0', ' '))
  ).toEqual([
    'Planned Old task',
    'Started building Old task',
    'Started building a task that is no longer on the board',
    'Could not plan a goal that is no longer on the board'
  ])
})

it('does not tell an event twice when it is both archived and still in the log', () => {
  const started: OrchestratorEvent = {
    type: 'task-started',
    taskId: 't1',
    molyTaskId: 'm1',
    at: AT
  }
  const reordered = { at: AT, molyTaskId: 'm1', taskId: 't1', type: 'task-started' } as const
  expect(eventLines(orchestrator([started]), NOW, [reordered])).toHaveLength(1)
})
