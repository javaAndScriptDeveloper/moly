import type { SessionWork, WorkItem, WorkStepChecks } from '../../shared/types'
import { isOpenItem } from '../../shared/work-flow'
import { needsLook } from './skill-flow-item'

export type LookEntry =
  { kind: 'stuck' } | { kind: 'declined'; finding: string; remark: string; reason: string }

// What needs the user on an item: that it is stuck, and each important remark the agent declined.
export function worthALook(item: WorkItem, steps: WorkStepChecks[] | undefined): LookEntry[] {
  const entries: LookEntry[] = item.state === 'stuck' && !item.dismissed ? [{ kind: 'stuck' }] : []
  for (const { remarks } of steps ?? [])
    for (const { id, text, important, outcome, reason, dismissed } of remarks)
      if (important && outcome === 'declined' && !dismissed)
        entries.push({ kind: 'declined', finding: id, remark: text, reason: reason ?? '' })
  return entries
}

export type DotReason = 'landed' | 'declined' | 'stuck'

// The reason a session in the sidebar needs a look, most urgent first; null shows no dot.
export function dotReason(work: SessionWork | undefined): DotReason | null {
  if (!work) return null
  if (work.landed && work.items.some(isOpenItem)) return 'landed'
  if (work.items.some(({ importantDeclined = 0 }) => importantDeclined > 0)) return 'declined'
  if (work.items.some((item) => item.state === 'stuck' && needsLook(item))) return 'stuck'
  return null
}
