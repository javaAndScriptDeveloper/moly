import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Orchestrators } from '../../src/main/orchestrator/orchestrators'
import { stamped } from '../../src/main/written-by'
import {
  CODEX_RUN,
  defaultWhoBuilds,
  OPUS_RUN,
  SONNET_RUN
} from '../../src/shared/orchestrator/builders'
import { reduceOrchestrator } from '../../src/shared/orchestrator/reducer'
import type { AgentKind } from '../../src/shared/types'
import { TASK_PLAN } from '../fixtures/orchestrator'
import { t } from '../../src/renderer/src/strings/t'
import {
  newOrchestrator,
  type OrchestratorEvent,
  type OrchestratorState
} from '../../src/shared/orchestrator/state'

const interrupt = vi.hoisted(() => ({ next: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>): Promise<void> => {
      if (!interrupt.next) return fs.writeFile(...args)
      interrupt.next = false
      const [file, data, options] = args
      const text = String(data)
      await fs.writeFile(file, text.slice(0, text.length / 2), options)
      throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
    }
  }
})

const at = '2026-11-16T09:00:00.000Z'
const goal: OrchestratorEvent = {
  type: 'goal-added',
  at,
  goal: { id: 'g1', text: 'Run state store', source: { kind: 'words' }, urgent: false }
}
const urgent: OrchestratorEvent = { type: 'goal-urgency-set', at, goalId: 'g1', urgent: true }

let dir: string
let reported: string[]
let opened: Orchestrators[]
let changes: OrchestratorState[]

function open(
  projectIds: string[],
  agents: AgentKind[] = [],
  linearConnected = true
): Orchestrators {
  const orchestrators = new Orchestrators({
    agentsOf: () => agents,
    dir,
    linearConnected: () => linearConnected,
    report: (message) => reported.push(message),
    changed: (state) => changes.push(state)
  })
  orchestrators.reconcile(projectIds)
  opened.push(orchestrators)
  return orchestrators
}

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'molylab-orchestrators-')), 'orchestrators')
  reported = []
  opened = []
  changes = []
  interrupt.next = false
})

afterEach(async () => {
  await Promise.allSettled(opened.map((orchestrators) => orchestrators.flush()))
  rmSync(join(dir, '..'), { recursive: true, force: true })
})

it('gives each project without a file a new orchestrator, written to one file per project', async () => {
  const orchestrators = open(['p1', 'p2'])
  expect(orchestrators.get('p1')).toEqual(newOrchestrator('p1', []))
  expect([orchestrators.canAct('p2'), orchestrators.canAct('p3')]).toEqual([true, false])
  await orchestrators.flush()
  expect(readdirSync(dir).sort()).toEqual(['p1.json', 'p2.json'])
  expect(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8'))).toEqual(
    stamped(newOrchestrator('p1', []))
  )
  expect(reported).toEqual([])
})

it('loads a board stamped by another build without the stamp in its state', () => {
  mkdirSync(dir, { recursive: true })
  const board = newOrchestrator('p1', [])
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({ ...board, writtenBy: { builtAt: '2025-11-14T08:00:00.000Z' } })
  )
  expect(open(['p1']).get('p1')).toEqual(board)
  expect(reported).toEqual([])
})

it('gives a project added later its orchestrator and keeps the ones it has', () => {
  const orchestrators = open(['p1'])
  orchestrators.dispatch('p1', goal)
  orchestrators.reconcile(['p1', 'p2'])
  expect(orchestrators.get('p1').goals).toHaveLength(1)
  expect(orchestrators.get('p2')).toEqual(newOrchestrator('p2', []))
})

it('reads its state back after a restart', async () => {
  const before = open(['p1'])
  before.dispatch('p1', goal)
  const state = before.dispatch('p1', urgent)
  await before.flush()
  const after = open(['p1'])
  expect(after.get('p1')).toEqual(state)
})

