import { isLiveSession } from '../../shared/sessions'
import type { Session, WorkItem } from '../../shared/types'
import { workFlow } from '../../shared/work-flow'
import {
  reporterOf,
  stepState,
  type StepRef,
  type StepState,
  type WorkEvidence
} from '../../shared/work-step-state'
import { plural, t } from './strings/t'

export type ItemStep = StepState | { kind: 'passed' | 'self-check' | 'skipped' }
export type Pip = ItemStep['kind']

// What an open step is judged on: the sessions, the builder whose work it is, and the time now.
export interface FlowEvidence extends WorkEvidence {
  builder: Session
  now: number
}

// Whether the session's header and right-hand panel offer the Skill flow.
export function hasSkillFlow(session: Session): boolean {
  return isLiveSession(session) && Boolean(session.skillFlow ?? session.work)
}

export function needsLook(item: WorkItem): boolean {
  return (item.state === 'stuck' && !item.dismissed) || (item.importantDeclined ?? 0) > 0
}

// One state per step, then one for the fixes once there are any. An open one runs only on evidence;
// without a builder session to judge it by, it waits. On a closed item it never ran.
export function itemSteps(item: WorkItem, evidence: FlowEvidence | null): ItemStep[] {
  const open = (step: StepRef): ItemStep => {
    if (item.closed) return { kind: 'skipped' }
    if (!evidence) return { kind: 'waiting' }
    const { builder, now } = evidence
    const flow = workFlow(builder)
    const fresh = Boolean(flow?.fresh)
    return stepState({
      step,
      item,
      fresh,
      reporter: reporterOf(evidence, builder, builder.work?.chain ?? builder.id, item, step, fresh),
      toolsOn: flow !== null,
      now
    })
  }
  const steps = item.steps.map(({ skill, status }): ItemStep =>
    status === 'waiting' ? open({ check: skill }) : { kind: status }
  )
  if (item.fixes === 'none') return steps
  return [...steps, item.fixes === 'passed' ? { kind: 'passed' } : open('fixes')]
}

// What a step that has gone silent says, in the panel and on the line alike; null for any other.
export function silentText(step: ItemStep): string | null {
  if (step.kind === 'no-report') return t('work.panel.noReport', { minutes: step.minutes })
  if (step.kind === 'lost-contact') return t('work.panel.lostContact')
  return null
}

// The first step not passed yet, as a position among all pips; null once none is left.
export function stepPosition(item: WorkItem): { n: number; of: number } | null {
  if (item.state !== 'checking') return null
  const of = item.steps.length + (item.fixes === 'none' ? 0 : 1)
  const check = item.steps.findIndex(({ status }) => status === 'waiting')
  if (check >= 0) return { n: check + 1, of }
  return item.fixes === 'waiting' ? { n: of, of } : null
}

export function itemStatus(item: WorkItem): string {
  if (item.closed) return t('work.status.closed')
  if (item.state === 'stuck') return plural('work.status.stuck', item.nudges)
  if (item.state === 'checking') {
    const position = stepPosition(item)
    return position ? t('work.status.checkingStep', position) : t('work.status.checking')
  }
  return t(`work.status.${item.state}`)
}
