import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Preparation } from '../../src/main/self-update/candidate'
import type { UpdateJob } from '../../src/main/self-update/prepare'
import { UpdatePreparer } from '../../src/main/self-update/update-preparer'
import {
  newOrchestrator,
  type OrchestratorEvent,
  type OrchestratorState,
  type OrchestratorTask
} from '../../src/shared/orchestrator/state'
import { TASK_PLAN } from '../fixtures/orchestrator'

const OLD = 'c'.repeat(40)
const RUNNING = 'a'.repeat(40)
const NEWER = 'b'.repeat(40)
const NEWEST = 'd'.repeat(40)
// Branched off before the running app: no one's ancestor and no one's descendant.
const SIDE = 'e'.repeat(40)
const HISTORY = [OLD, RUNNING, NEWER, NEWEST]

let updatesDir: string
let state: OrchestratorState
let log: OrchestratorEvent[]
let minute: number

beforeEach(() => {
  updatesDir = mkdtempSync(join(tmpdir(), 'update-preparer-test-'))
  state = newOrchestrator('p', [])
  state.settings.selfUpdate = true
  log = []
  minute = 0
})
afterEach(() => rmSync(updatesDir, { recursive: true, force: true }))

// Each finished run gets its own time, which is what makes the preparer look again.
function finishRun(result: 'green' | 'red', commit: string): OrchestratorState {
  minute += 1
  const at = `2026-11-18T10:${String(minute).padStart(2, '0')}:00.000Z`
  state = { ...state, fullRun: { ...state.fullRun, last: { result, commit, at, failed: [] } } }
  return state
}

type Prepare = (job: UpdateJob) => Promise<Preparation>

const ready = (commit: string): Preparation => ({ kind: 'ready', commit })

// Writes a stand-in app into the staging folder and ends as told.
const preparing =
  (end: (commit: string) => Preparation | Promise<Preparation>): Prepare =>
  async ({ commit, into }) => {
    writeFileSync(join(into, 'app'), commit)
    return end(commit)
  }

// The commits of HISTORY after one, up to and including another.
const between = async (from: string, to: string): Promise<Set<string>> =>
  new Set(HISTORY.slice(HISTORY.indexOf(from) + 1, HISTORY.indexOf(to) + 1))

function mergedAt(id: string, commit: string): OrchestratorTask {
  return {
    id,
    goalId: 'g',
    title: id,
    dependsOn: [],
    molyTaskId: null,
    step: 'merged',
    status: 'idle',
    waitsUntil: null,
    ...TASK_PLAN,
    merge: { branch: id, target: 'main', before: OLD, commit, tip: commit, by: 'autopilot' }
  }
}

const inHistory = async (base: string, commit: string): Promise<boolean> =>
  HISTORY.includes(base) && HISTORY.indexOf(base) <= HISTORY.indexOf(commit)

function preparer(
  o: {
    prepare?: Prepare
    ownSource?: boolean
    isAncestor?: (base: string, commit: string) => Promise<boolean>
  } = {}
): {
  updates: UpdatePreparer
  prepare: ReturnType<typeof vi.fn<Prepare>>
  report: ReturnType<typeof vi.fn>
  looked: ReturnType<typeof vi.fn>
  offered: ReturnType<typeof vi.fn>
} {
  const prepare = vi.fn<Prepare>(o.prepare ?? preparing(ready))
  const report = vi.fn()
  const offered = vi.fn()
  const looked = vi.fn(async () => o.ownSource ?? true)
  const ancestor = o.isAncestor ?? inHistory
  const updates = new UpdatePreparer({
    running: RUNNING,
    updatesDir,
    orchestrators: {
      canAct: () => true,
      get: () => structuredClone(state),
      dispatch: (_projectId, event) => {
        log.push(event)
        return state
      }
    },
    repoPath: () => '/repo',
    isOwnSource: looked,
    isAncestor: async (_repoPath, base, commit) => ancestor(base, commit),
    commitsBetween: async (_repoPath, from, to) => between(from, to),
    env: async () => ({}),
    prepare,
    report,
    offered
  })
  updates.changed(state)
  return { updates, prepare, report, looked, offered }
}