it('reads a file saved before goals had plans, with a plan, task details and a rule of its own', () => {
  const task = {
    id: 't1',
    goalId: 'g1',
    title: 'Run state store',
    dependsOn: [],
    molyTaskId: null,
    step: 'planning',
    status: 'queued',
    waitsUntil: null
  }
  const saved = newOrchestrator('p1', []) as Partial<OrchestratorState>
  const settings = { ...newOrchestrator('p1', []).settings, whoBuilds: undefined }
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({
      ...saved,
      goals: [
        { id: 'g1', text: 'Run state store', source: { kind: 'words' }, urgent: false, addedAt: at }
      ],
      tasks: [task],
      log: [
        {
          type: 'tasks-planned',
          at,
          goalId: 'g1',
          tasks: [{ id: 't1', title: 'Run state store', dependsOn: [] }]
        }
      ],
      settings
    })
  )
  const state = open(['p1']).get('p1')
  expect(reported).toEqual([])
  expect(state.goals[0].plan).toEqual({ state: 'planned' })
  expect(state.tasks[0]).toMatchObject({
    outcome: '',
    approach: '',
    risks: [],
    complexity: 5,
    builder: SONNET_RUN
  })
  expect(state.settings.whoBuilds).toEqual(defaultWhoBuilds([]))
})

it('reads a goal handed over from a session back after a restart', async () => {
  const before = open(['p1'])
  const source = { kind: 'session', sessionId: 's1', sessionTitle: 'Search' } as const
  const state = before.dispatch('p1', { ...goal, goal: { ...goal.goal, source } })
  await before.flush()
  expect(open(['p1']).get('p1')).toEqual(state)
  expect(reported).toEqual([])
})

it('starts every level and the planner on the only agent a new space has', () => {
  const codex = { agent: 'codex', model: null, effort: null }
  expect(open(['p1'], ['codex']).get('p1').settings.whoBuilds).toEqual({
    levels: [{ ...codex, upTo: 10 }],
    planner: codex
  })
})

it('reads a file saved before levels, keeping its borders and the builders its tasks and log name', () => {
  const saved = newOrchestrator('p1', [])
  const plan = { ...TASK_PLAN, builder: 'opus' }
  const tasks = [{ id: 't1', title: 'One', dependsOn: [], ...plan, dropped: false }]
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({
      ...saved,
      goals: [
        {
          id: 'g1',
          text: 'One',
          source: { kind: 'words' },
          urgent: false,
          addedAt: at,
          plan: { state: 'proposed', plannerSessionId: null, tasks }
        }
      ],
      tasks: [
        {
          id: 't2',
          goalId: 'g1',
          title: 'Two',
          dependsOn: [],
          ...plan,
          builder: 'codex',
          molyTaskId: null,
          step: 'planning',
          status: 'queued',
          waitsUntil: null
        }
      ],
      log: [
        { type: 'plan-task-builder-set', at, goalId: 'g1', taskId: 't1', builder: 'sonnet' },
        { type: 'task-builder-switched', at, taskId: 't2', from: 'codex', to: 'opus' },
        { type: 'settings-changed', at, settings: { whoBuilds: { codexUpTo: 2, sonnetUpTo: 8 } } }
      ],
      settings: { ...saved.settings, whoBuilds: { codexUpTo: 2, sonnetUpTo: 8 } }
    })
  )
  const state = open(['p1']).get('p1')
  expect(reported).toEqual([])
  expect(state.settings.whoBuilds).toEqual({
    levels: [
      { ...CODEX_RUN, upTo: 2 },
      { ...SONNET_RUN, upTo: 8 },
      { ...OPUS_RUN, upTo: 10 }
    ],
    planner: OPUS_RUN
  })
  const [goal] = state.goals
  expect(goal.plan.state === 'proposed' && goal.plan.tasks[0].builder).toEqual(OPUS_RUN)
  expect(state.tasks[0].builder).toEqual(CODEX_RUN)
  expect(state.log).toMatchObject([
    { builder: SONNET_RUN },
    { from: CODEX_RUN, to: OPUS_RUN },
    { settings: { whoBuilds: state.settings.whoBuilds } }
  ])
})

