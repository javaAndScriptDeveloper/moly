// @vitest-environment jsdom
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SkillFlowPanel } from '../../src/renderer/src/components/SkillFlowPanel'
import type { FlowEvidence } from '../../src/renderer/src/skill-flow-item'
import { panelView, type PanelItem, type PanelView } from '../../src/renderer/src/skill-flow-panel'
import { t } from '../../src/renderer/src/strings/t'
import type { Session, SessionWork, WorkChecks, WorkItem, WorkRemark } from '../../src/shared/types'
import { TESTS_ONLY_STEP } from '../../src/shared/work-step'
import { button, click, flush, mockMoly, render } from '../fixtures/dom'
import { sessionOf } from '../fixtures/session'
import { doneItem, evidenceOf, LAST_ACTIVE_AT, workItem, workOf } from '../fixtures/work-item'

const viewOf = (work: SessionWork, checks: WorkChecks | undefined): PanelView =>
  panelView(work, checks, evidenceOf())

const remark = (id: string, patch: Partial<WorkRemark> = {}): WorkRemark => ({
  id,
  text: `Remark ${id}`,
  important: false,
  outside: false,
  outcome: 'fixed',
  dismissed: false,
  ...patch
})

describe('the Skill flow panel', () => {
  it('lists open items by name with a plain status, then unchecked changes and the done total', () => {
    const view = viewOf(
      workOf(
        [
          workItem({ ticket: 'ENG-20' }),
          workItem({ id: 'W2', title: 'Session names follow the ticket', state: 'building' }),
          doneItem({ id: 'W3', counts: { found: 4, outside: 0, applied: 3, rejected: 1 } }),
          doneItem({ id: 'W4', counts: { found: 2, outside: 0, applied: 2, rejected: 0 } })
        ],
        { unchecked: ['src/a.ts', 'src/b.ts'] }
      ),
      undefined
    )
    expect(view.open.map(({ id, title, status, ticket }) => [id, title, status, ticket])).toEqual([
      ['W1', 'Add a dark theme', 'Checking · step 3 of 3', 'ENG-20'],
      ['W2', 'Session names follow the ticket', 'Being built', undefined]
    ])
    expect(view.counts).toBe('2 open · 2 done')
    expect(view.unchecked).toEqual(['src/a.ts', 'src/b.ts'])
    expect(view.done).toEqual({ label: '2 done', summary: '6 remarks · 5 fixed' })
  })

  it('has no unchecked or done rows when there are none', () => {
    const view = viewOf(workOf([workItem()]), undefined)
    expect(view.unchecked).toEqual([])
    expect(view.done).toBeNull()
  })

  it('keeps a done item with an important remark declined open', () => {
    const view = viewOf(workOf([doneItem({ importantDeclined: 1 })]), undefined)
    expect(view.open.map(({ id }) => id)).toEqual(['W1'])
    expect(view.done).toBeNull()
  })

  it('shows one row per skill with remarks, fixed and declined counted from the remarks', () => {
    const item = workItem({
      steps: [
        { skill: 'alpha', status: 'passed', findings: 3 },
        { skill: 'beta', status: 'self-check', findings: 0 },
        { skill: 'gamma', status: 'waiting', findings: 0 }
      ],
      fixes: 'passed'
    })
    const checks: WorkChecks = {
      W1: [
        {
          skill: 'alpha',
          remarks: [remark('F1'), remark('F2'), remark('F3', { outcome: 'declined', reason: 'No' })]
        },
        { skill: 'beta', remarks: [] }
      ]
    }
    const [open] = viewOf(workOf([item]), checks).open
    expect(open.rows).toEqual([
      {
        skill: 'alpha',
        name: 'alpha',
        stuck: false,
        state: 'done',
        selfCheck: false,
        summary: '3 remarks · 2 fixed · 1 declined',
        remarks: checks.W1[0].remarks
      },
      {
        skill: 'beta',
        name: 'beta',
        stuck: false,
        state: 'done',
        selfCheck: true,
        summary: 'no remarks',
        remarks: []
      },
      {
        skill: 'gamma',
        name: 'gamma',
        stuck: false,
        state: 'running',
        selfCheck: false,
        summary: 'running…',
        remarks: []
      },
      {
        skill: null,
        name: 'Fixes',
        stuck: false,
        state: 'done',
        selfCheck: false,
        summary: 'done',
        remarks: []
      }
    ])
  })

  it('names a tests-only step and keeps its remarks after what it checked', () => {
    const item = workItem({ steps: [{ skill: TESTS_ONLY_STEP, status: 'passed', findings: 1 }] })
    const checks: WorkChecks = { W1: [{ skill: TESTS_ONLY_STEP, remarks: [remark('F1')] }] }
    expect(viewOf(workOf([item]), checks).open[0].rows[0]).toMatchObject({
      name: 'Tests only',
      state: 'done',
      summary: 'checked that the tests still check the same · 1 remark · 1 fixed'
    })
  })

  it('falls back to the remark count before the remarks are read', () => {
    const item = workItem({ steps: [{ skill: 'alpha', status: 'passed', findings: 1 }] })
    expect(viewOf(workOf([item]), undefined).open[0].rows[0].summary).toBe('1 remark')
  })

  it('shows waiting steps and the fixes as coming after the checks', () => {
    const item = workItem({ state: 'building' })
    const rows = viewOf(workOf([item]), undefined).open[0].rows
    expect(rows.map(({ name, state, summary }) => [name, state, summary])).toEqual([
      ['alpha', 'done', 'no remarks'],
      ['beta', 'done', 'no remarks'],
      ['gamma', 'waiting', 'waiting'],
      ['Fixes', 'waiting', 'after the checks']
    ])
  })

  it('leaves the fixes row out once the checks found nothing to fix', () => {
    const allIn = workItem({ steps: [{ skill: 'alpha', status: 'passed', findings: 0 }] })
    expect(viewOf(workOf([allIn]), undefined).open[0].rows.map(({ name }) => name)).toEqual([
      'alpha'
    ])
  })

  it('shows a fix step waiting for decisions', () => {
    const item = workItem({
      steps: [{ skill: 'alpha', status: 'passed', findings: 1 }],
      fixes: 'waiting'
    })
    const fixes = viewOf(workOf([item]), undefined).open[0].rows.at(-1)
    expect(fixes).toMatchObject({
      name: 'Fixes',
      state: 'running',
      summary: 'waiting for decisions'
    })
  })

  it('puts Worth a look on the item that needs it', () => {
    const item = workItem({ importantDeclined: 1 })
    const checks: WorkChecks = {
      W1: [
        {
          skill: 'alpha',
          remarks: [remark('F1', { important: true, outcome: 'declined', reason: 'Not yet' })]
        }
      ]
    }
    expect(
      viewOf(workOf([item, workItem({ id: 'W2' })]), checks).open.map((i) => i.look.length)
    ).toEqual([1, 0])
  })
})

