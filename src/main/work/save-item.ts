import type { SessionWork, WorkItem } from '../../shared/types'
import type { StopKind } from '../../shared/orchestrator/state'
import type { StateStore } from '../store'
import type { ChecksFiles } from './checks-files'
import type { SkillStats } from './skill-stats'
import { logTotalsFailure } from './skill-stats'
import { countDone } from './stats'
import { countable, emptyChecks, findItem, stuck, type ItemChecks } from './work-items'

function updateItem(
  store: Pick<StateStore, 'update'>,
  sessionId: string,
  itemId: string,
  change: (item: WorkItem) => WorkItem
): void {
  store.update((draft) => {
    const work: SessionWork | undefined = draft.sessions.find(({ id }) => id === sessionId)?.work
    if (work) work.items = work.items.map((entry) => (entry.id === itemId ? change(entry) : entry))
  })
}

export function saveItem(
  store: Pick<StateStore, 'update'>,
  sessionId: string,
  item: WorkItem
): void {
  updateItem(store, sessionId, item.id, () => item)
}

// A report the item waits on was accepted; the step state measures silence from here.
export function withReportTime(item: WorkItem): WorkItem {
  return { ...item, lastReportAt: new Date().toISOString() }
}

export function stickItem(
  store: Pick<StateStore, 'update'>,
  sessionId: string,
  itemId: string,
  reason: string,
  kind: StopKind
): void {
  updateItem(store, sessionId, itemId, (item) => stuck(item, reason, kind))
}

// The item is read from the live session inside the checks lock, so two changes never overwrite each other.
// The first time it is countable it is counted in the skill totals; a totals failure is logged and does not fail the change, which is already saved.
export async function changeItem<T extends { item: WorkItem; checks: ItemChecks }>(
  d: {
    store: Pick<StateStore, 'update'>
    checks: Pick<ChecksFiles, 'update'>
    stats: Pick<SkillStats, 'update' | 'today'>
  },
  sessionId: string,
  chain: string,
  work: () => SessionWork | undefined,
  itemId: string,
  apply: (item: WorkItem, checks: ItemChecks, others: ItemChecks[]) => T
): Promise<T> {
  const { changed, day } = await d.checks.update(
    chain,
    (file) => {
      const before = findItem(work(), itemId)
      const others = Object.entries(file.items).flatMap(([id, checks]) =>
        id === itemId ? [] : [checks]
      )
      const applied = apply(before, file.items[itemId] ?? emptyChecks(), others)
      const first =
        !countable(before) && countable(applied.item) && applied.checks.counted === undefined
      const day = first ? d.stats.today() : null
      const checks = day ? { ...applied.checks, counted: day } : applied.checks
      return {
        file: { items: { ...file.items, [itemId]: checks } },
        result: { changed: { ...applied, checks }, day }
      }
    },
    ({ changed }) => saveItem(d.store, sessionId, changed.item)
  )
  if (day)
    await d.stats
      .update((stats) => countDone(stats, day, changed.item, changed.checks))
      .catch(logTotalsFailure)
  return changed
}