it('leaves out a builder whose saved borders gave it nothing', () => {
  const saved = newOrchestrator('p1', [])
  const read = (codexUpTo: number, sonnetUpTo: number): unknown => {
    writeFileSync(
      join(dir, 'p1.json'),
      JSON.stringify({
        ...saved,
        settings: { ...saved.settings, whoBuilds: { codexUpTo, sonnetUpTo } }
      })
    )
    return open(['p1']).get('p1').settings.whoBuilds.levels
  }
  mkdirSync(dir)
  expect(read(0, 6)).toEqual([
    { ...SONNET_RUN, upTo: 6 },
    { ...OPUS_RUN, upTo: 10 }
  ])
  expect(read(4, 4)).toEqual([
    { ...CODEX_RUN, upTo: 4 },
    { ...OPUS_RUN, upTo: 10 }
  ])
  expect(read(0, 10)).toEqual([{ ...SONNET_RUN, upTo: 10 }])
  expect(reported).toEqual([])
})

it('loads a file with paused and backlog tasks and their events as tasks put aside', () => {
  mkdirSync(dir)
  const base = {
    ...TASK_PLAN,
    goalId: 'g1',
    dependsOn: [],
    molyTaskId: 'm1',
    step: 'building',
    waitsUntil: null
  }
  const saved = {
    ...newOrchestrator('p1', []),
    goals: [
      { id: 'g1', text: 'Run state store', source: { kind: 'words' }, urgent: false, addedAt: at }
    ],
    tasks: [
      { ...base, id: 't1', title: 'One', status: 'paused' },
      { ...base, id: 't2', title: 'Two', step: 'planning', status: 'backlog' }
    ],
    log: [
      { type: 'task-paused', at, taskId: 't1' },
      { type: 'task-to-backlog', at, taskId: 't2' }
    ]
  }
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(saved))
  const state = open(['p1']).get('p1')
  expect(reported).toEqual([])
  expect(state.tasks).toMatchObject([
    { id: 't1', step: 'building', status: 'put-aside', putAside: 'author' },
    { id: 't2', step: 'planning', status: 'put-aside', putAside: 'author' }
  ])
  expect(state.log).toEqual([
    { type: 'task-put-aside', at, taskId: 't1' },
    { type: 'task-put-aside', at, taskId: 't2' }
  ])
})

it('loads a file saved before the Linear label existed, with the default label', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.linearLabel
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.linearLabel).toBe('Ready for agents')
  expect(reported).toEqual([])
})

it('loads summaries saved before landings existed as work added to the project', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const counts = { decidedByAgent: 0, remarksFixed: 0 }
  const log = [
    {
      type: 'goal-finished',
      at,
      goalId: 'g1',
      summary: { tasks: 1, minutes: 5, answeredByAuthor: 0, ...counts },
      lessons: []
    },
    {
      type: 'since-summarised',
      at,
      kind: 'morning',
      summary: { merged: ['Store'], stuck: [], goalsFinished: 0, needYou: 0, working: 0, ...counts }
    }
  ]
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, log }))
  expect(
    open(['p1'])
      .get('p1')
      .log.map((event) => 'summary' in event && event.summary.landing)
  ).toEqual(['main', 'main'])
  expect(reported).toEqual([])
})

it('loads a file saved before re-check after fixes existed, re-checking only the changes', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.recheckAfterFixes
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.recheckAfterFixes).toBe('changes')
  expect(reported).toEqual([])
})

it("loads a file saved before tests per task existed, running only the task's tests", () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.testsPerTask
  delete settings.taskTestCommand
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings).toMatchObject({
    testsPerTask: 'own',
    taskTestCommand: null
  })
  expect(reported).toEqual([])
})

it('loads a file saved before the setup command existed, using the detected one', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.setupCommand
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.setupCommand).toBeNull()
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({ ...old, settings: { ...settings, setupCommand: 'pnpm install' } })
  )
  expect(open(['p1']).get('p1').settings.setupCommand).toBe('pnpm install')
  expect(reported).toEqual([])
})

it('loads a file saved before cost could be hidden, hiding it', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.showCost
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.showCost).toBe(false)
  expect(reported).toEqual([])
})

it('loads a file saved before stalled tasks were watched, watching them', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.watchStalls
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.watchStalls).toBe(true)
  expect(reported).toEqual([])
})

it('loads a file saved before self-update with it off', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.selfUpdate
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.selfUpdate).toBe(false)
  expect(reported).toEqual([])
})

it('loads a file saved before quiet hours existed, with quiet hours from 22:00 to 08:00', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.quietHours
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  expect(open(['p1']).get('p1').settings.quietHours).toEqual({ from: '22:00', to: '08:00' })
  expect(reported).toEqual([])
})