describe('an open step in the Skill flow panel', () => {
  const MIN = 60_000
  const FRESH = { name: 'Build flow', skills: ['alpha', 'beta', 'gamma'], fresh: {} }
  const checker = (patch: Partial<Session> = {}): Session =>
    sessionOf('checker', {
      status: 'running',
      lastActiveAt: new Date(LAST_ACTIVE_AT).toISOString(),
      checker: { chain: 's', item: 'W1', step: 'gamma', reminders: 0 },
      ...patch
    })
  const open = (item: WorkItem, evidence: FlowEvidence): PanelItem =>
    panelView(workOf([item]), undefined, evidence).open[0]
  const states = ({ rows }: PanelItem): string[][] =>
    rows.map(({ name, state, summary }) => [name, state, summary])

  it('runs while a live checker is on it', () => {
    const evidence = evidenceOf({ status: 'idle', skillFlow: FRESH })
    const item = open(workItem(), { ...evidence, sessions: [evidence.builder, checker()] })
    expect(states(item).at(2)).toEqual(['gamma', 'running', 'running…'])
    expect(item.pips).toEqual(['passed', 'passed', 'running'])
  })

  it('waits, not runs, until no report came for the set time once its checker is gone', () => {
    const gone = checker({ status: 'idle' })
    const evidence = evidenceOf({ status: 'idle', skillFlow: FRESH })
    const at = (now: number): PanelItem =>
      open(workItem(), { ...evidence, sessions: [evidence.builder, gone], now })
    expect(states(at(LAST_ACTIVE_AT + 9 * MIN)).at(2)).toEqual(['gamma', 'waiting', 'waiting'])
    const silent = at(LAST_ACTIVE_AT + 25 * MIN)
    expect(states(silent).at(2)).toEqual(['gamma', 'no-report', 'no report for 25 min'])
    expect(silent.pips).toEqual(['passed', 'passed', 'no-report'])
  })

  it('has lost contact once the builder has no skill flow to report with', () => {
    const item = open(workItem(), evidenceOf({ skillFlow: undefined }))
    expect(states(item).at(2)).toEqual(['gamma', 'lost-contact', 'session lost contact'])
    expect(item.pips.at(-1)).toBe('lost-contact')
  })

  it('marks a silent step, and every open step of a stuck item, as stuck', () => {
    const stuck = ({ rows }: PanelItem): boolean[] => rows.map((row) => row.stuck)
    const quiet = evidenceOf({ status: 'idle' }, { now: LAST_ACTIVE_AT + 25 * MIN })
    expect(stuck(open(workItem(), evidenceOf()))).toEqual([false, false, false, false])
    expect(stuck(open(workItem(), quiet))).toEqual([false, false, true, false])
    expect(open(workItem(), quiet).stuck).toBe(true)
    const lost = open(workItem(), evidenceOf({ skillFlow: undefined }))
    expect(stuck(lost)).toEqual([false, false, true, false])
    const stopped = open(workItem({ state: 'stuck' }), evidenceOf())
    expect(stuck(stopped)).toEqual([false, false, true, false])
  })

  it('shows a closed item awaiting no report', () => {
    const item = open(workItem({ state: 'done', closed: true }), evidenceOf())
    expect(states(item).slice(2)).toEqual([
      ['gamma', 'skipped', 'closed without a report'],
      ['Fixes', 'skipped', 'closed without a report']
    ])
    expect(item.pips).toEqual(['passed', 'passed', 'skipped'])
    expect(item.stuck).toBe(false)
  })

  it('gives the Fixes row and its pip the same state', () => {
    const item = workItem({
      steps: [{ skill: 'alpha', status: 'passed', findings: 1 }],
      fixes: 'waiting'
    })
    const quiet = open(item, evidenceOf({ status: 'idle' }, { now: LAST_ACTIVE_AT + 12 * MIN }))
    expect(states(quiet).at(-1)).toEqual(['Fixes', 'no-report', 'no report for 12 min'])
    expect(quiet.pips).toEqual(['passed', 'no-report'])
    const lost = open(item, evidenceOf({ skillFlow: undefined }))
    expect(states(lost).at(-1)).toEqual(['Fixes', 'lost-contact', 'session lost contact'])
    expect(lost.pips).toEqual(['passed', 'lost-contact'])
    const busy = open(item, evidenceOf())
    expect(states(busy).at(-1)).toEqual(['Fixes', 'running', 'waiting for decisions'])
    expect(busy.pips).toEqual(['passed', 'running'])
  })
})

