import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { t } from '../../../src/renderer/src/strings/t'
import { byId } from '../../../src/shared/by-id'
import type { OrchestratorTask } from '../../../src/shared/orchestrator/state'
import type { Session } from '../../../src/shared/types'
import { runGit } from '../../fixtures/git'
import { sessionOf, taskOf } from '../../fixtures/session'
import { workItem } from '../../fixtures/work-item'
import {
  built,
  created,
  deps,
  env,
  GIT_STEP,
  orchestrators,
  repo,
  root,
  newWork,
  round,
  setWork,
  state,
  takeSkillFlow,
  task,
  tests,
  turn,
  withWorkHarness,
  work
} from './work-harness'

withWorkHarness()

const BRANCH = 'moly/notes'
const source = (): string => join(root, 'worktrees', 'notes')
const author = (): Session => byId(state.sessions, 'author', 'session')

function checkTasks(): void {
  orchestrators.dispatch('p', {
    type: 'settings-changed',
    at: new Date().toISOString(),
    settings: { taskChecks: 'Build flow' }
  })
}

// Every step the task reaches, in order, from the moment this is called.
function stepsSeen(): OrchestratorTask['step'][] {
  const seen: OrchestratorTask['step'][] = []
  const dispatch = orchestrators.dispatch.bind(orchestrators)
  vi.spyOn(orchestrators, 'dispatch').mockImplementation((projectId, event) => {
    const next = dispatch(projectId, event)
    const step = next.tasks[0]?.step
    if (step && seen.at(-1) !== step) seen.push(step)
    return next
  })
  return seen
}

// The checkers report the item done with no remarks, so the task goes on to its tests.
async function checksPass(builderId: string): Promise<void> {
  const [item] = byId(state.sessions, builderId, 'session').work?.items ?? []
  item.state = 'done'
  round.mockResolvedValue({ commit: 'round-commit', remarks: [], canRecheck: true })
  await work.onTurnEnd(turn({ sessionId: 'checker-alpha' }))
}

// The author's task: a worktree on its own branch, with one commit when it has changes.
beforeEach(async () => {
  await runGit(env, repo, 'worktree', 'add', '-b', BRANCH, source(), 'HEAD')
  state.tasks.push(
    taskOf('notes', {
      projectId: 'p',
      title: 'Notes',
      branch: BRANCH,
      worktreePath: source(),
      baseRef: 'refs/heads/main'
    })
  )
  state.sessions.push(sessionOf('author', { taskId: 'notes', name: 'Notes' }))
})

async function authorCommits(): Promise<void> {
  await writeFile(join(source(), 'notes.txt'), 'notes\n')
  await runGit(env, source(), 'add', 'notes.txt')
  await runGit(env, source(), 'commit', '-m', 'Add notes')
}

it('runs the task checks on a whole branch handed over as built, before it is ready', async () => {
  checkTasks()
  await authorCommits()
  const seen = stepsSeen()
  await work.give('author', 'branch', true)
  expect(takeSkillFlow).toHaveBeenCalledExactlyOnceWith('author', {
    name: 'Build flow',
    skills: ['alpha', 'beta'],
    fresh: {}
  })
  expect(built).toHaveBeenCalledWith(
    'author',
    { title: 'Notes', changesOnlyTests: expect.any(Function) },
    undefined
  )
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
  await checksPass('author')
  await vi.waitFor(() => expect(task().step).toBe('ready'), GIT_STEP)
  expect(seen).toEqual(['planning', 'building', 'checking', 'ready'])
})

it('gives a running builder the task checks before its turn ends, so that end runs them', async () => {
  checkTasks()
  await authorCommits()
  author().status = 'running'
  await work.give('author', 'branch', false)
  expect(author().skillFlow?.name).toBe('Build flow')
  expect(task().step).toBe('building')
  await work.onTurnEnd(turn({ sessionId: 'author' }))
  expect(built).toHaveBeenCalledOnce()
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
})

it('runs the task checks once a branch carried on is built', async () => {
  checkTasks()
  await work.give('author', 'branch', false)
  await authorCommits()
  await work.onTurnEnd(turn({ sessionId: 'author' }))
  expect(built).toHaveBeenCalledOnce()
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
})

