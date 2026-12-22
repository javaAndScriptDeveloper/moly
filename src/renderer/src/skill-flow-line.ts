import type { SessionWork, WorkItem } from '../../shared/types'
import {
  itemSteps,
  needsLook,
  silentText,
  stepPosition,
  type FlowEvidence,
  type ItemStep,
  type Pip
} from './skill-flow-item'
import { plural, t } from './strings/t'

export interface LineNote {
  text: string
  tone: 'quiet' | 'warn' | 'err'
}

export interface FlowLine {
  title: string | null
  pips: Pip[]
  step: string | null
  notes: LineNote[]
}

// What the line is about: an item that needs a look, else one being checked or stuck, else one being built.
function currentItem(items: WorkItem[]): WorkItem | undefined {
  return (
    items.find(needsLook) ??
    items.find(({ state }) => state === 'checking') ??
    items.find(({ state }) => state === 'stuck') ??
    items.find(({ state }) => state === 'building')
  )
}

// The first open step that has gone silent.
function silentNote(steps: ItemStep[]): LineNote | null {
  for (const step of steps) {
    const text = silentText(step)
    if (text) return { text, tone: step.kind === 'lost-contact' ? 'err' : 'warn' }
  }
  return null
}

function itemNotes(item: WorkItem, steps: ItemStep[]): LineNote[] {
  const notes: LineNote[] = []
  const silent = silentNote(steps)
  if (silent) notes.push(silent)
  if (item.state === 'stuck' && !item.dismissed)
    notes.push({ text: plural('work.line.stuck', item.nudges), tone: 'warn' })
  const declined = item.importantDeclined ?? 0
  if (declined > 0)
    notes.push(
      {
        text: t('work.line.remarksFixed', {
          remarks: plural('work.findings', item.counts.found),
          fixed: item.counts.applied
        }),
        tone: 'quiet'
      },
      { text: plural('work.line.declined', declined), tone: 'err' }
    )
  return notes
}

// Null when every work item is done and nothing needs a look.
export function flowLine(work: SessionWork | undefined, evidence: FlowEvidence): FlowLine | null {
  if (!work) return null
  const current = currentItem(work.items)
  const steps = current ? itemSteps(current, evidence) : []
  const unchecked = work.unchecked.length
  if (!current && unchecked === 0) return null
  const others = work.items.filter((item) => item !== current)
  const notes: LineNote[] = current ? itemNotes(current, steps) : []
  for (const [state, key] of [
    ['checking', 'work.line.moreChecking'],
    ['building', 'work.line.moreBuilding']
  ] as const) {
    const count = others.filter((item) => item.state === state).length
    if (count > 0) notes.push({ text: plural(key, count), tone: 'quiet' })
  }
  if (unchecked > 0) notes.push({ text: plural('work.unchecked', unchecked), tone: 'warn' })
  const position = current && stepPosition(current)
  return {
    title: current?.title ?? null,
    pips: steps.map(({ kind }): Pip => kind),
    step: position ? t('work.line.step', position) : null,
    notes
  }
}
