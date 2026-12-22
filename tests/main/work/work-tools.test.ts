import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { LoopbackServer } from '../../../src/main/comms/loopback-server'
import { MolylabMcp } from '../../../src/main/comms/molylab-mcp'
import { StateStore } from '../../../src/main/store'
import { ChecksFiles } from '../../../src/main/work/checks-files'
import { SkillStats } from '../../../src/main/work/skill-stats'
import { carriedWork } from '../../../src/main/work/chain'
import { WorkTools, type WorkToolsDeps } from '../../../src/main/work/work-tools'
import { en } from '../../../src/renderer/src/strings/en'
import { t } from '../../../src/renderer/src/strings/t'
import { sessionOf, taskOf } from '../../fixtures/session'

const WORK_TOOLS = ['report_check', 'report_fixes', 'start_work', 'work_built', 'work_status']
const FLOW = { name: 'Build flow', skills: ['review', 'audit'] }
const finding = (scope = 'item'): Record<string, string> => ({
  where: 'src/space.ts:12',
  finding: 'The last space is not saved when the window closes',
  severity: 'major',
  scope
})

let root: string
let server: LoopbackServer
let mcp: MolylabMcp
let store: StateStore
let checks: ChecksFiles
let stats: SkillStats
let checkers: {
  start: Mock<(ownerId: string, itemId: string) => Promise<void>>
  reported: Mock<WorkToolsDeps['checkers']['reported']>
}
const clients: Client[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-work-tools-'))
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
    state.sessions = [
      sessionOf('flow', { taskId: 'task', skillFlow: FLOW }),
      sessionOf('plain', { taskId: 'task' })
    ]
  })
  checks = new ChecksFiles(store.checksDirectory)
  stats = new SkillStats(store.checksDirectory)
  server = new LoopbackServer()
  await server.start()
  mcp = new MolylabMcp({ server, store, sessions: { transcriptSnapshot: () => [] } })
  checkers = { start: vi.fn(async () => {}), reported: vi.fn(async () => {}) }
  new WorkTools({ store, checks, stats, checkers, head: async () => 'c1' }).register(mcp)
})
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  await server.stop()
  await store.flush().catch(() => undefined)
  await rm(root, { recursive: true, force: true })
})

async function connect(sessionId = 'flow'): Promise<Client> {
  const auth = mcp.issueToken(sessionId)
  const client = new Client({ name: 'test', version: '1' })
  clients.push(client)
  await client.connect(
    new StreamableHTTPClientTransport(new URL(auth.url), {
      requestInit: { headers: { Authorization: `Bearer ${auth.token}` } }
    })
  )
  return client
}

const texts: string[] = []
async function call(
  name: string,
  args: Record<string, unknown> = {},
  sessionId = 'flow'
): Promise<{ error: string } | Record<string, unknown>> {
  const result = await (await connect(sessionId)).callTool({ name, arguments: args })
  const text = (result.content as { type: string; text: string }[])[0].text
  texts.push(text)
  return result.isError ? { error: text } : (JSON.parse(text) as Record<string, unknown>)
}

const item = (): ReturnType<typeof store.get>['sessions'][number]['work'] =>
  store.get().sessions.find(({ id }) => id === 'flow')?.work

