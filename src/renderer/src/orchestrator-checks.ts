import { MAX_AUTO_TRIES, nextAutoTry } from '../../shared/orchestrator/auto-retry'
import { outOfRounds } from '../../shared/orchestrator/checking'
import { mergeStuckReason } from '../../shared/orchestrator/merge-queue'
import type {
  OrchestratorState,
  OrchestratorTask,
  RoundFailure
} from '../../shared/orchestrator/state'
import type { LiveTestRun } from '../../shared/orchestrator/test-progress'
import type { SessionWork, WorkChecks, WorkItem, WorkRemark } from '../../shared/types'
import type { GlyphState } from './glyphs'
import { messageTimeLabel } from './format'
import { holdReason } from './orchestrator-settings-view'
import type { FlowEvidence } from './skill-flow-item'
import { remarkSummary, skillRows, type SkillRow } from './skill-flow-panel'
import { plural, t } from './strings/t'
import { failedTestLines, liveRunText } from './test-progress-text'

interface CheckLine {
  name: string
  glyph: GlyphState
  text: string
  note?: string
  failedTests?: string[]
}

// What a checking task is doing now; null for a task that is not at work checking.
export function checkingLine(task: OrchestratorTask): string | null {
  const { check } = task
  if (task.step !== 'checking' || task.status !== 'running' || !check) return null
  // The first run of the project's tests is round 1; each failed round starts the next.
  const round = check.failedRounds + 1
  switch (check.phase) {
    case 'checks':
      return t('orchestrator.checkingLine.checks')
    case 'fixing':
      return check.resolving
        ? t('orchestrator.checkingLine.resolving', { target: check.resolving.target })
        : t('orchestrator.checkingLine.fixing', { round })
    case 'pull':
      return task.pull ? t('orchestrator.checkingLine.pull', { number: task.pull.number }) : null
    case 'tests':
      if (check.waitsForRoom)
        return `${t('orchestrator.checkingLine.waitsForRoom')} · ${holdReason(check.waitsForRoom)}`
      if (check.mergeRetest)
        return t('orchestrator.checkingLine.mergeRetest', { target: check.mergeRetest.target })
      return round > 1
        ? t('orchestrator.checkingLine.testsRound', { round })
        : t('orchestrator.checkingLine.tests')
  }
}

export function stuckText(task: OrchestratorTask): string {
  const { check, pull, stuckReason } = task
  if (stuckReason) return stuckReason
  const mergeStuck = mergeStuckReason(task)
  if (mergeStuck) return mergeStuck
  if (pull?.stop)
    return t(`orchestrator.stuck.pull.${pull.stop.reason}`, {
      number: pull.number,
      detail: pull.stop.detail ?? ''
    })
  if (!check || !outOfRounds(check)) return t('orchestrator.stuck.other')
  return pull && check.phase === 'pull'
    ? t('orchestrator.stuck.pull.rounds', { number: pull.number, count: check.failedRounds })
    : t('orchestrator.stuck.rounds', { count: check.failedRounds })
}

export function lastAutoTryLine({ autoTries, lastAutoTry }: OrchestratorTask): string | null {
  return autoTries && lastAutoTry
    ? t(`orchestrator.autoTried.${lastAutoTry.cause}`, { count: autoTries, max: MAX_AUTO_TRIES })
    : null
}

export function stuckAutoTryLines(task: OrchestratorTask, now: Date): string[] {
  const next = nextAutoTry(task, now.toISOString())
  return [lastAutoTryLine(task), next && nextAutoTryLine(next, now)].filter((line) => line !== null)
}

function nextAutoTryLine(next: NonNullable<ReturnType<typeof nextAutoTry>>, now: Date): string {
  switch (next.kind) {
    case 'retry-at':
      return t('orchestrator.stuck.autoNext.at', { time: messageTimeLabel(next.at, now) })
    case 'retry-now':
      return t('orchestrator.stuck.autoNext.now')
    default:
      return t('orchestrator.stuck.autoNext.mainMoves')
  }
}

export function testsGoalText(): string {
  return `${t('orchestrator.noTests.goalTitle')}\n\n${t('orchestrator.noTests.goalDetails')}`
}

// Offered while a task waits untested, until the orchestrator has the goal to set tests up.
export function offersTestsGoal(state: OrchestratorState): boolean {
  const title = t('orchestrator.noTests.goalTitle')
  return (
    state.tasks.some((task) => task.step === 'ready' && task.untested) &&
    !state.goals.some(({ text }) => text.split('\n', 1)[0] === title)
  )
}