it('loads a file saved before full test runs existed with no run and runs on work stopping and every 10 tasks', () => {
  mkdirSync(dir)
  const old: Partial<OrchestratorState> = newOrchestrator('p1', [])
  const settings: Partial<OrchestratorState['settings']> = { ...old.settings }
  delete settings.runAllTests
  delete old.fullRun
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...old, settings }))
  const loaded = open(['p1']).get('p1')
  expect(loaded.settings.runAllTests).toBe('stops-and-every-10')
  expect(loaded.fullRun).toEqual({
    running: null,
    last: null,
    mergedSinceGreen: [],
    mergedSinceRun: []
  })
  expect(reported).toEqual([])
})

it('loads a green run saved before flaky tests were kept, and keeps them across a restart', () => {
  mkdirSync(dir)
  const old = newOrchestrator('p1', [])
  const last = { result: 'green', commit: 'c1', at: '2026-11-16T09:00:00.000Z', failed: [] }
  const save = (flaky?: string[]): void =>
    writeFileSync(
      join(dir, 'p1.json'),
      JSON.stringify({ ...old, fullRun: { ...old.fullRun, last: { ...last, flaky } } })
    )
  save()
  expect(open(['p1']).get('p1').fullRun.last).toEqual(last)
  save(['x > y'])
  expect(open(['p1']).get('p1').fullRun.last).toEqual({ ...last, flaky: ['x > y'] })
  expect(reported).toEqual([])
})

it('loads a file saved before pull requests were sent with none sent', () => {
  mkdirSync(dir)
  const old: Partial<OrchestratorState> = newOrchestrator('p1', [])
  delete old.sent
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(old))
  expect(open(['p1']).get('p1').sent).toEqual([])
  expect(reported).toEqual([])
})

it('loads a file saved before lessons existed with none kept, and keeps a kept lesson across a restart', async () => {
  mkdirSync(dir)
  const old: Partial<OrchestratorState> = newOrchestrator('p1', [])
  delete old.lessons
  delete old.summarisedAt
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(old))
  const before = open(['p1'])
  expect(before.get('p1')).toMatchObject({ lessons: [], summarisedAt: null })
  before.dispatch('p1', goal)
  before.dispatch('p1', {
    type: 'goal-finished',
    at,
    goalId: 'g1',
    summary: {
      tasks: 1,
      landing: 'main',
      minutes: 5,
      answeredByAuthor: 0,
      decidedByAgent: 0,
      remarksFixed: 0
    },
    lessons: [{ id: 'l1', text: 'Run the tests', why: 'They failed' }]
  })
  before.dispatch('p1', { type: 'lesson-decided', at, lessonId: 'l1', kept: true })
  await before.flush()
  expect(open(['p1']).get('p1').lessons).toEqual([
    { id: 'l1', goalId: 'g1', text: 'Run the tests', why: 'They failed', status: 'kept' }
  ])
})

it('loads a kept whole-suite tests lesson as the lesson that asks for the task tests only', () => {
  mkdirSync(dir)
  const lesson = {
    id: 'l1',
    goalId: 'g1',
    text: "Run the project's tests before you say a task is built; on earlier work here they failed after the builder had stopped.",
    why: 'They failed',
    status: 'kept' as const
  }
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({ ...newOrchestrator('p1', []), lessons: [lesson] })
  )
  expect(open(['p1']).get('p1').lessons).toEqual([
    { ...lesson, text: t('orchestrator.lesson.tests.text') }
  ])
})

it('treats goals done and events logged before summaries existed as already told', () => {
  const events: OrchestratorEvent[] = [
    goal,
    {
      type: 'tasks-planned',
      at,
      goalId: 'g1',
      tasks: [{ id: 't1', title: 'Store', dependsOn: [], ...TASK_PLAN }]
    },
    { type: 'task-started', at, taskId: 't1', molyTaskId: 'm1' },
    { type: 'task-step-reached', at, taskId: 't1', step: 'merged' }
  ]
  const old: Partial<OrchestratorState> = events.reduce(
    reduceOrchestrator,
    newOrchestrator('p1', [])
  )
  delete old.summarisedAt
  mkdirSync(dir)
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(old))
  const loaded = open(['p1']).get('p1')
  expect(loaded.summarisedAt).toBe(at)
  expect(loaded.goals[0].finishedAt).toBe(at)
})

