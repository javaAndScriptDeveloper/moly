import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StateStore } from '../../../src/main/store'
import { ChecksFiles } from '../../../src/main/work/checks-files'
import { SkillStats } from '../../../src/main/work/skill-stats'
import { TaskChecks } from '../../../src/main/work/task-checks'
import { startWork, ticketWork } from '../../../src/main/work/work-items'
import type { Session, WorkItem } from '../../../src/shared/types'
import { sessionOf, taskOf } from '../../fixtures/session'

const FLOW = { name: 'Build flow', skills: ['review', 'audit'], fresh: {} }
const TASK = { title: 'Add a dark theme', ticket: 'ENG-7' }

let root: string
let store: StateStore
const start = vi.fn(async () => {})
const head = vi.fn<() => Promise<string | null>>()
let checks: TaskChecks

function useBuilder(patch: Partial<Session> = {}): void {
  store.update((state) => {
    state.sessions = [sessionOf('builder', { taskId: 'task', skillFlow: FLOW, ...patch })]
  })
}

const items = (): WorkItem[] =>
  store.get().sessions.find(({ id }) => id === 'builder')?.work?.items ?? []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-task-checks-'))
  store = new StateStore(join(root, 'state.json'))
  store.update((state) => {
    state.tasks = [taskOf('task')]
  })
  vi.clearAllMocks()
  head.mockResolvedValue('abc')
  checks = new TaskChecks({
    store,
    checks: new ChecksFiles(store.checksDirectory),
    stats: new SkillStats(store.checksDirectory),
    checkers: { start },
    head
  })
})
afterEach(async () => {
  await store.flush().catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

it('gives a builder with no work item open one for the task, built, and starts its checks', async () => {
  useBuilder()
  await checks.built('builder', TASK)
  expect(items()).toMatchObject([
    { id: 'W1', title: TASK.title, ticket: 'ENG-7', state: 'checking' }
  ])
  expect(start).toHaveBeenCalledWith('builder', 'W1')
})

it('marks what the builder left building as built, and opens no item of its own', async () => {
  const { work } = startWork(undefined, 'builder', FLOW, { title: 'Save on close' })
  useBuilder({ work })
  await checks.built('builder', TASK)
  expect(items()).toMatchObject([{ id: 'W1', title: 'Save on close', state: 'checking' }])
  expect(start).toHaveBeenCalledTimes(1)
})

it('checks one item when the builder starts work in a session made for the ticket', async () => {
  const work = ticketWork('builder', FLOW, { id: 'ENG-7', title: 'Ticket title' })
  useBuilder({ work: startWork(work, 'builder', FLOW, { title: TASK.title }).work })
  await checks.built('builder', TASK)
  expect(items()).toMatchObject([
    { id: 'W1', title: TASK.title, ticket: 'ENG-7', state: 'checking' }
  ])
  expect(start).toHaveBeenCalledTimes(1)
})

const onlyTests = vi.fn(async () => true)

it('checks tests-only work with the tests-only step, the item opened for the ticket included', async () => {
  useBuilder({ work: ticketWork('builder', FLOW, { id: 'ENG-7', title: 'Ticket title' }) })
  await checks.built('builder', { ...TASK, changesOnlyTests: onlyTests })
  expect(items()).toMatchObject([{ id: 'W1', state: 'checking', steps: [{ skill: 'tests-only' }] }])
  expect(start).toHaveBeenCalledWith('builder', 'W1')
})

it('opens a tests-only item for a builder with none open, and a full one when code changes', async () => {
  useBuilder()
  await checks.built('builder', { ...TASK, changesOnlyTests: onlyTests })
  expect(items()[0]?.steps.map(({ skill }) => skill)).toEqual(['tests-only'])
  store.update((state) => {
    const work = state.sessions[0]?.work
    if (work) work.items = work.items.map((item) => ({ ...item, state: 'done' as const }))
  })
  await checks.built('builder', { ...TASK, changesOnlyTests: async () => false }, 'full')
  expect(items()[1]?.steps.map(({ skill }) => skill)).toEqual(FLOW.skills)
})

it('re-checks fixes of tests-only work with the re-check step, without reading the changes', async () => {
  useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
  await checks.built('builder', { ...TASK, changesOnlyTests: onlyTests }, RECHECK)
  expect(items()[1]).toMatchObject({ id: 'W2', steps: [{ skill: 'recheck' }] })
  expect(onlyTests).not.toHaveBeenCalled()
})

it('leaves the work as it was and starts no checks when the changes cannot be read', async () => {
  useBuilder()
  const failed = new Error('git failed')
  await expect(
    checks.built('builder', { ...TASK, changesOnlyTests: () => Promise.reject(failed) })
  ).rejects.toBe(failed)
  expect(items()).toEqual([])
  expect(start).not.toHaveBeenCalled()
})

it('checks a stuck item again and leaves done items alone', async () => {
  const first = startWork(undefined, 'builder', FLOW, { title: 'Done one' })
  const second = startWork(first.work, 'builder', FLOW, { title: 'Stuck one' })
  const work = {
    ...second.work,
    items: [
      { ...first.item, state: 'done' as const },
      {
        ...second.item,
        state: 'stuck' as const,
        nudges: 3,
        dismissed: true as const,
        stuckReason: 'the check could not start: No agent'
      }
    ]
  }
  useBuilder({ work })
  await checks.built('builder', TASK)
  expect(items()).toEqual([
    work.items[0],
    { ...second.item, state: 'checking', nudges: 0, lastReportAt: expect.any(String) }
  ])
  expect(start).toHaveBeenCalledWith('builder', 'W2')
  expect(start).toHaveBeenCalledTimes(1)
})

it('does nothing for a builder without a skill flow', async () => {
  useBuilder({ skillFlow: undefined })
  await checks.built('builder', TASK)
  expect(items()).toEqual([])
  expect(start).not.toHaveBeenCalled()
})

const RECHECK = { commit: 'abc', remarks: [] }

function doneItem(): WorkItem {
  const { item } = startWork(undefined, 'builder', FLOW, { title: 'First round' })
  return { ...item, state: 'done', checkedAt: 'abc' }
}

it('opens a re-check item when one is asked for', async () => {
  useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
  await checks.built('builder', TASK, RECHECK)
  expect(items()[1]).toMatchObject({
    id: 'W2',
    state: 'checking',
    recheck: RECHECK,
    steps: [{ skill: 'recheck' }]
  })
  expect(start).toHaveBeenCalledWith('builder', 'W2')
})

it('resumes an open re-check instead of opening another item', async () => {
  const work = { chain: 'builder', items: [doneItem()], unchecked: [] }
  const opened = startWork(work, 'builder', FLOW, { title: 'Re-check', recheck: RECHECK })
  useBuilder({
    work: { ...opened.work, items: [doneItem(), { ...opened.item, state: 'checking' }] }
  })
  await checks.built('builder', TASK, RECHECK)
  expect(items()).toHaveLength(2)
  expect(start).toHaveBeenCalledWith('builder', 'W2')
})

it('reports the commit and applied remarks of the last checked item', async () => {
  useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
  expect(await checks.round('builder')).toEqual({ commit: 'abc', remarks: [], canRecheck: true })
})

it('closes all the builder opened for a test fix without starting checkers', () => {
  const first = startWork(undefined, 'builder', FLOW, { title: 'Built one' })
  const second = startWork(first.work, 'builder', FLOW, { title: 'Stuck one' })
  const stuck = { ...second.item, state: 'stuck' as const }
  useBuilder({ work: { ...second.work, items: [first.item, stuck] } })
  checks.testsFixed('builder')
  expect(items()).toEqual([
    { ...first.item, state: 'done' },
    { ...stuck, state: 'done' }
  ])
  expect(start).not.toHaveBeenCalled()
})

it('opens nothing when the last checked item covers the head', async () => {
  const item = doneItem()
  useBuilder({ work: { chain: 'builder', items: [item], unchecked: [] } })
  await checks.built('builder', TASK)
  expect(head).toHaveBeenCalledWith('builder')
  expect(items()).toEqual([item])
  expect(start).not.toHaveBeenCalled()
})

it.each(['later-commit', 'dirty-snapshot', null])(
  'checks only the changes after the checked commit when head is %s',
  async (commit) => {
    head.mockResolvedValue(commit)
    useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
    await checks.built('builder', TASK)
    expect(items()[1]).toMatchObject({
      state: 'checking',
      recheck: { commit: 'abc', remarks: [] },
      steps: [{ skill: 'recheck', status: 'waiting' }]
    })
    expect(start).toHaveBeenCalledExactlyOnceWith('builder', 'W2')
  }
)

it('carries only applied item remarks into the changes-only round', async () => {
  head.mockResolvedValue('later')
  useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
  const files = new ChecksFiles(store.checksDirectory)
  const applied = { id: 'F1', where: 'a.ts', finding: 'Wrong', severity: 'major' as const }
  await files.update(
    'builder',
    () => ({
      file: {
        items: {
          W1: {
            reports: {
              review: {
                fresh: true,
                findings: [
                  { ...applied, scope: 'item' },
                  { ...applied, id: 'F2', scope: 'item' },
                  { ...applied, id: 'F3', scope: 'repo' }
                ]
              }
            },
            decisions: {
              F1: { outcome: 'applied', change: 'Fixed it' },
              F2: { outcome: 'rejected', reason: 'Already correct' },
              F3: { outcome: 'applied', change: 'Fixed outside item' }
            },
            nextFinding: 4
          }
        }
      },
      result: undefined
    }),
    () => {}
  )
  await checks.built('builder', TASK)
  expect(items()[1].recheck).toEqual({ commit: 'abc', remarks: [applied] })
})

it.each([undefined, { document: 'plan.md' }])(
  'falls back to a full round for changed work when fresh is %j',
  async (fresh) => {
    head.mockResolvedValue('later')
    useBuilder({
      skillFlow: { ...FLOW, fresh },
      work: { chain: 'builder', items: [doneItem()], unchecked: [] }
    })
    await checks.built('builder', TASK)
    expect(items()[1].recheck).toBeUndefined()
    expect(items()[1].steps.map(({ skill }) => skill)).toEqual(FLOW.skills)
  }
)

it('honours an explicit full round even when the head was checked', async () => {
  useBuilder({ work: { chain: 'builder', items: [doneItem()], unchecked: [] } })
  await checks.built('builder', TASK, 'full')
  expect(items()[1].recheck).toBeUndefined()
  expect(items()[1].steps.map(({ skill }) => skill)).toEqual(FLOW.skills)
  expect(start).toHaveBeenCalledExactlyOnceWith('builder', 'W2')
})