export const REACHED_CHECKING: readonly OrchestratorTask['step'][] = ['checking', 'ready', 'merged']

const SKILL_GLYPHS = {
  done: 'done',
  skipped: 'paused',
  running: 'running',
  waiting: 'idle',
  'no-report': 'warning',
  'lost-contact': 'disconnected'
} as const satisfies Record<SkillRow['state'], GlyphState>

export interface CheckRound {
  lines: CheckLine[]
  // "Round 1 · 9 remarks · 7 fixed · 1 declined"
  summary: string
}

// One round per full check of the builder: its checks with their remarks, then its fixes. A re-check
// of fixes is one row in the round before it. The tests and GitHub's checks close the latest round
// only: a fix after failed tests may reuse the item, so which item a test run followed is not known.
export function taskRounds(
  task: OrchestratorTask,
  work: SessionWork | undefined,
  evidence: FlowEvidence | null,
  reported?: WorkChecks,
  live?: LiveTestRun
): CheckRound[] {
  const rounds: CheckRound[] = []
  for (const item of work?.items ?? []) {
    if (testFixItem(item, task)) continue
    const previous = rounds.at(-1)
    if (item.recheck && previous) {
      previous.lines.push(recheckLine(item, reported?.[item.id], evidence))
      continue
    }
    const rows = skillRows(item, reported?.[item.id], evidence)
    rounds.push({
      lines: rows.map(({ name, state, summary }) => ({
        name,
        glyph: SKILL_GLYPHS[state],
        text: summary
      })),
      summary: roundSummary(rounds.length + 1, rows, foundIn(item))
    })
  }
  const latest: CheckRound = rounds.at(-1) ?? { lines: [], summary: roundSummary(1, [], 0) }
  latest.lines.push(
    {
      name: t('orchestrator.task.tests'),
      ...testsLine(task, live),
      ...(testsAfterFix(task) ? { note: t('orchestrator.task.testsOnlyNote') } : {})
    },
    ...(task.pull ? [{ name: t('orchestrator.task.github'), ...githubLine(task) }] : [])
  )
  return rounds.length === 0 ? [latest] : rounds
}

// The note stands while the builder fixes what the tests failed on: a fix after GitHub's checks
// failed runs the full checks again.
function testsAfterFix({ step, status, check }: OrchestratorTask): boolean {
  return step === 'checking' && status !== 'stuck' && check?.fixingTests === true
}

// An item the builder opened while fixing failed tests: it is done without checks, so it is no round.
// One the author closed is a round, whatever its checks got to.
function testFixItem(item: WorkItem, task: OrchestratorTask): boolean {
  if (item.closed || item.recheck || item.steps.some(({ status }) => status !== 'waiting'))
    return false
  return item.state === 'done' || task.check?.fixingTests === true
}

const foundIn = (item: WorkItem): number =>
  item.steps.reduce((sum, { findings }) => sum + findings, 0)

// "only the changes · 12 of 12 confirmed · 1 new remark, fixed"
function recheckLine(
  item: WorkItem,
  reported: WorkChecks[string] | undefined,
  evidence: FlowEvidence | null
): CheckLine {
  const name = t('orchestrator.task.recheck')
  if (item.state === 'stuck')
    return { name, glyph: 'error', text: t('orchestrator.task.recheckStopped') }
  const rows = skillRows(item, reported, evidence)
  const pending = rows.slice(0, item.steps.length).find(({ state }) => state !== 'done')
  if (pending) return { name, glyph: SKILL_GLYPHS[pending.state], text: pending.summary }
  const confirmed = reported?.flatMap(({ confirmed }) =>
    confirmed === undefined ? [] : [confirmed]
  )
  const total = item.recheck?.remarks.length ?? 0
  return {
    name,
    glyph: item.fixes === 'waiting' ? SKILL_GLYPHS[rows[rows.length - 1].state] : 'done',
    text: [
      t('orchestrator.task.recheckScope'),
      ...(confirmed?.length && total > 0
        ? [
            t('orchestrator.task.recheckConfirmed', {
              confirmed: confirmed.reduce((sum, count) => sum + count, 0),
              total
            })
          ]
        : []),
      newRemarks(
        rows.flatMap(({ remarks }) => remarks),
        foundIn(item)
      )
    ].join(' · ')
  }
}