it('carries a task on from the step it was at after the app is swapped', async () => {
  const before = open(['p1'])
  before.dispatch('p1', goal)
  before.dispatch('p1', {
    type: 'tasks-planned',
    at,
    goalId: 'g1',
    tasks: [{ id: 't1', title: 'Store', dependsOn: [], ...TASK_PLAN }]
  })
  before.dispatch('p1', { type: 'task-started', at, taskId: 't1', molyTaskId: 'm1' })
  const saved = before.dispatch('p1', {
    type: 'task-step-reached',
    at,
    taskId: 't1',
    step: 'checking'
  })
  await before.flush()
  const [task] = open(['p1']).get('p1').tasks
  expect(task).toEqual(saved.tasks[0])
  expect(task).toMatchObject({ step: 'checking', molyTaskId: 'm1' })
})

it('keeps a label the author picked across a restart', async () => {
  const before = open(['p1'])
  before.dispatch('p1', {
    type: 'settings-changed',
    at: '2026-01-01T00:00:00.000Z',
    settings: { linearLabel: 'Agents ok' }
  })
  await before.flush()
  const settings = open(['p1']).get('p1').settings
  expect(settings).toMatchObject({ linearLabel: 'Agents ok', takesWorkFrom: 'ready-for-agents' })
})

it('leaves the previous state readable when a write is interrupted half way', async () => {
  const before = open(['p1'])
  const saved = before.dispatch('p1', goal)
  await before.flush()
  interrupt.next = true
  before.dispatch('p1', urgent)
  await expect(before.flush()).rejects.toThrow(
    `Moly could not save the orchestrator to ${join(dir, 'p1.json')} (ENOSPC).`
  )
  expect(reported).toHaveLength(1)
  expect(readdirSync(dir)).toEqual(['p1.json'])
  expect(open(['p1']).get('p1')).toEqual(saved)
})

it('moves an unreadable file aside and starts fresh', () => {
  mkdirSync(dir)
  writeFileSync(join(dir, 'p1.json'), '{"version":1,"projectId":"p1"')
  const orchestrators = open(['p1'])
  const aside = readdirSync(dir).find((name) => name.startsWith('p1.json.corrupt-'))
  expect(aside).toBeDefined()
  expect(orchestrators.get('p1')).toEqual({
    ...newOrchestrator('p1', []),
    setAside: { path: join(dir, String(aside)), reason: 'the file is not JSON' }
  })
  expect(readFileSync(join(dir, String(aside)), 'utf8')).toBe('{"version":1,"projectId":"p1"')
  expect(reported).toEqual([
    `An orchestrator's saved state could not be read (the file is not JSON) and was moved to ${join(dir, String(aside))}. It started fresh.`
  ])
})

it.each([
  [
    'a field of the wrong type',
    (state: OrchestratorState) => ({ ...state, sessionId: { secret: 'secret-session' } }),
    'sessionId failed its check: expected string'
  ],
  [
    'a value outside its list',
    (state: OrchestratorState) => ({
      ...state,
      settings: { ...state.settings, autopilot: 'secret-autopilot-text' }
    }),
    'settings.autopilot failed its check: expected one of "ask-me", "full"'
  ],
  [
    'a malformed time deep in a list',
    (state: OrchestratorState) => ({
      ...state,
      log: [{ ...goal, at: 'secret-time-text' }]
    }),
    'log.0.at failed its check: expected a valid datetime'
  ],
  ['no orchestrator at all', () => null, 'the file failed its check: expected object']
])('names the field and the check when a file has %s, never its value', (_, broken, why) => {
  mkdirSync(dir)
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(broken(newOrchestrator('p1', []))))
  const state = open(['p1']).get('p1')
  const aside = join(dir, String(readdirSync(dir).find((name) => name.includes('.corrupt-'))))
  expect(state).toEqual({ ...newOrchestrator('p1', []), setAside: { path: aside, reason: why } })
  expect(reported).toEqual([
    `An orchestrator's saved state could not be read (${why}) and was moved to ${aside}. It started fresh.`
  ])
})