const logged = (count = 1): Promise<void> => vi.waitFor(() => expect(log).toHaveLength(count))

// Preparations run one after another, so once a red run after them is logged they are over.
async function afterEarlierOnes(updates: UpdatePreparer): Promise<void> {
  const before = log.length
  updates.changed(finishRun('red', NEWEST))
  await logged(before + 1)
  log.pop()
}

it('prepares the green commit once a run finishes, keeping only the newest update', async () => {
  mkdirSync(join(updatesDir, OLD))
  mkdirSync(join(updatesDir, `staging-${SIDE}`))
  const { updates, prepare } = preparer()
  expect(prepare).not.toHaveBeenCalled()
  updates.changed(finishRun('green', NEWER))
  await logged()
  expect(prepare).toHaveBeenCalledWith(
    expect.objectContaining({
      repoPath: '/repo',
      commit: NEWER,
      into: join(updatesDir, `staging-${NEWER}`)
    })
  )
  expect(log).toMatchObject([{ type: 'update-prepared', commit: NEWER }])
  expect(readdirSync(updatesDir)).toEqual([NEWER])
  expect(existsSync(join(updatesDir, NEWER, 'app'))).toBe(true)
})

it('leaves no update after a red run and logs why', async () => {
  const { updates, prepare } = preparer()
  updates.changed(finishRun('red', NEWER))
  await logged()
  expect(prepare).not.toHaveBeenCalled()
  expect(log).toMatchObject([{ type: 'update-not-prepared', reason: 'red-run', commit: NEWER }])
})

it('logs no green run when the switch turns on before any run finished', async () => {
  state.settings.selfUpdate = false
  const { updates } = preparer()
  state.settings.selfUpdate = true
  updates.changed(state)
  await logged()
  expect(log).toEqual([{ type: 'update-no-green-run', at: expect.any(String) }])
})

it('keeps the record of a failed install while preparing the same update again', async () => {
  writeFileSync(join(updatesDir, 'install-failed'), NEWER)
  mkdirSync(join(updatesDir, OLD))
  const { updates } = preparer()
  updates.changed(finishRun('green', NEWER))
  await logged()
  expect(readdirSync(updatesDir).sort()).toEqual([NEWER, 'install-failed'])
})

it('removes a build whose start check failed and logs the reason', async () => {
  const { updates } = preparer({
    prepare: preparing((commit) => ({ kind: 'failed', commit, step: 'start', output: 'no window' }))
  })
  updates.changed(finishRun('green', NEWER))
  await logged()
  expect(log).toMatchObject([{ type: 'update-not-prepared', reason: 'start', detail: 'no window' }])
  expect(readdirSync(updatesDir)).toEqual([])
})

it('logs a preparation or a history check that threw, with its message', async () => {
  const threw = preparer({
    prepare: preparing(() => {
      throw new Error('disk full')
    })
  })
  threw.updates.changed(finishRun('green', NEWER))
  await logged()
  state = newOrchestrator('p', [])
  state.settings.selfUpdate = true
  const unknown = preparer({ isAncestor: () => Promise.reject(new Error('unknown commit')) })
  unknown.updates.changed(finishRun('green', NEWER))
  await logged(2)
  expect(log).toMatchObject([
    { type: 'update-not-prepared', reason: 'error', detail: 'disk full' },
    { type: 'update-not-prepared', reason: 'error', detail: 'unknown commit' }
  ])
  expect(unknown.prepare).not.toHaveBeenCalled()
  expect(readdirSync(updatesDir)).toEqual([])
})

it('prepares one at a time, then the newest green run', async () => {
  let finish: () => void = () => undefined
  const first = new Promise<void>((resolve) => (finish = resolve))
  const { updates, prepare } = preparer({
    prepare: preparing(async (commit) => {
      if (commit === NEWER) await first
      return ready(commit)
    })
  })
  updates.changed(finishRun('green', NEWER))
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
  updates.changed(finishRun('green', NEWEST))
  expect(prepare).toHaveBeenCalledOnce()
  finish()
  await logged(2)
  expect(log).toMatchObject([
    { type: 'update-prepared', commit: NEWER },
    { type: 'update-prepared', commit: NEWEST }
  ])
  expect(readdirSync(updatesDir)).toEqual([NEWEST])
})