describe('the Skill flow panel with checks off', () => {
  it('names the items still finishing and keeps Dismiss and Fix it anyway working', async () => {
    const declined = remark('F1', { important: true, outcome: 'declined', reason: 'Not yet' })
    const dismissWorkLook = vi.fn(async () => {})
    const fixRemarkAnyway = vi.fn(async () => {})
    mockMoly({
      dismissWorkLook,
      fixRemarkAnyway,
      readWorkChecks: async () => ({ W1: [{ skill: 'alpha', remarks: [declined] }] })
    })
    const session = sessionOf('s1', {
      work: workOf(
        [
          workItem({ importantDeclined: 1 }),
          workItem({ id: 'W2', title: 'Rename sessions', state: 'building' }),
          doneItem({ id: 'W3', title: 'Finished work' })
        ],
        {
          flow: { name: 'Review', skills: ['alpha'] },
          unchecked: ['src/a.ts']
        }
      )
    })
    const { container } = render(createElement(SkillFlowPanel, { session }))
    await flush()
    expect(container.textContent).toContain(
      t('work.panel.checksOff', { items: 'Add a dark theme and Rename sessions' })
    )
    expect(container.textContent).not.toContain(t('work.panel.checkChanges'))
    await click(button(container, t('work.panel.fixAnyway')))
    expect(fixRemarkAnyway).toHaveBeenCalledWith('s1', 'W1', 'F1')
    await click(button(container, t('work.panel.dismiss')))
    expect(dismissWorkLook).toHaveBeenCalledWith('s1', 'W1')
  })
})

describe('the Skill flow panel when open items lost their flow', () => {
  it('says which items cannot report and restores their tools', async () => {
    const restoreWorkTools = vi.fn(async () => {})
    mockMoly({ restoreWorkTools, readWorkChecks: async () => ({}) })
    const session = sessionOf('s1', {
      work: workOf([workItem(), doneItem({ id: 'W2', title: 'Finished work' })])
    })
    const { container } = render(createElement(SkillFlowPanel, { session }))
    await flush()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      t('work.lostTools', { items: 'W1' })
    )
    await click(button(container, t('work.restoreTools')))
    expect(restoreWorkTools).toHaveBeenCalledWith('s1')
  })
})
