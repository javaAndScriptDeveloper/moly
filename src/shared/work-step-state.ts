import type { AppState, Session, WorkItem } from './types'
import { hasWorkRunning, isLiveSession } from './sessions'

export const MAX_NUDGES = 3

// How long a step may go without a report after its last sign of life before it shows as silent.
export const NO_REPORT_MS = 10 * 60_000

export type WorkEvidence = Pick<AppState, 'sessions' | 'pendingPrompts'>

// The session is in a turn, or one of its prompts is queued to start the next.
export function turnRunningOrQueued(state: WorkEvidence, session: Session): boolean {
  return (
    hasWorkRunning(session) ||
    (session.status !== 'error' &&
      session.quitWork === undefined &&
      state.pendingPrompts.some(
        (prompt) =>
          prompt.sessionId === session.id && prompt.status === 'queued' && prompt.startsTurn
      ))
  )
}

// The steps of an item a live checker is on; one that gave up after its reminders holds none.
export function heldSteps(state: WorkEvidence, chain: string, item: string): Set<string> {
  return new Set(
    state.sessions.flatMap((session) => {
      const role = session.checker
      return role &&
        isLiveSession(session) &&
        turnRunningOrQueued(state, session) &&
        role.chain === chain &&
        role.item === item &&
        role.reminders <= MAX_NUDGES
        ? [role.step]
        : []
    })
  )
}

// A check step by its skill, or the Fixes step that follows the checks.
export type StepRef = { check: string } | 'fixes'

export interface Reporter {
  // Fresh checks: a live checker holds the step. Otherwise: the builder's turn runs or one is queued.
  working: boolean
  // When the session that should report was last active; null once there is none.
  lastActiveAt: string | null
}

export type StepState =
  | { kind: 'running' }
  | { kind: 'waiting' }
  | { kind: 'no-report'; minutes: number }
  | { kind: 'lost-contact' }

// Whether the step is the one its reporter should be on now: every waiting check of a fresh flow at
// once, else the first waiting check, then the fixes once every check is in.
function current(step: StepRef, item: WorkItem, fresh: boolean): boolean {
  if (item.state !== 'checking') return false
  const waiting = item.steps.filter(({ status }) => status === 'waiting')
  if (step === 'fixes') return waiting.length === 0 && item.fixes === 'waiting'
  return fresh
    ? waiting.some(({ skill }) => skill === step.check)
    : waiting[0]?.skill === step.check
}

// What an open step shows: running only on evidence, and otherwise how long it has gone without a
// report since its last sign of life, the later of the item's last report and the reporter's activity.
// toolsOn: the builder session still has its skill flow, without which no report can land.
export function stepState(i: {
  step: StepRef
  item: WorkItem
  fresh: boolean
  reporter: Reporter
  toolsOn: boolean
  now: number
}): StepState {
  if (!current(i.step, i.item, i.fresh)) return { kind: 'waiting' }
  if (!i.toolsOn) return { kind: 'lost-contact' }
  if (i.reporter.working) return { kind: 'running' }
  const signs = [i.item.lastReportAt, i.reporter.lastActiveAt]
    .map((at) => Date.parse(at ?? ''))
    .filter(Number.isFinite)
  // No sign of life to count from: the reporter is gone and the item never had a report timed.
  if (signs.length === 0) return { kind: 'lost-contact' }
  const silent = i.now - Math.max(...signs)
  return silent < NO_REPORT_MS
    ? { kind: 'waiting' }
    : { kind: 'no-report', minutes: Math.floor(silent / 60_000) }
}

// The session that should report on the step, and whether it is on it: the checkers of a fresh check
// step, else the builder, whose running turn counts whatever item it is on.
export function reporterOf(
  state: WorkEvidence,
  builder: Session,
  chain: string,
  item: WorkItem,
  step: StepRef,
  fresh: boolean
): Reporter {
  if (step === 'fixes' || !fresh)
    return { working: turnRunningOrQueued(state, builder), lastActiveAt: builder.lastActiveAt }
  const checkers = state.sessions.filter(
    ({ checker }) =>
      checker?.chain === chain && checker.item === item.id && checker.step === step.check
  )
  return {
    working: heldSteps(state, chain, item.id).has(step.check),
    lastActiveAt:
      checkers.map(({ lastActiveAt }) => lastActiveAt).sort((a, b) => b.localeCompare(a))[0] ?? null
  }
}
