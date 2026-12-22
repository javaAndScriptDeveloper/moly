import type { WorkItem } from '../../shared/types'
import { tEnglish } from '../../renderer/src/strings/t'
import { MAX_NUDGES } from '../../shared/work-step-state'
import { fixesLeft, stepsLeft } from './work-items'

export interface NudgeInput {
  // The turn ran and ended with end_turn, no error and no retry.
  cleanEnd: boolean
  // The final message asks the user something in plain text: the quick-replies signal.
  askedUser: boolean
  queued: boolean
  // A permission, a question form or an operator wait is open.
  waitingOnUser: boolean
  // Moly is moving the session on: an account switch, a handoff or a compaction.
  continuing: boolean
  // Items whose waiting checks run in checker sessions: the agent waits for their remarks.
  checkedApart: ReadonlySet<string>
  items: WorkItem[]
}

// Items in checking with steps left are nudged; one nudged MAX_NUDGES times without progress becomes
// stuck instead, which `stuck` reports. Null when the turn end calls for nothing.
export function planNudge(
  input: NudgeInput
): { items: WorkItem[]; text: string | null; stuck: boolean } | null {
  if (!input.cleanEnd || input.askedUser || input.queued || input.waitingOnUser || input.continuing)
    return null
  const lines: string[] = []
  let changed = false
  let stuck = false
  const items = input.items.map((item) => {
    // Checker sessions hold the item's checks: only the fixes are the builder's to do.
    const left = input.checkedApart.has(item.id) ? fixesLeft(item) : stepsLeft(item)
    if (item.state !== 'checking' || left.length === 0) return item
    changed = true
    if (item.nudges >= MAX_NUDGES) {
      stuck = true
      return { ...item, state: 'stuck' as const }
    }
    lines.push(tEnglish('work.nudge', { title: item.title, steps: left.join(', ') }))
    return { ...item, nudges: item.nudges + 1 }
  })
  return changed ? { items, text: lines.length ? lines.join('\n') : null, stuck } : null
}