const NEWER = { builtAt: '2099-01-01T00:00:00.000Z' }

it.each([
  [
    'an event of a kind this build does not know',
    (state: OrchestratorState) => ({ ...state, log: [{ ...goal, type: 'secret-kind' }] })
  ],
  ['a newer version', (state: OrchestratorState) => ({ ...state, version: 99 })],
  [
    'a newer writer stamp and a field it does not know',
    (state: OrchestratorState) => ({ ...state, writtenBy: NEWER, extra: { kept: true } })
  ],
  [
    'a newer writer stamp and a valid board',
    (state: OrchestratorState) => ({ ...state, writtenBy: NEWER })
  ]
])('shows a board with %s read-only and leaves the file as it was', async (_, newer) => {
  mkdirSync(dir)
  const text = JSON.stringify(newer(newOrchestrator('p1', [])))
  writeFileSync(join(dir, 'p1.json'), text)
  const orchestrators = open(['p1'])
  await orchestrators.flush()
  expect(orchestrators.get('p1')).toEqual({ ...newOrchestrator('p1', []), readOnly: true })
  expect(orchestrators.canAct('p1')).toBe(false)
  const refused = t('errors.orchestrator.olderThanData')
  expect(() => orchestrators.dispatch('p1', goal)).toThrow(refused)
  expect(() => orchestrators.startOver('p1')).toThrow(refused)
  await expect(orchestrators.restore('p1')).rejects.toThrow(refused)
  orchestrators.reconcile(['p1'])
  await orchestrators.flush()
  expect(readdirSync(dir)).toEqual(['p1.json'])
  expect(readFileSync(join(dir, 'p1.json'), 'utf8')).toBe(text)
  expect(reported).toEqual([])
})

it('still sets aside a file that is not JSON, even with nothing else to go on', () => {
  mkdirSync(dir)
  writeFileSync(join(dir, 'p1.json'), '{"writtenBy":{"builtAt":"2099-01-01T00:00:00.000Z"}')
  expect(open(['p1']).get('p1').readOnly).toBeUndefined()
  expect(readdirSync(dir).some((name) => name.includes('.corrupt-'))).toBe(true)
})

it('treats a file that belongs to another project as unreadable', async () => {
  const other = open(['p2'])
  await other.flush()
  writeFileSync(join(dir, 'p1.json'), readFileSync(join(dir, 'p2.json')))
  expect(open(['p1']).get('p1').setAside?.reason).toBe('the file belongs to another project')
  expect(reported).toEqual([
    expect.stringContaining('could not be read (the file belongs to another project)')
  ])
})

it('keeps no orchestrator for a project id that is not a plain name', () => {
  const orchestrators = open(['../p1'])
  expect(reported).toEqual(['Moly cannot keep an orchestrator for project ../p1'])
  expect(() => orchestrators.get('../p1')).toThrow('No orchestrator for project ../p1')
  expect(() => orchestrators.dispatch('../p1', goal)).toThrow('No orchestrator for project ../p1')
})

it('refuses an event its file could not hold', () => {
  const orchestrators = open(['p1'])
  const refused = 'Moly refused a change to the orchestrator that it could not save'
  expect(() =>
    orchestrators.dispatch('p1', { type: 'settings-changed', at, settings: { tasksAtOnce: 0 } })
  ).toThrow(refused)
  expect(() =>
    orchestrators.dispatch('p1', {
      type: 'settings-changed',
      at,
      settings: { tasksAtOnce: undefined }
    })
  ).toThrow(refused)
  expect(() => orchestrators.dispatch('p1', { ...goal, at: 'Monday' })).toThrow(refused)
  expect(orchestrators.get('p1')).toEqual(newOrchestrator('p1', []))
})

it('hands out copies, so a caller cannot change the state behind the reducer', () => {
  const orchestrators = open(['p1'])
  orchestrators.get('p1').settings.tasksAtOnce = 9
  orchestrators.dispatch('p1', goal).goals.pop()
  expect(orchestrators.get('p1').settings.tasksAtOnce).toBe('auto')
  expect(orchestrators.get('p1').goals).toHaveLength(1)
})

