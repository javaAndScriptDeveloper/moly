import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../../../src/main/store'
import { ChecksFiles } from '../../../src/main/work/checks-files'
import { flowSession } from '../../../src/main/work/flow-session'
import { SkillStats } from '../../../src/main/work/skill-stats'
import { countDone } from '../../../src/main/work/stats'
import { WorkPanel } from '../../../src/main/work/work-panel'
import {
  emptyChecks,
  markBuilt,
  reportCheck,
  reportFixes,
  startWork,
  stuck
} from '../../../src/main/work/work-items'
import { en } from '../../../src/renderer/src/strings/en'
import { t, tEnglish } from '../../../src/renderer/src/strings/t'
import type { PresetResult, SessionSkillFlow, WorkItem } from '../../../src/shared/types'
import { sessionOf, taskOf } from '../../fixtures/session'

const FLOW = { name: 'Build flow', skills: ['review'] }
const BUILDING = { title: 'Add a dark theme' }
const enqueue = vi.fn(async () => ({ queued: true }))
const PLACED = { changed: 1, skipped: 0, kept: 0, failed: [] }
const placeInSpace = vi.fn<(spaceId: string, names: string[]) => Promise<PresetResult>>()
const start = vi.fn(async () => undefined)
const itemChanged = vi.fn(async () => undefined)
const fixingTests = vi.fn(() => false)
let root: string
let store: StateStore
let checks: ChecksFiles
let stats: SkillStats
let panel: WorkPanel