function newRemarks(remarks: WorkRemark[], found: number): string {
  if (remarks.length === 0 && found === 0) return t('orchestrator.task.recheckNoNew')
  if (remarks.length > 0 && remarks.every(({ outcome }) => outcome === 'fixed'))
    return t('orchestrator.task.recheckAllFixed', {
      remarks: plural('orchestrator.task.recheckNew', remarks.length)
    })
  return remarkSummary(remarks, found, 'orchestrator.task.recheckNew')
}

function roundSummary(round: number, rows: SkillRow[], found: number): string {
  const summary = rows.some(({ state }) => state === 'running')
    ? t('orchestrator.task.roundChecking')
    : rows.some(({ state }) => state === 'waiting')
      ? t('orchestrator.task.roundWaiting')
      : remarkSummary(
          rows.flatMap(({ remarks }) => remarks),
          found
        )
  return `${t('orchestrator.task.round', { round })} · ${summary}`
}

function githubLine(task: OrchestratorTask): Pick<CheckLine, 'glyph' | 'text'> {
  if (task.step === 'merged') return { glyph: 'done', text: t('orchestrator.task.githubMerged') }
  if (task.status === 'stuck') return { glyph: 'error', text: t('orchestrator.task.githubStuck') }
  if (task.check?.phase === 'pull')
    return {
      glyph: task.status === 'running' ? 'running' : 'idle',
      text: t('orchestrator.task.githubWaiting')
    }
  return { glyph: 'idle', text: t('orchestrator.task.githubFixing') }
}

type TestsLine = Pick<CheckLine, 'glyph' | 'text' | 'failedTests'>

function testsLine(task: OrchestratorTask, live: LiveTestRun | undefined): TestsLine {
  if (task.step !== 'checking')
    return task.untested
      ? { glyph: 'idle', text: t('orchestrator.task.testsNone') }
      : { glyph: 'done', text: t('orchestrator.task.testsPassed') }
  const { check } = task
  const failed = check?.failure ? failedOf(check.failure.tests, check.failure.failed) : {}
  if (task.status === 'stuck')
    return {
      glyph: 'error',
      text:
        check && outOfRounds(check)
          ? t('orchestrator.task.testsFailed', { count: check.failedRounds })
          : t('orchestrator.task.testsStopped'),
      ...failed
    }
  const glyph = task.status === 'running' ? 'running' : 'idle'
  switch (check?.phase) {
    case undefined:
    case 'checks':
      return { glyph: 'idle', text: t('orchestrator.task.testsAfterChecks') }
    case 'fixing':
      return { glyph, text: fixingText(check.failedRounds, check.failure), ...failed }
    case 'pull':
      return { glyph: 'done', text: t('orchestrator.task.testsPassed') }
    case 'tests':
      if (check.waitsForRoom)
        return {
          glyph: 'idle',
          text: `${t('orchestrator.task.testsWaitsForRoom')} · ${holdReason(check.waitsForRoom)}`
        }
      return runningTestsLine(glyph, check.failedRounds + 1, live)
  }
}

// "round 1: 1 of 128 failed · being fixed"; a typecheck counts no test.
function fixingText(round: number, failure: RoundFailure | undefined): string {
  if (!failure?.failed) return t('orchestrator.task.testsFixing', { round })
  const { failed, total } = failure
  return total === null
    ? t('orchestrator.task.testsFixingFailed', { round, failed })
    : t('orchestrator.task.testsFixingCounted', { round, failed, total })
}

function failedOf(names: readonly string[], failed: number): Pick<CheckLine, 'failedTests'> {
  const lines = failedTestLines(names, failed)
  return lines.length > 0 ? { failedTests: lines } : {}
}

// "round 2: 312 of ~340 passed · 92% · ~20s left", with the tests failed so far under it.
function runningTestsLine(
  glyph: GlyphState,
  round: number,
  live: LiveTestRun | undefined
): TestsLine {
  const progress = live ? liveRunText(live) : null
  if (!live || !progress)
    return {
      glyph,
      text:
        round > 1
          ? t('orchestrator.task.testsRound', { round })
          : t('orchestrator.task.testsRunning')
    }
  return {
    glyph,
    text: round > 1 ? t('orchestrator.task.testsRoundProgress', { round, progress }) : progress,
    ...failedOf(live.failedTests, live.failedTests.length)
  }
}