it('tells its listener about every change it keeps, and only those', () => {
  const orchestrators = open(['p1'])
  orchestrators.dispatch('p1', goal)
  expect(() => orchestrators.dispatch('p1', goal)).toThrow()
  orchestrators.dispatch('p1', { type: 'repo-initialized', at })
  expect(changes.map(({ log }) => log.map(({ type }) => type))).toEqual([
    ['goal-added'],
    ['goal-added', 'repo-initialized']
  ])
  changes[0].goals.pop()
  expect(orchestrators.get('p1').goals).toHaveLength(1)
})

function writeBacklogFile(
  backlog: { id: string; title: string; details: string; ready: boolean }[],
  takesWorkFrom: string,
  log: object[] = []
): void {
  const base = newOrchestrator('p1', [])
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({ ...base, backlog, log, settings: { ...base.settings, takesWorkFrom } })
  )
}

it('migrates a saved backlog once: ready items become goals, the rest are listed in the log', async () => {
  const backlog = [
    { id: 'a', title: 'Item a', details: '', ready: true },
    { id: 'b', title: 'Item b', details: '', ready: false }
  ]
  writeBacklogFile(backlog, 'whole-backlog', [
    { type: 'backlog-item-added', at, item: { id: 'a', title: 'Item a', details: '' } },
    { type: 'backlog-item-ready-set', at, itemId: 'a', ready: true },
    { type: 'settings-changed', at, settings: { takesWorkFrom: 'whole-backlog' } }
  ])
  const loaded = open(['p1'])
  const first = loaded.get('p1')
  await loaded.flush()
  expect(reported).toEqual([])
  expect(first.goals.map(({ text, source }) => [text, source.kind])).toEqual([['Item a', 'words']])
  expect(first.settings.takesWorkFrom).toBe('only-given')
  expect(first.log.map(({ type }) => type)).toEqual([
    'settings-changed',
    'goal-added',
    'backlog-retired'
  ])
  expect(first.log.at(-1)).toMatchObject({
    items: [{ title: 'Item b', details: '' }],
    modeSwitched: true
  })

  const saved: object = JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8'))
  expect(saved).not.toHaveProperty('backlog')
  expect(open(['p1']).get('p1')).toEqual(first)
})

it('gives a new orchestrator tickets only when its space has Linear', () => {
  expect(open(['p1'], [], false).get('p1').settings.takesWorkFrom).toBe('only-given')
  expect(open(['p2']).get('p2').settings.takesWorkFrom).toBe('ready-for-agents')
})

it('moves a file aside when its saved backlog cannot become goals', () => {
  const item = { id: 'a', title: 'Item', details: '', ready: true }
  writeBacklogFile([item, item], 'ready-for-agents')
  expect(open(['p1']).get('p1').setAside?.reason).toContain(
    'the saved backlog could not be moved into goals'
  )
  expect(reported).toHaveLength(1)
})

function setAside(): { orchestrators: Orchestrators; asidePath: string; board: OrchestratorState } {
  mkdirSync(dir)
  const board = reduceOrchestrator(newOrchestrator('p1', []), goal)
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...board, version: 0 }))
  const orchestrators = open(['p1'])
  const asidePath = orchestrators.get('p1').setAside?.path
  if (asidePath === undefined) throw new Error('the board was not set aside')
  return { orchestrators, asidePath, board }
}