// One work item whose review found an important remark and a minor one, both declined.
async function declinedWork(): Promise<void> {
  const started = startWork(undefined, 'flow', FLOW, { title: 'Add a dark theme' })
  const built = markBuilt(started.item, emptyChecks())
  const reported = reportCheck(
    built,
    emptyChecks(),
    {
      step: 'review',
      fresh: true,
      findings: [
        { where: 'a.ts', finding: 'A deleted space reopens', severity: 'blocker', scope: 'item' },
        { where: 'b.ts', finding: 'Rename the helper', severity: 'minor', scope: 'item' }
      ]
    },
    []
  )
  const fixed = reportFixes(reported.item, reported.checks, [
    { finding: 'F1', outcome: 'rejected', reason: 'Spaces are never deleted yet' },
    { finding: 'F2', outcome: 'rejected', reason: 'Not worth it' }
  ])
  await checks.update(
    'flow',
    () => ({ file: { items: { W1: { ...fixed.checks, counted: stats.today() } } }, result: 0 }),
    () => {}
  )
  await stats.update((total) => countDone(total, stats.today(), fixed.item, fixed.checks))
  store.update((state) => {
    state.sessions[0].work = { ...started.work, items: [fixed.item] }
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-work-panel-'))
  store = new StateStore(join(root, 'state.json'))
  store.update((state) => {
    state.projects = [
      {
        id: 'project',
        spaceId: 'space',
        name: 'App',
        slug: 'app',
        repoPath: '/app',
        secrets: [],
        overrides: {}
      }
    ]
    state.tasks = [taskOf('task')]
    state.sessions = [sessionOf('flow', { taskId: 'task', skillFlow: FLOW })]
  })
  checks = new ChecksFiles(store.checksDirectory)
  stats = new SkillStats(store.checksDirectory)
  panel = new WorkPanel({
    store,
    checks,
    stats,
    sessions: { enqueue },
    checkers: { start },
    fixingTests,
    placeInSpace,
    itemChanged
  })
  enqueue.mockClear()
  start.mockClear()
  itemChanged.mockClear()
  fixingTests.mockReset().mockReturnValue(false)
  placeInSpace.mockReset().mockResolvedValue(PLACED)
})
afterEach(async () => {
  await store.flush().catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

describe('reading the checks', () => {
  it('returns each item’s remarks, and nothing for a session without work', async () => {
    expect(await panel.read('flow')).toEqual({})
    await declinedWork()
    const read = await panel.read('flow')
    expect(
      read.W1[0].remarks.map(({ id, outcome, important }) => [id, outcome, important])
    ).toEqual([
      ['F1', 'declined', true],
      ['F2', 'declined', false]
    ])
  })
})

describe('Fix it anyway', () => {
  it('queues the remark to the agent and stops showing it', async () => {
    await declinedWork()
    await panel.fixAnyway('flow', 'W1', 'F1')
    expect(enqueue).toHaveBeenCalledWith('flow', {
      origin: 'message',
      startsTurn: true,
      text: 'Fix remark F1 of work item W1 (Add a dark theme) after all. The remark: A deleted space reopens\nThen report your new decision for it with report_fixes.'
    })
    expect(store.get().sessions[0].work?.items[0]).not.toHaveProperty('importantDeclined')
    expect((await panel.read('flow')).W1[0].remarks[0].dismissed).toBe(true)
  })

  it('moves one count from declined to fixed on the day the item was counted, once', async () => {
    await declinedWork()
    await panel.fixAnyway('flow', 'W1', 'F1')
    await panel.fixAnyway('flow', 'W1', 'F1')
    expect(await stats.totals()).toMatchObject([
      { skill: 'review', items: 1, remarks: 2, fixed: 1, declined: 1 }
    ])
  })

  it('moves no second count when the agent declines the same remark again', async () => {
    await declinedWork()
    await panel.fixAnyway('flow', 'W1', 'F1')
    await checks.update(
      'flow',
      (file) => {
        const current = file.items.W1
        const { outcome, reason } = current.decisions.F1
        const again = { outcome, reason }
        return {
          file: { items: { W1: { ...current, decisions: { ...current.decisions, F1: again } } } },
          result: 0
        }
      },
      () => {}
    )
    await panel.fixAnyway('flow', 'W1', 'F1')
    expect(await stats.totals()).toMatchObject([{ fixed: 1, declined: 1 }])
  })

  it('still asks the agent when the totals cannot be updated', async () => {
    await declinedWork()
    await writeFile(join(store.checksDirectory, 'stats.json'), 'not json')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await panel.fixAnyway('flow', 'W1', 'F1')
    expect(enqueue).toHaveBeenCalledOnce()
  })

  it('does not count an item that was done before it was counted', async () => {
    await declinedWork()
    await checks.update(
      'flow',
      (file) => {
        const { reports, decisions, nextFinding } = file.items.W1
        const older = { reports, decisions, nextFinding }
        return { file: { items: { W1: older } }, result: 0 }
      },
      () => {}
    )
    await stats.update(() => ({ days: {} }))
    await panel.dismiss('flow', 'W1')
    expect(await stats.totals()).toEqual([])
  })

  it('refuses a remark that was not declined, and queues nothing', async () => {
    await declinedWork()
    await expect(panel.fixAnyway('flow', 'W1', 'F9')).rejects.toThrow('F9 was not declined')
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('refuses a session that is no longer live', async () => {
    await declinedWork()
    store.update((state) => {
      state.sessions[0].supersededBy = 'next'
    })
    await expect(panel.fixAnyway('flow', 'W1', 'F1')).rejects.toThrow(
      'This session is no longer active.'
    )
  })
})

describe('Dismiss', () => {
  it('clears what needed a look and keeps the decisions', async () => {
    await declinedWork()
    await panel.dismiss('flow', 'W1')
    const item = store.get().sessions[0].work?.items[0]
    expect(item).not.toHaveProperty('importantDeclined')
    expect(item?.counts.rejected).toBe(2)
  })

  it('silences a stuck item', async () => {
    await declinedWork()
    store.update((state) => {
      const work = state.sessions[0].work
      if (work) work.items[0].state = 'stuck'
    })
    await panel.dismiss('flow', 'W1')
    expect(store.get().sessions[0].work?.items[0].dismissed).toBe(true)
  })
})

describe('Check these changes', () => {
  it('queues a prompt naming the files and leaves the list for the next work item', async () => {
    store.update((state) => {
      state.sessions[0].work = { chain: 'flow', items: [], unchecked: ['src/a.ts', 'src/b.ts'] }
    })
    await panel.checkUnchecked('flow')
    expect(enqueue).toHaveBeenCalledWith('flow', {
      origin: 'message',
      startsTurn: true,
      text: 'These files changed outside any work item: src/a.ts, src/b.ts. Open a work item for them with start_work, then call work_built and run its checks.'
    })
    expect(store.get().sessions[0].work?.unchecked).toHaveLength(2)
  })

  it('names the first twenty files and counts the rest', async () => {
    const files = Array.from({ length: 23 }, (_, index) => `f${index}.ts`)
    store.update((state) => {
      state.sessions[0].work = { chain: 'flow', items: [], unchecked: files }
    })
    await panel.checkUnchecked('flow')
    const [, input] = enqueue.mock.calls[0] as unknown as [string, { text: string }]
    expect(input.text).toContain('f19.ts and 3 more.')
    expect(input.text).not.toContain('f20.ts')
  })

  it('refuses when there is nothing unchecked', async () => {
    await expect(panel.checkUnchecked('flow')).rejects.toThrow('no unchecked changes')
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe('changing the skill flow', () => {
  it('applies it to the session, steps an item being built, and queues one line', async () => {
    store.update((state) => {
      state.sessions[0].work = startWork(undefined, 'flow', FLOW, BUILDING).work
    })
    await panel.editFlow('flow', ['review', 'security-review'])
    const session = store.get().sessions[0]
    expect(session.skillFlow).toEqual({
      name: 'Build flow',
      skills: ['review', 'security-review']
    })
    expect(session.work?.items[0].steps.map(({ skill }) => skill)).toEqual([
      'review',
      'security-review'
    ])
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledWith('flow', {
      origin: 'message',
      startsTurn: false,
      text: 'The skill flow for this session changed: security-review added after review. Steps now: review, security-review, fixes. Work items whose checks have started keep their steps.'
    })
  })

  it('queues nothing when the skills are the same', async () => {
    await panel.editFlow('flow', ['review'])
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('places only the added skills in the session’s space before saving the flow', async () => {
    placeInSpace.mockImplementation(async () => {
      expect(store.get().sessions[0].skillFlow?.skills).toEqual(['review'])
      return { ...PLACED, kept: 1 }
    })
    const result = await panel.editFlow('flow', ['security-review', 'review'])
    expect(placeInSpace).toHaveBeenCalledExactlyOnceWith('space', ['security-review'])
    expect(result).toEqual({ ...PLACED, kept: 1 })
    expect(store.get().sessions[0].skillFlow?.skills).toEqual(['security-review', 'review'])
  })

  it('applies the edit to the work as it is once placement is done', async () => {
    placeInSpace.mockImplementation(async () => {
      store.update((state) => {
        state.sessions[0].work = startWork(undefined, 'flow', FLOW, BUILDING).work
      })
      return PLACED
    })
    await panel.editFlow('flow', ['review', 'security-review'])
    expect(store.get().sessions[0].work?.items[0].steps.map(({ skill }) => skill)).toEqual([
      'review',
      'security-review'
    ])
  })

  it('keeps a flow turned off while its added skills were being placed', async () => {
    placeInSpace.mockImplementation(async () => {
      await panel.turnOff('flow')
      return PLACED
    })
    await expect(panel.editFlow('flow', ['review', 'qa'])).rejects.toThrow('no longer active')
    expect(store.get().sessions[0]).not.toHaveProperty('skillFlow')
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('refuses a session whose project has no space', async () => {
    store.update((state) => {
      state.projects = []
    })
    await expect(panel.editFlow('flow', ['review', 'qa'])).rejects.toThrow('no space')
    expect(store.get().sessions[0].skillFlow).toEqual(FLOW)
  })

  it('places nothing when skills are only removed or reordered', async () => {
    store.update((state) => {
      state.sessions[0].skillFlow = { name: 'Build flow', skills: ['review', 'qa'] }
    })
    expect(await panel.editFlow('flow', ['qa', 'review'])).toBeNull()
    expect(await panel.editFlow('flow', ['qa'])).toBeNull()
    expect(placeInSpace).not.toHaveBeenCalled()
  })

  it('leaves the flow and work untouched and names the reason when a skill cannot be placed', async () => {
    store.update((state) => {
      state.sessions[0].work = startWork(undefined, 'flow', FLOW, BUILDING).work
    })
    const before = store.get().sessions[0]
    placeInSpace.mockResolvedValue({
      ...PLACED,
      changed: 0,
      failed: [{ path: '/space/skills/security-review', message: 'not in the library' }]
    })
    await expect(panel.editFlow('flow', ['review', 'security-review'])).rejects.toThrow(
      '/space/skills/security-review: not in the library'
    )
    expect(store.get().sessions[0].skillFlow).toEqual(before.skillFlow)
    expect(store.get().sessions[0].work).toEqual(before.work)
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('refuses a session that has no skill flow', async () => {
    store.update((state) => {
      delete state.sessions[0].skillFlow
    })
    await expect(panel.editFlow('flow', ['review'])).rejects.toThrow('no longer active')
  })
})

describe('turning the skill flow off', () => {
  it('keeps an open item running under the flow until it is done, then the session has none', async () => {
    store.update((state) => {
      state.sessions[0].work = startWork(undefined, 'flow', FLOW, BUILDING).work
    })
    await panel.turnOff('flow')
    const session = store.get().sessions[0]
    expect(session).not.toHaveProperty('skillFlow')
    expect(flowSession(store.get(), 'flow')?.flow).toEqual(FLOW)
    await expect(panel.turnOff('flow')).rejects.toThrow('already off')
    store.update((state) => {
      const item = state.sessions[0].work?.items[0]
      if (item) item.state = 'done'
    })
    expect(flowSession(store.get(), 'flow')).toBeNull()
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe('restoring lost work tools', () => {
  it('gives open items a flow from their own steps, never fresh, and asks the agent once', async () => {
    store.update((state) => {
      const session = state.sessions[0]
      const opened = startWork(undefined, 'flow', { ...FLOW, fresh: {} }, BUILDING)
      session.work = { ...opened.work, items: [markBuilt(opened.item, emptyChecks())] }
      delete session.skillFlow
    })
    expect(flowSession(store.get(), 'flow')).toBeNull()
    await panel.restore('flow')
    expect(flowSession(store.get(), 'flow')?.flow).toEqual({
      name: en.work.restoredFlow,
      skills: ['review']
    })
    expect(store.get().sessions[0]).not.toHaveProperty('skillFlow')
    expect(enqueue).toHaveBeenCalledExactlyOnceWith('flow', {
      origin: 'message',
      text: tEnglish('work.restored', { items: 'W1' }),
      startsTurn: true
    })
    await expect(panel.restore('flow')).rejects.toThrow(t('work.notLost'))
    expect(enqueue).toHaveBeenCalledTimes(1)
  })
})

const TWO_STEPS = { name: 'Build flow', skills: ['review', 'audit'] }

// W1 is stuck after its review reported one remark; its audit never reported.
async function stuckWork(flow: SessionSkillFlow = TWO_STEPS): Promise<void> {
  const started = startWork(undefined, 'flow', flow, BUILDING)
  const reported = reportCheck(
    markBuilt(started.item, emptyChecks()),
    emptyChecks(),
    {
      step: 'review',
      fresh: true,
      findings: [{ where: 'a.ts', finding: 'A space reopens', severity: 'major', scope: 'item' }]
    },
    []
  )
  await checks.update(
    'flow',
    () => ({ file: { items: { W1: reported.checks } }, result: 0 }),
    () => {}
  )
  store.update((state) => {
    state.sessions[0].skillFlow = flow
    state.sessions[0].work = {
      ...started.work,
      items: [stuck(reported.item, 'the check did not report', 'check-could-not-run')]
    }
  })
}

// The session lost its work tools: its items run under no flow.
function toolsLost(): void {
  store.update((state) => {
    const session = state.sessions[0]
    delete session.skillFlow
    if (session.work) delete session.work.flow
  })
}

function itemW1(): WorkItem | undefined {
  return store.get().sessions[0].work?.items[0]
}

describe('Run again', () => {
  it('asks the builder to run the step again and wakes its task', async () => {
    await stuckWork()
    await panel.runStepAgain('flow', 'W1', 'audit')
    expect(itemW1()?.state).toBe('checking')
    expect(enqueue).toHaveBeenCalledWith('flow', {
      origin: 'message',
      startsTurn: true,
      text: 'Run the audit check on “Add a dark theme” again and report what it finds with report_check, item "W1" and step "audit"; an empty list means it found nothing.'
    })
    expect(start).not.toHaveBeenCalled()
    expect(itemChanged).toHaveBeenCalledWith('flow')
  })

  it('starts the checker again in a flow that checks apart, unless a live one holds the step', async () => {
    await stuckWork({ ...TWO_STEPS, fresh: {} })
    await panel.runStepAgain('flow', 'W1', 'audit')
    expect(start).toHaveBeenCalledWith('flow', 'W1')
    expect(enqueue).not.toHaveBeenCalled()
    start.mockClear()
    store.update((state) => {
      state.sessions.push(
        sessionOf('checker', {
          taskId: 'task',
          status: 'running',
          checker: { chain: 'flow', item: 'W1', step: 'audit', reminders: 0 }
        })
      )
    })
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow(
      'audit is still running in its own session.'
    )
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses a step that already reported', async () => {
    await stuckWork()
    await expect(panel.runStepAgain('flow', 'W1', 'review')).rejects.toThrow(
      'review is not waiting for a report'
    )
    expect(itemW1()?.state).toBe('stuck')
  })

  it('refuses while failed tests are being fixed, leaving the item stuck', async () => {
    await stuckWork({ ...TWO_STEPS, fresh: {} })
    fixingTests.mockReturnValue(true)
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow(
      'only the tests check that fix'
    )
    expect(itemW1()?.state).toBe('stuck')
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses an item that is done or closed', async () => {
    await stuckWork()
    await panel.closeItem('flow', 'W1')
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow(
      'W1 is already done, so there is nothing to run again.'
    )
    expect(itemW1()).toMatchObject({ state: 'done', closed: true })
  })

  it('still wakes the task when the builder cannot be told', async () => {
    await stuckWork()
    enqueue.mockRejectedValueOnce(new Error('queue full'))
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow('queue full')
    expect(itemW1()?.state).toBe('checking')
    expect(itemChanged).toHaveBeenCalledWith('flow')
  })

  it('refuses a session that lost its work tools', async () => {
    await stuckWork()
    toolsLost()
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow(
      'This session can no longer report checks'
    )
    expect(itemW1()?.state).toBe('stuck')
  })
})

describe('Skip and close', () => {
  it('skips the last waiting step, sends the remarks to decide, and undoes the skip', async () => {
    await stuckWork()
    await panel.skipStep('flow', 'W1', 'audit')
    expect(itemW1()?.steps.map(({ status }) => status)).toEqual(['passed', 'skipped'])
    expect(enqueue).toHaveBeenCalledWith('flow', {
      origin: 'message',
      startsTurn: true,
      text: expect.stringContaining('F1 · a.ts: A space reopens')
    })
    expect(itemChanged).toHaveBeenCalledWith('flow')
    await panel.unskipStep('flow', 'W1', 'audit')
    expect(itemW1()?.steps.map(({ status }) => status)).toEqual(['passed', 'waiting'])
    expect(itemChanged).toHaveBeenCalledTimes(2)
  })

  it('tells the builder nothing while another step still waits', async () => {
    await stuckWork({ name: 'Build flow', skills: ['review', 'audit', 'lint'] })
    await panel.skipStep('flow', 'W1', 'audit')
    expect(itemW1()?.steps.map(({ status }) => status)).toEqual(['passed', 'skipped', 'waiting'])
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('skips and closes in a session that lost its work tools, telling its agent nothing', async () => {
    await stuckWork()
    toolsLost()
    await panel.skipStep('flow', 'W1', 'audit')
    await panel.unskipStep('flow', 'W1', 'audit')
    await panel.closeItem('flow', 'W1')
    expect(itemW1()).toMatchObject({ state: 'done', closed: true })
    await panel.reopenItem('flow', 'W1')
    expect(itemW1()?.state).toBe('checking')
    expect(itemW1()).not.toHaveProperty('closed')
    expect(enqueue).not.toHaveBeenCalled()
    expect(itemChanged).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['removed', { removing: true }],
    ['archived', { archivedAt: '2026-12-01T00:00:00.000Z' }],
    ['handed on', { supersededBy: 'next' }]
  ])('refuses a %s session', async (_, patch) => {
    await stuckWork()
    store.update((state) => {
      Object.assign(state.sessions[0], patch)
    })
    await expect(panel.skipStep('flow', 'W1', 'audit')).rejects.toThrow('no longer active')
    await expect(panel.closeItem('flow', 'W1')).rejects.toThrow('no longer active')
    await expect(panel.runStepAgain('flow', 'W1', 'audit')).rejects.toThrow('no longer active')
    expect(itemChanged).not.toHaveBeenCalled()
  })
})

it('never mentions accounts, switches or limits to the agent', async () => {
  await declinedWork()
  store.update((state) => {
    const work = state.sessions[0].work
    if (work) work.unchecked = ['a.ts']
  })
  await panel.fixAnyway('flow', 'W1', 'F1')
  await panel.checkUnchecked('flow')
  await panel.editFlow('flow', ['review', 'security-review'])
  await stuckWork()
  await panel.runStepAgain('flow', 'W1', 'audit')
  await panel.skipStep('flow', 'W1', 'audit')
  for (const [, input] of enqueue.mock.calls as unknown as [string, { text: string }][])
    expect(input.text).not.toMatch(/account|switch|limit/i)
})