describe('work item tools', () => {
  it('are offered only to a session with a skill flow that is still live', async () => {
    const offered = async (id: string): Promise<string[]> =>
      (await (await connect(id)).listTools()).tools
        .map(({ name }) => name)
        .filter((name) => WORK_TOOLS.includes(name))
        .sort()
    expect(await offered('flow')).toEqual(WORK_TOOLS)
    expect(await offered('plain')).toEqual([])
    expect(await call('start_work', { title: 'X' }, 'plain')).toEqual({
      error: en.comms.toolUnavailable
    })
    store.update((state) => {
      state.sessions[0].supersededBy = 'plain'
    })
    expect(await offered('flow')).toEqual([])
  })

  it('stay listed when open items lost their flow, and each refuses with why', async () => {
    await call('start_work', { title: 'Add a dark theme' })
    await call('work_built', { item: 'W1' })
    store.update((state) => {
      delete state.sessions[0].skillFlow
    })
    const tools = (await (await connect()).listTools()).tools.map(({ name }) => name)
    expect(WORK_TOOLS.every((name) => tools.includes(name))).toBe(true)
    const lost = { error: t('work.lostTools', { items: 'W1' }) }
    expect(
      await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [] })
    ).toEqual(lost)
    expect(await call('work_status')).toEqual(lost)
    expect(await call('start_work', { title: 'Next' })).toEqual(lost)
  })

  it('note when each accepted report came in, and not on opening, repeating or refusals', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const lastReportAt = (): string | undefined => item()?.items[0].lastReportAt
    try {
      vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'))
      await call('start_work', { title: 'Add a dark theme' })
      expect(lastReportAt()).toBeUndefined()
      await call('work_built', { item: 'W1' })
      expect(lastReportAt()).toBe('2026-12-21T10:00:00.000Z')
      vi.setSystemTime(new Date('2026-12-21T10:05:00.000Z'))
      await call('work_built', { item: 'W1' })
      expect(
        await call('report_check', { item: 'W1', step: 'nope', fresh: true, findings: [] })
      ).toHaveProperty('error')
      expect(lastReportAt()).toBe('2026-12-21T10:00:00.000Z')
      vi.setSystemTime(new Date('2026-12-21T10:07:00.000Z'))
      await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [finding()] })
      expect(lastReportAt()).toBe('2026-12-21T10:07:00.000Z')
      await call('report_check', { item: 'W1', step: 'audit', fresh: true, findings: [] })
      vi.setSystemTime(new Date('2026-12-21T10:09:00.000Z'))
      await call('report_fixes', {
        item: 'W1',
        decisions: [{ finding: 'F1', outcome: 'rejected', reason: 'Not now' }]
      })
      expect(lastReportAt()).toBe('2026-12-21T10:09:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })

  it('take a work item through its checks and fixes to done, keeping texts out of state.json', async () => {
    expect(await call('start_work', { title: 'Add a dark theme', ticket: 'ENG-20' })).toEqual({
      item: 'W1',
      steps: ['review', 'audit']
    })
    expect(item()?.items[0]).toMatchObject({ state: 'building', ticket: 'ENG-20' })
    expect(await call('work_built', { item: 'W1' })).toMatchObject({
      state: 'checking',
      stepsLeft: ['review', 'audit']
    })
    expect(
      await call('report_check', {
        item: 'W1',
        step: 'review',
        fresh: true,
        findings: [finding(), finding('repo')]
      })
    ).toMatchObject({
      findings: [
        { id: 'F1', where: 'src/space.ts:12' },
        { id: 'F2', where: 'src/space.ts:12' }
      ],
      stepsLeft: ['audit', 'fixes']
    })
    expect(
      await call('report_check', { item: 'W1', step: 'audit', fresh: false, findings: [] })
    ).toMatchObject({ stepsLeft: ['fixes'] })
    expect(
      await call('report_fixes', {
        item: 'W1',
        decisions: [{ finding: 'F1', outcome: 'applied', change: 'Saved on close' }]
      })
    ).toMatchObject({ state: 'done', stepsLeft: [], undecided: [] })
    expect(item()?.items[0]).toMatchObject({
      state: 'done',
      fixes: 'passed',
      steps: [
        { skill: 'review', status: 'passed', findings: 2 },
        { skill: 'audit', status: 'self-check', findings: 0 }
      ],
      counts: { found: 2, outside: 1, applied: 1, rejected: 0 }
    })
    await store.flush()
    expect(await readFile(join(root, 'state.json'), 'utf8')).not.toContain('Saved on close')
    const saved = await readFile(join(root, 'checks', 'flow.json'), 'utf8')
    expect(saved).toContain('Saved on close')
    expect(saved).toContain('The last space is not saved')
  })

  it('count a work item once, when it first reaches done, and not again when a step is reported again', async () => {
    await call('start_work', { title: 'Add a dark theme' })
    await call('work_built', { item: 'W1' })
    await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [finding()] })
    await call('report_check', { item: 'W1', step: 'audit', fresh: false, findings: [] })
    expect(await stats.totals()).toEqual([])
    await call('report_fixes', {
      item: 'W1',
      decisions: [{ finding: 'F1', outcome: 'rejected', reason: 'Not now' }]
    })
    const once = [
      { skill: 'review', items: 1, remarks: 1, outside: 0, fixed: 0, declined: 1, selfChecks: 0 },
      { skill: 'audit', items: 1, remarks: 0, outside: 0, fixed: 0, declined: 0, selfChecks: 1 }
    ]
    expect(await stats.totals()).toEqual(once)
    await call('report_check', { item: 'W1', step: 'audit', fresh: true, findings: [] })
    await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [finding()] })
    await call('report_fixes', {
      item: 'W1',
      decisions: [{ finding: 'F2', outcome: 'applied', change: 'Saved' }]
    })
    expect(await stats.totals()).toEqual(once)
  })

  it('refuse with messages the agent can act on, and change nothing', async () => {
    await call('start_work', { title: 'One' })
    expect(await call('work_built', { item: 'W7' })).toEqual({
      error: 'There is no work item W7. Work items: W1.'
    })
    expect(
      await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [] })
    ).toEqual({
      error: 'W1 is still being built. Call work_built for it before reporting checks or fixes.'
    })
    await call('work_built', { item: 'W1' })
    expect(
      await call('report_check', { item: 'W1', step: 'lint', fresh: true, findings: [] })
    ).toEqual({ error: 'lint is not a step of W1. Its steps: review, audit.' })
    await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [finding()] })
    expect(
      await call('report_fixes', {
        item: 'W1',
        decisions: [{ finding: 'F1', outcome: 'applied', change: 'x' }]
      })
    ).toEqual({ error: 'Report every check of W1 before its fixes. Not reported yet: audit.' })
    const tooMany = await call('report_check', {
      item: 'W1',
      step: 'audit',
      fresh: true,
      findings: Array.from({ length: 51 }, () => finding())
    })
    expect(tooMany).toMatchObject({ error: expect.stringContaining('Report at most 50 findings') })
    const tooLong = await call('report_check', {
      item: 'W1',
      step: 'audit',
      fresh: true,
      findings: [{ ...finding(), finding: 'x'.repeat(1001) }]
    })
    expect(tooLong).toMatchObject({
      error: expect.stringContaining('Keep each text to at most 1000 characters')
    })
    expect(item()?.items[0]).toMatchObject({
      state: 'checking',
      steps: [
        { skill: 'review', status: 'passed', findings: 1 },
        { skill: 'audit', status: 'waiting', findings: 0 }
      ]
    })
  })

  it('work_status returns the rules and what each item still needs', async () => {
    await call('start_work', { title: 'One' })
    await call('start_work', { title: 'Two' })
    await call('work_built', { item: 'W2' })
    await call('report_check', { item: 'W2', step: 'review', fresh: true, findings: [finding()] })
    const all = await call('work_status')
    expect(all).toMatchObject({
      rules: [
        en.work.preamble.items,
        'Every work item passes these steps in this order: review, audit, fixes.',
        en.work.preamble.checks,
        en.work.preamble.fixes
      ]
    })
    expect((all as { items: { id: string }[] }).items.map(({ id }) => id)).toEqual(['W1', 'W2'])
    expect(await call('work_status', { item: 'W2' })).toMatchObject({
      items: [
        {
          id: 'W2',
          state: 'checking',
          stepsLeft: ['audit', 'fixes'],
          undecided: [{ id: 'F1', where: 'src/space.ts:12', severity: 'major' }]
        }
      ]
    })
  })

  it('a successor keeps the work items and writes to the same checks file', async () => {
    await call('start_work', { title: 'One' })
    await call('work_built', { item: 'W1' })
    store.update((state) => {
      const old = state.sessions[0]
      state.sessions.push({ ...sessionOf('next', { taskId: 'task' }), ...carriedWork(old) })
      old.supersededBy = 'next'
    })
    expect(await call('work_built', { item: 'W1' })).toEqual({ error: en.comms.toolUnavailable })
    await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [] }, 'next')
    expect(store.get().sessions.find(({ id }) => id === 'next')?.work).toMatchObject({
      chain: 'flow',
      items: [{ steps: [{ status: 'passed' }, { status: 'waiting' }] }]
    })
    expect(Object.keys((await checks.read('flow')).items)).toEqual(['W1'])
  })

  it('never mention accounts, switches or limits to the agent', async () => {
    const tools = (await (await connect()).listTools()).tools.filter(({ name }) =>
      WORK_TOOLS.includes(name)
    )
    for (const tool of tools) expect(tool.description).not.toMatch(/account|switch|limit/i)
    await call('start_work', { title: 'One' })
    await call('report_check', { item: 'W1', step: 'review', fresh: true, findings: [] })
    await call('work_built', { item: 'W9' })
    await call('report_check', {
      item: 'W1',
      step: 'review',
      fresh: true,
      findings: Array.from({ length: 51 }, () => finding())
    })
    await call('start_work', { title: 'X' }, 'plain')
    for (const text of texts) expect(text).not.toMatch(/account|switch|limit/i)
  })
})