it('restores the set-aside board into the conversation the author is in', async () => {
  const { orchestrators, asidePath, board } = setAside()
  orchestrators.dispatch('p1', { type: 'session-opened', sessionId: 's-now', at })
  writeFileSync(asidePath, JSON.stringify({ ...board, sessionId: 's-old' }))
  await orchestrators.restore('p1')
  expect(orchestrators.get('p1')).toEqual({ ...board, sessionId: 's-now' })
  expect(changes.at(-1)).toEqual({ ...board, sessionId: 's-now' })
  expect(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8')).goals).toHaveLength(1)
})

it('keeps the card across a restart until the author chooses', async () => {
  const { orchestrators } = setAside()
  await orchestrators.flush()
  expect(open(['p1']).get('p1').setAside).toEqual(orchestrators.get('p1').setAside)
})

it('keeps the card when the set-aside board still cannot be read', async () => {
  const { orchestrators } = setAside()
  await expect(orchestrators.restore('p1')).rejects.toThrow(
    'The set-aside board still cannot be read (the file comes from a different version of Moly).'
  )
  expect(orchestrators.get('p1').setAside).toBeDefined()
})

it('says so when the set-aside file was deleted before Restore', async () => {
  const { orchestrators, asidePath } = setAside()
  rmSync(asidePath)
  await expect(orchestrators.restore('p1')).rejects.toThrow(
    `The set-aside board is not at ${asidePath}, so it cannot be restored.`
  )
})

it('does not read a set-aside path outside its own file', async () => {
  const { orchestrators, board } = setAside()
  const elsewhere = join(dir, 'elsewhere.json')
  writeFileSync(elsewhere, JSON.stringify(board))
  await orchestrators.flush()
  const saved = JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8'))
  writeFileSync(
    join(dir, 'p1.json'),
    JSON.stringify({ ...saved, setAside: { path: elsewhere, reason: 'x' } })
  )
  await expect(open(['p1']).restore('p1')).rejects.toThrow('is not at')
})

it('refuses to restore over a board that has work', async () => {
  const { orchestrators, asidePath, board } = setAside()
  writeFileSync(asidePath, JSON.stringify(board))
  orchestrators.dispatch('p1', { ...goal, goal: { ...goal.goal, id: 'g2' } })
  await expect(orchestrators.restore('p1')).rejects.toThrow('The board has work now')
  expect(orchestrators.get('p1').goals.map(({ id }) => id)).toEqual(['g2'])
})

it('keeps the empty board on Start over and clears the card', async () => {
  const { orchestrators, asidePath } = setAside()
  orchestrators.startOver('p1')
  expect(orchestrators.get('p1')).toEqual(newOrchestrator('p1', []))
  await orchestrators.flush()
  expect(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8')).setAside).toBeUndefined()
  expect(readFileSync(asidePath, 'utf8')).toContain('"version":0')
  expect(() => orchestrators.startOver('p1')).toThrow('no set-aside board')
})

it.each([3, 2, null] as const)('stamps an old project with limit %s once', async (limit) => {
  mkdirSync(dir, { recursive: true })
  const old = newOrchestrator('p1', [])
  delete old.tasksAtOnceMigrated
  old.settings.tasksAtOnce = limit
  writeFileSync(join(dir, 'p1.json'), JSON.stringify(old))
  const first = open(['p1'])
  expect(first.get('p1')).toMatchObject({
    tasksAtOnceMigrated: limit === 3 ? 'pending' : 'done',
    settings: { tasksAtOnce: limit === 3 ? 'auto' : limit }
  })
  await first.flush()
  expect(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8')).tasksAtOnceMigrated).toBe(
    limit === 3 ? 'pending' : 'done'
  )
  first.dispatch('p1', { type: 'settings-changed', at, settings: { tasksAtOnce: 3 } })
  await first.flush()
  expect(open(['p1']).get('p1').settings.tasksAtOnce).toBe(3)
})

it('loads old version-one settings with Claude reviewing on its own defaults', () => {
  mkdirSync(dir)
  const board = newOrchestrator('p1', [])
  const settings = { ...board.settings, whoReviews: undefined }
  writeFileSync(join(dir, 'p1.json'), JSON.stringify({ ...board, settings }))
  const loaded = open(['p1'], ['codex']).get('p1')
  expect(loaded.version).toBe(board.version)
  expect(loaded.settings.whoReviews).toEqual({ agent: 'claude', model: null, effort: null })
  expect(reported).toEqual([])
})

it('saves each project’s reviewer and its change history across restarts', async () => {
  const boards = open(['p1', 'p2'])
  const whoReviews = { agent: 'codex', model: 'review-model', effort: 'high' } as const
  const changed = boards.dispatch('p1', { type: 'settings-changed', at, settings: { whoReviews } })
  await boards.flush()
  const reopened = open(['p1', 'p2'])
  expect(reopened.get('p1')).toEqual(changed)
  expect(reopened.get('p1').settings.whoReviews).toEqual(whoReviews)
  expect(reopened.get('p2').settings.whoReviews).toEqual({
    agent: 'claude',
    model: null,
    effort: null
  })
  expect(reported).toEqual([])
})
