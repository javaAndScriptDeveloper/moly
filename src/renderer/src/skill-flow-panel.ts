import type { SessionWork, WorkChecks, WorkItem, WorkRemark } from '../../shared/types'
import { stepName, TESTS_ONLY_STEP } from '../../shared/work-step'
import { isOpenItem } from '../../shared/work-flow'
import {
  itemStatus,
  itemSteps,
  needsLook,
  silentText,
  type FlowEvidence,
  type ItemStep,
  type Pip
} from './skill-flow-item'
import { worthALook, type LookEntry } from './skill-flow-look'
import { plural, t, type PluralBase, type StringKey } from './strings/t'

export interface SkillRow {
  // The step's skill as the work tools name it; null for the fixes.
  skill: string | null
  name: string
  // No report is coming on its own: the author can run it again, skip it or close the item.
  stuck: boolean
  state: 'done' | 'skipped' | 'running' | 'waiting' | 'no-report' | 'lost-contact'
  selfCheck: boolean
  summary: string
  remarks: WorkRemark[]
}

export interface PanelItem {
  id: string
  title: string
  ticket?: string
  status: string
  pips: Pip[]
  look: LookEntry[]
  rows: SkillRow[]
  // A row of it is stuck: the author can close the item.
  stuck: boolean
  closed: boolean
}

export interface PanelView {
  counts: string
  openTitles: string[]
  open: PanelItem[]
  unchecked: string[]
  done: { label: string; summary: string } | null
}

export function remarkSummary(
  remarks: WorkRemark[],
  found: number,
  noun: PluralBase<StringKey> = 'work.panel.remarks'
): string {
  if (remarks.length === 0 && found === 0) return t('work.panel.noRemarks')
  const fixed = remarks.filter(({ outcome }) => outcome === 'fixed').length
  const declined = remarks.filter(({ outcome }) => outcome === 'declined').length
  return [
    plural(noun, remarks.length || found),
    ...(fixed ? [t('work.panel.fixed', { count: fixed })] : []),
    ...(declined ? [t('work.panel.declined', { count: declined })] : [])
  ].join(' · ')
}

type OpenRow = Pick<SkillRow, 'state' | 'summary' | 'stuck'>

const CLOSED_ROW: OpenRow = {
  state: 'skipped',
  summary: t('work.panel.closedUnreported'),
  stuck: false
}

// What an open step says: running only on evidence, else how long it has gone without a report.
// Every open step of a stuck item is stuck as well; on a closed item no report is awaited.
function openRow(item: WorkItem, step: ItemStep, running: string, waiting = running): OpenRow {
  if (item.closed) return CLOSED_ROW
  const silent = silentText(step)
  if (silent)
    return {
      state: step.kind === 'lost-contact' ? 'lost-contact' : 'no-report',
      summary: silent,
      stuck: true
    }
  const stuck = item.state === 'stuck'
  return step.kind === 'running'
    ? { state: 'running', summary: running, stuck }
    : { state: 'waiting', summary: waiting, stuck }
}

export function skillRows(
  item: WorkItem,
  reported: WorkChecks[string] | undefined,
  evidence: FlowEvidence | null
): SkillRow[] {
  // One per step, then the fixes: built from this item, so every index below holds.
  const steps = itemSteps(item, evidence)
  const rows = item.steps.map(({ skill, status, findings }, index): SkillRow => {
    const remarks = reported?.find((step) => step.skill === skill)?.remarks ?? []
    const name = stepName(skill)
    if (status === 'skipped')
      return {
        skill,
        name,
        stuck: false,
        state: 'skipped',
        selfCheck: false,
        summary: t('work.panel.skipped'),
        remarks
      }
    if (status === 'waiting')
      return {
        skill,
        name,
        selfCheck: false,
        remarks,
        ...openRow(item, steps[index], t('work.panel.running'), t('work.panel.waiting'))
      }
    return {
      skill,
      name,
      stuck: false,
      state: 'done',
      selfCheck: status === 'self-check',
      summary:
        skill === TESTS_ONLY_STEP
          ? testsOnlySummary(remarks, findings)
          : remarkSummary(remarks, findings),
      remarks
    }
  })
  const checksPending = item.steps.some(({ status }) => status === 'waiting')
  if (item.fixes === 'none' && !checksPending) return rows
  const fixes: OpenRow =
    item.fixes === 'passed'
      ? { state: 'done', summary: t('work.panel.fixesDone'), stuck: false }
      : item.fixes === 'waiting'
        ? openRow(item, steps[item.steps.length], t('work.panel.fixesWaiting'))
        : item.closed
          ? CLOSED_ROW
          : { state: 'waiting', summary: t('work.panel.afterChecks'), stuck: false }
  return [
    ...rows,
    { skill: null, name: t('work.panel.fixesStep'), selfCheck: false, remarks: [], ...fixes }
  ]
}

function testsOnlySummary(remarks: WorkRemark[], found: number): string {
  const checked = t('work.panel.testsOnlyChecked')
  return remarks.length === 0 && found === 0
    ? checked
    : `${checked} · ${remarkSummary(remarks, found)}`
}

// A done item the author closed or skipped a step of stays listed, so the undo stays in reach.
function authorEnded(item: WorkItem): boolean {
  return item.closed === true || item.steps.some(({ status }) => status === 'skipped')
}

// Open items (and done ones that need a look or an undo) by name, then the unchecked files and the
// done total.
export function panelView(
  work: SessionWork,
  checks: WorkChecks | undefined,
  evidence: FlowEvidence
): PanelView {
  const shown = work.items.filter(
    (item) => isOpenItem(item) || needsLook(item) || authorEnded(item)
  )
  const done = work.items.filter((item) => !shown.includes(item))
  const found = done.reduce((sum, { counts }) => sum + counts.found, 0)
  const applied = done.reduce((sum, { counts }) => sum + counts.applied, 0)
  return {
    counts: t('work.panel.counts', {
      open: work.items.filter(isOpenItem).length,
      done: work.items.filter((item) => !isOpenItem(item)).length
    }),
    openTitles: work.items.filter(isOpenItem).map(({ title }) => title),
    open: shown.map((item) => {
      const rows = skillRows(item, checks?.[item.id], evidence)
      return {
        id: item.id,
        title: item.title,
        ...(item.ticket ? { ticket: item.ticket } : {}),
        status: itemStatus(item),
        pips: itemSteps(item, evidence).map(({ kind }): Pip => kind),
        look: worthALook(item, checks?.[item.id]),
        rows,
        stuck: rows.some(({ stuck }) => stuck),
        closed: item.closed === true
      }
    }),
    unchecked: work.unchecked,
    done:
      done.length === 0
        ? null
        : {
            label: t('work.panel.done', { count: done.length }),
            summary: t('work.line.remarksFixed', {
              remarks: plural('work.findings', found),
              fixed: applied
            })
          }
  }
}