it('prepares only a commit after both the running app and the prepared update', async () => {
  mkdirSync(join(updatesDir, NEWEST))
  const asked = vi.fn(inHistory)
  const { updates, prepare, report } = preparer({ isAncestor: asked })
  for (const commit of [NEWER, SIDE, OLD]) {
    const before = asked.mock.calls.length
    updates.changed(finishRun('green', commit))
    // The first base that is not an ancestor ends the look at once.
    await vi.waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(before))
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(prepare).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
  expect(log).toEqual([])
  expect(readdirSync(updatesDir)).toEqual([NEWEST])
})

it('on start, prepares a green run left unprepared but does not log an old red one again', async () => {
  finishRun('green', NEWER)
  preparer()
  await logged()
  expect(log).toMatchObject([{ type: 'update-prepared', commit: NEWER }])
  log = []
  finishRun('red', NEWEST)
  const { updates } = preparer()
  await afterEarlierOnes(updates)
  expect(log).toEqual([])
})

it('does nothing for another project or with the switch off', async () => {
  const other = preparer({ ownSource: false })
  other.updates.changed(finishRun('green', NEWER))
  await vi.waitFor(() => expect(other.looked).toHaveBeenCalled())
  await new Promise((resolve) => setImmediate(resolve))
  state.settings.selfUpdate = false
  const off = preparer()
  off.updates.changed(finishRun('green', NEWER))
  for (const { prepare, report } of [other, off]) {
    expect(prepare).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
  }
  expect(off.looked).not.toHaveBeenCalled()
  expect(log).toEqual([])
})

it('offers the prepared update with the count of tasks merged since the running app', async () => {
  state.tasks = [mergedAt('t1', OLD), mergedAt('t2', NEWER), mergedAt('t3', NEWEST)]
  const { updates, offered } = preparer()
  expect(updates.ready).toBeNull()
  updates.changed(finishRun('green', NEWEST))
  await vi.waitFor(() => expect(offered).toHaveBeenCalledOnce())
  expect(updates.ready).toEqual({ commit: NEWEST, tasks: 2 })
})

it('on start, offers the newest update prepared before the restart without logging, until the switch goes off', async () => {
  // An older one is left when removing it failed.
  mkdirSync(join(updatesDir, NEWEST))
  mkdirSync(join(updatesDir, NEWER))
  state.tasks = [mergedAt('t1', NEWER), mergedAt('t2', NEWEST)]
  finishRun('red', NEWEST)
  const { updates, offered, prepare } = preparer()
  await vi.waitFor(() => expect(updates.ready).toEqual({ commit: NEWEST, tasks: 2 }))
  expect(prepare).not.toHaveBeenCalled()
  expect(log).toEqual([])
  state.settings.selfUpdate = false
  updates.changed(state)
  expect(offered).toHaveBeenCalledTimes(2)
  expect(updates.ready).toBeNull()
})

it('offers nothing prepared that the running app already has or comes after', async () => {
  for (const commit of [RUNNING, OLD]) {
    rmSync(updatesDir, { recursive: true, force: true })
    mkdirSync(join(updatesDir, commit), { recursive: true })
    finishRun('red', NEWEST)
    const { updates, offered } = preparer()
    await afterEarlierOnes(updates)
    expect(offered).not.toHaveBeenCalled()
  }
})

it('counts the offered update again as task records change, and withdraws it with its project', async () => {
  state.tasks = [mergedAt('t1', NEWER)]
  const { updates, offered } = preparer()
  updates.changed(finishRun('green', NEWEST))
  await vi.waitFor(() => expect(updates.ready).toEqual({ commit: NEWEST, tasks: 1 }))
  state = { ...state, tasks: [...state.tasks, mergedAt('t2', NEWEST)] }
  updates.changed(state)
  expect(updates.ready).toEqual({ commit: NEWEST, tasks: 2 })
  updates.projectsAre(['p'])
  expect(offered).toHaveBeenCalledTimes(2)
  updates.projectsAre([])
  expect(offered).toHaveBeenCalledTimes(3)
  expect(updates.ready).toBeNull()
})
