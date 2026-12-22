import type { SessionWork, WorkRecheck } from '../../shared/types'
import { hasOpenItems } from '../../shared/work-flow'
import type { StateStore } from '../store'
import { chainOf } from './chain'
import type { CheckSessions } from './check-sessions'
import type { ChecksFiles } from './checks-files'
import { flowSession } from './flow-session'
import { changeItem, saveItem, withReportTime } from './save-item'
import type { SkillStats } from './skill-stats'
import {
  appliedRemarks,
  canRecheck,
  emptyChecks,
  lastChecked,
  markBuilt,
  reopened,
  recheckInput,
  startWork
} from './work-items'

// The skill flow checks of an orchestrator task, run on the work items of its builder's session.
export class TaskChecks {
  constructor(
    private readonly d: {
      store: Pick<StateStore, 'read' | 'update'>
      checks: Pick<ChecksFiles, 'read' | 'update'>
      stats: Pick<SkillStats, 'update' | 'today'>
      checkers: Pick<CheckSessions, 'start'>
      head: (sessionId: string) => Promise<string | null>
    }
  ) {}

  // What the last round of checks left: the commit it covered, the remarks the builder applied, and
  // whether the flow can re-check them.
  async round(
    builderId: string
  ): Promise<{ commit?: string; remarks: WorkRecheck['remarks']; canRecheck: boolean }> {
    const live = this.d.store.read((state) => flowSession(state, builderId))
    const last = lastChecked(live?.session.work)
    if (!live || !last) return { remarks: [], canRecheck: false }
    const file = await this.d.checks.read(chainOf(live.session))
    return {
      commit: last.checkedAt,
      remarks: appliedRemarks(file.items[last.id] ?? emptyChecks()),
      canRecheck: canRecheck(live.flow)
    }
  }

  // The task is built: what the builder left building is built, a stuck item is checked again, and a
  // builder with no item open checks only work after its last checked commit. Explicit rounds
  // after fixes still follow the task setting. changesOnlyTests is asked only when an item other
  // than a re-check is to be built, since only such an item takes the tests-only step.
  async built(
    builderId: string,
    {
      changesOnlyTests,
      ...task
    }: { title: string; ticket?: string; changesOnlyTests?: () => Promise<boolean> },
    recheck?: WorkRecheck | 'full'
  ): Promise<void> {
    const live = this.d.store.read((state) => flowSession(state, builderId))
    if (!live) return
    // A flow turned off leaves open items only, so a new item below opens under the session's own.
    const { session: builder, flow } = live
    const chain = chainOf(builder)
    const work = (): SessionWork | undefined =>
      this.d.store.read((state) => state.sessions.find(({ id }) => id === builderId)?.work)
    let next = builder.work
    if (!next || !hasOpenItems(next)) {
      if (!recheck) {
        const last = lastChecked(next)
        if (last?.checkedAt) {
          if ((await this.d.head(builderId)) === last.checkedAt) return
          if (canRecheck(flow)) {
            const file = await this.d.checks.read(chain)
            recheck = {
              commit: last.checkedAt,
              remarks: appliedRemarks(file.items[last.id] ?? emptyChecks())
            }
          }
        }
      }
      next = startWork(
        next,
        chain,
        flow,
        recheck && recheck !== 'full' ? recheckInput(task, recheck) : task
      ).work
    }
    // Read before the new item is saved, so a failed read leaves the builder's work as it was.
    const testsOnly =
      !!changesOnlyTests &&
      next.items.some(({ state, recheck }) => state === 'building' && !recheck) &&
      (await changesOnlyTests())
    if (next !== builder.work) {
      const opened = next
      this.d.store.update((draft) => {
        const target = draft.sessions.find(({ id }) => id === builderId)
        if (target) target.work = opened
      })
    }
    for (const item of work()?.items ?? []) {
      if (item.state === 'building')
        await changeItem(this.d, builderId, chain, work, item.id, (current, checks) => ({
          item: withReportTime(markBuilt(current, checks, testsOnly)),
          checks
        }))
      if (item.state === 'stuck') saveItem(this.d.store, builderId, withReportTime(reopened(item)))
    }
    for (const item of work()?.items ?? [])
      if (item.state === 'checking') await this.d.checkers.start(builderId, item.id)
  }

  // The builder resolved a conflict: what it opened for it is done, and the checks look only at the
  // resolution, from, where the flow sees changes apart; otherwise they run in full.
  async resolved(
    builderId: string,
    task: { title: string; ticket?: string },
    from: WorkRecheck
  ): Promise<void> {
    this.testsFixed(builderId)
    const flow = this.d.store.read((state) => flowSession(state, builderId)?.flow)
    await this.built(builderId, task, flow && canRecheck(flow) ? from : 'full')
  }

  // The builder fixed failed tests, which only the tests check again: what it opened for the fix is
  // done without checks, and not counted in the skill totals since no check ran on it.
  testsFixed(builderId: string): void {
    const items = this.d.store.read(
      (state) => state.sessions.find(({ id }) => id === builderId)?.work?.items ?? []
    )
    for (const item of items)
      if (item.state !== 'done') saveItem(this.d.store, builderId, { ...item, state: 'done' })
  }
}