it("runs the task checks on a session's work handed over as built, through its fresh builder", async () => {
  checkTasks()
  await authorCommits()
  // The fresh builder gets the flow its options name, as the real one does.
  const { createTask } = deps().sessions
  setWork(
    newWork({
      sessions: {
        ...deps().sessions,
        createTask: async (input, options = {}) => {
          const made = await createTask(input, options)
          if (options.skillFlowId === 'flow')
            made.session.skillFlow = { name: 'Build flow', skills: ['alpha', 'beta'], fresh: {} }
          return made
        }
      }
    })
  )
  const seen = stepsSeen()
  await work.give('author', 'session', true)
  expect(created[0].options).toMatchObject({ skillFlowId: 'flow', freshChecks: {} })
  await vi.waitFor(() => expect(built).toHaveBeenCalledOnce(), GIT_STEP)
  expect(built).toHaveBeenCalledWith(
    'builder',
    { title: 'Notes', changesOnlyTests: expect.any(Function) },
    undefined
  )
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
  await checksPass('builder')
  await vi.waitFor(() => expect(task().step).toBe('ready'), GIT_STEP)
  expect(seen).toEqual(['planning', 'building', 'checking', 'ready'])
})

it('closes a handed-over task with no changes without checks', async () => {
  checkTasks()
  const seen = stepsSeen()
  await work.give('author', 'branch', true)
  await vi.waitFor(() => expect(task()).toMatchObject({ step: 'merged', noChange: true }), GIT_STEP)
  expect(seen).toEqual(['planning', 'building', 'ready', 'merged'])
  expect(built).not.toHaveBeenCalled()
  expect(tests.commands).toEqual([])
})

it('refuses the hand-over when the flow for checking tasks is gone, and leads nothing', async () => {
  orchestrators.dispatch('p', {
    type: 'settings-changed',
    at: new Date().toISOString(),
    settings: { taskChecks: 'Gone' }
  })
  await expect(work.give('author', 'branch', true)).rejects.toThrow(
    t('orchestrator.checksFlowGone', { name: 'Gone' })
  )
  expect(orchestrators.get('p').tasks).toEqual([])
  expect(state.tasks.find(({ id }) => id === 'notes')?.builderSessionId).toBeUndefined()
})

it('moves the task on when the running turn ends while the flow is being taken', async () => {
  checkTasks()
  await authorCommits()
  author().status = 'running'
  // The store gives a new session object on each change, as the real one does.
  takeSkillFlow.mockImplementationOnce(async (sessionId, flow) => {
    const ended: Session = { ...author(), status: 'idle' }
    state.sessions = state.sessions.map((one) => (one.id === sessionId ? ended : one))
    await work.onTurnEnd(turn({ sessionId }))
    if (flow) ended.skillFlow = flow
  })
  await work.give('author', 'branch', true)
  expect(built).toHaveBeenCalledOnce()
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
})

it('closes running handed-over work with no changes without checks once its turn ends', async () => {
  checkTasks()
  author().status = 'running'
  await work.give('author', 'branch', true)
  author().status = 'idle'
  const seen = stepsSeen()
  await work.onTurnEnd(turn({ sessionId: 'author' }))
  await vi.waitFor(() => expect(task()).toMatchObject({ step: 'merged', noChange: true }), GIT_STEP)
  expect(seen).toEqual(['ready', 'merged'])
  expect(built).not.toHaveBeenCalled()
})

it('gives a handed-over builder no checks when no flow is set for checking tasks', async () => {
  author().skillFlow = { name: 'Own', skills: ['lint'] }
  await authorCommits()
  await work.give('author', 'branch', true)
  expect(takeSkillFlow).toHaveBeenCalledExactlyOnceWith('author', null)
  await vi.waitFor(() => expect(task().step).toBe('ready'), GIT_STEP)
  expect(built).not.toHaveBeenCalled()
})

it('checks the open item of a builder handed over without checks before its tests', async () => {
  author().skillFlow = { name: 'Own', skills: ['lint'] }
  author().work = {
    chain: 'author',
    unchecked: [],
    items: [workItem({ state: 'checking' })]
  }
  await authorCommits()
  await work.give('author', 'branch', true)
  expect(author().work?.flow).toEqual({ name: 'Own', skills: ['lint'] })
  expect(built).toHaveBeenCalledOnce()
  expect(task()).toMatchObject({ step: 'checking', check: { phase: 'checks' } })
})
