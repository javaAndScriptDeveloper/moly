import { describe, expect, it } from 'vitest'
import { markBuilt, emptyChecks, startWork } from '../../src/main/work/work-items'
import type { PendingPrompt, Session, WorkItem } from '../../src/shared/types'
import {
  NO_REPORT_MS,
  reporterOf,
  stepState,
  type StepRef,
  type StepState
} from '../../src/shared/work-step-state'
import { sessionOf } from '../fixtures/session'

const BUILT_AT = Date.parse('2026-12-21T10:00:00.000Z')
const at = (ms: number): string => new Date(BUILT_AT + ms).toISOString()
const FLOW = { name: 'Build flow', skills: ['review', 'audit'] }

function builtItem(patch: Partial<WorkItem> = {}): WorkItem {
  const { item } = startWork(undefined, 'builder', FLOW, { title: 'Add a dark theme' })
  return { ...markBuilt(item, emptyChecks()), lastReportAt: at(0), ...patch }
}

const builder = (patch: Partial<Session> = {}): Session =>
  sessionOf('builder', { status: 'idle', lastActiveAt: at(0), ...patch })

const checker = (step: string, patch: Partial<Session> = {}): Session =>
  sessionOf(`checker-${step}`, {
    status: 'running',
    lastActiveAt: at(0),
    checker: { chain: 'builder', item: 'W1', step, reminders: 0 },
    ...patch
  })

function decide(
  sessions: Session[],
  step: StepRef,
  {
    item = builtItem(),
    fresh = true,
    toolsOn = true,
    now = 0,
    pendingPrompts = []
  }: {
    item?: WorkItem
    fresh?: boolean
    toolsOn?: boolean
    now?: number
    pendingPrompts?: PendingPrompt[]
  } = {}
): StepState {
  const state = { sessions, pendingPrompts }
  const owner = sessions.find(({ id }) => id === 'builder') ?? builder()
  const reporter = reporterOf(state, owner, 'builder', item, step, fresh)
  return stepState({ step, item, fresh, reporter, toolsOn, now: BUILT_AT + now })
}

describe('a check step run by a checker session', () => {
  it('runs while a live checker holds it', () => {
    expect(
      decide([builder(), checker('review')], { check: 'review' }, { now: NO_REPORT_MS * 3 })
    ).toEqual({
      kind: 'running'
    })
  })

  it('shows no report once its checker is gone and the threshold has passed', () => {
    expect(decide([builder()], { check: 'review' }, { now: NO_REPORT_MS - 1 })).toEqual({
      kind: 'waiting'
    })
    expect(decide([builder()], { check: 'review' }, { now: NO_REPORT_MS })).toEqual({
      kind: 'no-report',
      minutes: NO_REPORT_MS / 60_000
    })
  })

  it('counts silence from the checker’s last activity when it is later than the last report', () => {
    const idle = checker('review', { status: 'idle', lastActiveAt: at(5 * 60_000) })
    expect(decide([builder(), idle], { check: 'review' }, { now: NO_REPORT_MS + 60_000 })).toEqual({
      kind: 'waiting'
    })
  })

  it('does not count a checker that gave up after its reminders', () => {
    const gaveUp = checker('review', {
      checker: { chain: 'builder', item: 'W1', step: 'review', reminders: 4 }
    })
    expect(decide([builder(), gaveUp], { check: 'review' }, { now: NO_REPORT_MS })).toEqual({
      kind: 'no-report',
      minutes: NO_REPORT_MS / 60_000
    })
  })
})

describe('a step the builder runs itself', () => {
  it('runs while the builder’s turn runs, on whatever item', () => {
    const running = builder({ status: 'running' })
    expect(decide([running], { check: 'review' }, { fresh: false, now: NO_REPORT_MS })).toEqual({
      kind: 'running'
    })
  })

  it('runs while a turn-starting prompt waits in the queue', () => {
    const queued: PendingPrompt = {
      id: 'p1',
      sessionId: 'builder',
      text: 'Go on',
      images: [],
      status: 'queued',
      createdAt: at(0),
      origin: 'user',
      fromSessionId: null,
      startsTurn: true
    }
    expect(
      decide([builder()], { check: 'review' }, { fresh: false, pendingPrompts: [queued] })
    ).toEqual({ kind: 'running' })
  })

  it('leaves later checks and the fixes waiting until their turn comes', () => {
    const running = builder({ status: 'running' })
    expect(decide([running], { check: 'audit' }, { fresh: false })).toEqual({ kind: 'waiting' })
    expect(decide([running], 'fixes', { fresh: false })).toEqual({ kind: 'waiting' })
  })

  it('takes the fixes once every check is in', () => {
    const item = builtItem({
      steps: [
        { skill: 'review', status: 'passed', findings: 1 },
        { skill: 'audit', status: 'passed', findings: 0 }
      ],
      fixes: 'waiting'
    })
    expect(decide([builder({ status: 'running' })], 'fixes', { item })).toEqual({ kind: 'running' })
    expect(decide([builder()], 'fixes', { item, now: NO_REPORT_MS })).toMatchObject({
      kind: 'no-report'
    })
  })
})

describe('lost contact', () => {
  it('is shown when the builder lost its work tools, even with a turn running', () => {
    const running = builder({ status: 'running' })
    expect(decide([running], { check: 'review' }, { fresh: false, toolsOn: false })).toEqual({
      kind: 'lost-contact'
    })
  })

  it('is shown when an item saved before reports were timed has no reporter left', () => {
    const item = builtItem({ lastReportAt: undefined })
    expect(decide([builder()], { check: 'review' }, { item })).toEqual({ kind: 'lost-contact' })
  })
})

describe('signs of life', () => {
  it('ignores a time that cannot be read', () => {
    const unreadable = builder({ lastActiveAt: 'not a time' })
    expect(decide([unreadable], { check: 'review' }, { fresh: false, now: NO_REPORT_MS })).toEqual({
      kind: 'no-report',
      minutes: NO_REPORT_MS / 60_000
    })
  })
})

describe('a step that just started', () => {
  it('is not silent although the builder was last active long ago', () => {
    const old = builder({ lastActiveAt: at(-NO_REPORT_MS * 6) })
    expect(decide([old], { check: 'review' }, { fresh: false, now: 60_000 })).toEqual({
      kind: 'waiting'
    })
  })
})