describe('checks in fresh sessions', () => {
  const role = { chain: 'flow', item: 'W1', step: 'review', reminders: 0 }

  beforeEach(async () => {
    store.update((state) => {
      const flow = state.sessions[0]
      flow.skillFlow = { ...FLOW, fresh: {} }
      state.sessions.push(
        sessionOf('checker', { taskId: 'task', checker: role, spawnedBySessionId: 'flow' })
      )
    })
    await call('start_work', { title: 'Add a dark theme' })
  })

  it('work_built asks for checker sessions; the builder may not report the checks itself', async () => {
    await call('work_built', { item: 'W1' })
    expect(checkers.start).toHaveBeenCalledWith('flow', 'W1')
    expect(
      await call('report_check', { item: 'W1', step: 'audit', fresh: true, findings: [] })
    ).toEqual({ error: t('work.checkedApart', { step: 'audit', item: 'W1' }) })
  })

  it('a checker sees only report_check and reports its step on the builder item, marked fresh', async () => {
    await call('work_built', { item: 'W1' })
    const before = Date.now()
    const tools = (await (await connect('checker')).listTools()).tools.map(({ name }) => name)
    expect(tools).toEqual(['report_check'])
    expect(await call('list_sessions', {}, 'checker')).toEqual({
      error: t('comms.toolUnavailable')
    })
    expect(
      await call(
        'report_check',
        { item: 'W1', step: 'review', fresh: false, findings: [finding()] },
        'checker'
      )
    ).toEqual({ findings: [{ id: 'F1', where: 'src/space.ts:12' }] })
    expect(item()?.items[0].steps[0]).toEqual({ skill: 'review', status: 'passed', findings: 1 })
    expect(Date.parse(item()?.items[0].lastReportAt ?? '')).toBeGreaterThanOrEqual(before)
    expect(checkers.reported).toHaveBeenCalledWith(
      'checker',
      'flow',
      expect.objectContaining({ item: expect.objectContaining({ id: 'W1' }) })
    )
  })

  it('a checker that could not run stops the item with its reason, and only with no findings', async () => {
    await call('work_built', { item: 'W1' })
    const stop = { item: 'W1', step: 'review', fresh: true, couldNotRun: 'the skill is missing' }
    expect(await call('report_check', { ...stop, findings: [finding()] }, 'checker')).toEqual({
      error: t('work.checker.couldNotRunWithFindings')
    })
    expect(await call('report_check', { ...stop, findings: [] }, 'flow')).toEqual({
      error: t('work.checker.couldNotRunOnlyChecker')
    })
    expect(
      await call('report_check', { ...stop, couldNotRun: 'x'.repeat(301), findings: [] }, 'checker')
    ).toHaveProperty('error')
    expect(item()?.items[0].state).toBe('checking')
    expect(await call('report_check', { ...stop, findings: [] }, 'checker')).toEqual({
      findings: []
    })
    expect(item()?.items[0]).toMatchObject({
      state: 'stuck',
      stuckReason: t('work.checker.couldNotRun', {
        skill: 'review',
        reason: 'the skill is missing'
      }),
      stuckKind: 'check-could-not-run',
      steps: [
        { skill: 'review', status: 'waiting', findings: 0 },
        { skill: 'audit', status: 'waiting', findings: 0 }
      ]
    })
    expect(checkers.reported).toHaveBeenCalledOnce()
  })

  it('records the commit when the last check comes in, and opens a re-check from it', async () => {
    store.update((state) => {
      state.sessions[2].checker = { ...role, step: 'audit' }
      state.sessions.push(
        sessionOf('second', {
          taskId: 'task',
          checker: role,
          spawnedBySessionId: 'flow'
        })
      )
    })
    await call('work_built', { item: 'W1' })
    await call(
      'report_check',
      { item: 'W1', step: 'review', fresh: true, findings: [finding()] },
      'second'
    )
    expect(item()?.items[0].checkedAt).toBeUndefined()
    await call('report_check', { item: 'W1', step: 'audit', fresh: true, findings: [] }, 'checker')
    expect(item()?.items[0].checkedAt).toBe('c1')
    await call('report_fixes', {
      item: 'W1',
      decisions: [{ finding: 'F1', outcome: 'applied', change: 'saved on close' }]
    })
    expect(await call('start_work', { title: 'Ignored', recheck: 'W1' })).toEqual({
      item: 'W2',
      steps: ['recheck']
    })
    expect(item()?.items[1]).toMatchObject({
      title: t('work.recheck.title', { title: 'Add a dark theme' }),
      recheck: { commit: 'c1', remarks: [expect.objectContaining({ id: 'F1' })] }
    })
  })

  it('refuses a re-check before the checks have a commit, and where checks are not in separate sessions', async () => {
    expect(await call('start_work', { title: 'Again', recheck: 'W1' })).toEqual({
      error: t('work.recheck.notChecked', { item: 'W1' })
    })
    store.update((state) => {
      state.sessions[0].skillFlow = FLOW
    })
    expect(await call('start_work', { title: 'Again', recheck: 'W1' })).toEqual({
      error: t('work.recheck.unavailable')
    })
  })

  it("a checker's remark that another item already decided carries that decision, uncounted", async () => {
    await call('work_built', { item: 'W1' })
    const decided = {
      reports: {
        review: {
          fresh: true,
          findings: [
            {
              id: 'F1',
              where: 'src/space.ts:12',
              finding: 'The last space is not saved when the window closes',
              severity: 'major' as const,
              scope: 'item' as const
            }
          ]
        }
      },
      decisions: { F1: { outcome: 'applied' as const, change: 'Saved on close' } },
      nextFinding: 2
    }
    await checks.update(
      'flow',
      (file) => ({ file: { items: { ...file.items, W2: decided } }, result: null }),
      () => {}
    )
    await call(
      'report_check',
      {
        item: 'W1',
        step: 'review',
        fresh: true,
        findings: [finding(), { ...finding(), where: 'src/space.ts:13' }]
      },
      'checker'
    )
    expect((await checks.read('flow')).items['W1'].decisions).toEqual({
      F1: { outcome: 'applied', change: 'Saved on close', carried: true }
    })
    expect(item()?.items[0]).toMatchObject({
      fixes: 'waiting',
      counts: { found: 2, outside: 0, applied: 0, rejected: 0 }
    })
  })

  it('a checker may not report another step or item, and nothing changes', async () => {
    await call('start_work', { title: 'Another' })
    await call('work_built', { item: 'W1' })
    await call('work_built', { item: 'W2' })
    const refusal = { error: t('work.checker.otherItem', { item: 'W1', step: 'review' }) }
    for (const [target, step] of [
      ['W2', 'review'],
      ['W1', 'audit']
    ])
      expect(
        await call('report_check', { item: target, step, fresh: true, findings: [] }, 'checker')
      ).toEqual(refusal)
    expect(await call('start_work', { title: 'Mine' }, 'checker')).toEqual({
      error: en.comms.toolUnavailable
    })
    expect(item()?.items.flatMap(({ steps }) => steps.map(({ status }) => status))).toEqual([
      'waiting',
      'waiting',
      'waiting',
      'waiting'
    ])
    expect(checkers.reported).not.toHaveBeenCalled()
  })

  it('a checker whose builder is gone is told there is nothing to report', async () => {
    await call('work_built', { item: 'W1' })
    store.update((state) => {
      state.sessions[0].skillFlow = undefined
    })
    expect(
      await call(
        'report_check',
        { item: 'W1', step: 'review', fresh: true, findings: [] },
        'checker'
      )
    ).toEqual({ error: t('work.checker.ownerGone') })
    for (const text of texts) expect(text).not.toMatch(/account|switch|limit/i)
  })
})
