import type { FlowEvidence } from '../../src/renderer/src/skill-flow-item'
import type { Session, SessionWork, WorkItem } from '../../src/shared/types'
import { sessionOf } from './session'

export const LAST_ACTIVE_AT = Date.parse('2026-12-21T10:00:00.000Z')

// The builder of chain s, in a turn and holding its skill flow; checks run in it, not apart.
export function evidenceOf(
  builder: Partial<Session> = {},
  patch: Partial<Omit<FlowEvidence, 'builder'>> = {}
): FlowEvidence {
  const owner = sessionOf('s', {
    status: 'running',
    lastActiveAt: new Date(LAST_ACTIVE_AT).toISOString(),
    skillFlow: { name: 'Build flow', skills: ['alpha', 'beta', 'gamma'] },
    ...builder
  })
  return { sessions: [owner], pendingPrompts: [], now: LAST_ACTIVE_AT, ...patch, builder: owner }
}

export function workItem(patch: Partial<WorkItem> = {}): WorkItem {
  return {
    id: 'W1',
    title: 'Add a dark theme',
    state: 'checking',
    steps: [
      { skill: 'alpha', status: 'passed', findings: 0 },
      { skill: 'beta', status: 'passed', findings: 0 },
      { skill: 'gamma', status: 'waiting', findings: 0 }
    ],
    fixes: 'none',
    counts: { found: 0, outside: 0, applied: 0, rejected: 0 },
    nudges: 0,
    ...patch
  }
}

export function doneItem(patch: Partial<WorkItem> = {}): WorkItem {
  return workItem({
    state: 'done',
    steps: [
      { skill: 'alpha', status: 'passed', findings: 0 },
      { skill: 'beta', status: 'passed', findings: 0 },
      { skill: 'gamma', status: 'passed', findings: 0 }
    ],
    ...patch
  })
}

export function workOf(items: WorkItem[], patch: Partial<SessionWork> = {}): SessionWork {
  return { chain: 's', items, unchecked: [], ...patch }
}
