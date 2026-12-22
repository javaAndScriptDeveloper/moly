import { CommandRefusal, CommandUnavailable } from '../../shared/localized-error'
import type { z } from 'zod'
import type {
  Session,
  SessionSkillFlow,
  SessionWork,
  WorkItem,
  WorkRecheck
} from '../../shared/types'
import { projectOfSession } from '../../shared/sessions'
import { openItemsWithoutFlow } from '../../shared/work-flow'
import { tEnglish } from '../../renderer/src/strings/t'
import type { MolylabContext, MolylabMcp } from '../comms/molylab-mcp'
import type { StateStore } from '../store'
import { chainOf } from './chain'
import { flowSession } from './flow-session'
import type { ChecksFiles } from './checks-files'
import type { CheckSessions } from './check-sessions'
import { checkerOf, checkerRefusal, type CheckerView } from './fresh-checks'
import type { SkillStats } from './skill-stats'
import { changeItem, withReportTime } from './save-item'
import { skillFlowRules } from './rules'
import {
  emptyChecks,
  findItem,
  itemStatus,
  markBuilt,
  canRecheck,
  recheckInput,
  recheckOf,
  reportCheck,
  reportFixes,
  startWork,
  stopCheck,
  workInput,
  type Finding,
  type ItemChecks
} from './work-items'

interface Caller {
  session: Session
  flow: SessionSkillFlow
  chain: string
}

// A session whose open items lost their flow keeps the tools listed, and each refuses with why.
function caller(store: Pick<StateStore, 'read'>, ctx: MolylabContext): Caller {
  const found = store.read((state) => {
    const session = state.sessions.find(({ id }) => id === ctx.callerSessionId)
    if (!session || projectOfSession(state, session)?.spaceId !== ctx.spaceId) return null
    return { live: flowSession(state, session.id), stranded: openItemsWithoutFlow(session) }
  })
  if (found?.live) {
    const { session, flow } = found.live
    return { session, flow, chain: chainOf(session) }
  }
  if (found?.stranded.length)
    throw new CommandRefusal(
      tEnglish('work.lostTools', {
        items: new Intl.ListFormat('en').format(found.stranded.map(({ id }) => id))
      })
    )
  throw new CommandUnavailable(tEnglish('work.unavailable'))
}

// New items open only under the session's own flow; one turned off leaves its open items running.
function opener(store: Pick<StateStore, 'read'>, ctx: MolylabContext): Caller {
  const found = caller(store, ctx)
  if (!found.session.skillFlow) throw new CommandUnavailable(tEnglish('work.unavailable'))
  return found
}

// A checker in the caller's space; it may only report, and only its own step.
function checkerCaller(store: Pick<StateStore, 'read'>, ctx: MolylabContext): CheckerView | null {
  return store.read((state) => {
    const view = checkerOf(state, ctx.callerSessionId)
    return view && projectOfSession(state, view.checker)?.spaceId === ctx.spaceId ? view : null
  })
}

function stamped<T extends { item: WorkItem }>(changed: T): T {
  return { ...changed, item: withReportTime(changed.item) }
}

function reportedFindings(findings: Finding[]): { id: string; where: string }[] {
  return findings.map(({ id, where }) => ({ id, where }))
}

type CheckInput = z.output<z.ZodObject<typeof workInput.check>>

export interface WorkToolsDeps {
  store: Pick<StateStore, 'read' | 'update'>
  checks: Pick<ChecksFiles, 'read' | 'update'>
  stats: Pick<SkillStats, 'update' | 'today'>
  checkers: Pick<CheckSessions, 'start' | 'reported'>
  // The commit the session's worktree is at; null when it cannot be read.
  head: (sessionId: string) => Promise<string | null>
}

export class WorkTools {
  constructor(private readonly d: WorkToolsDeps) {}

  register(mcp: Pick<MolylabMcp, 'registerTool'>): void {
    const passes =
      (check: typeof caller) =>
      (ctx: MolylabContext): boolean => {
        try {
          check(this.d.store, ctx)
          return true
        } catch (error) {
          return error instanceof CommandRefusal
        }
      }
    const available = passes(caller)
    const writes = { available, access: 'write', area: 'work' } as const
    mcp.registerTool(
      'start_work',
      workInput.start,
      async (ctx, input) => this.start(ctx, input),
      tEnglish('work.startDescription'),
      { ...writes, available: passes(opener) }
    )
    mcp.registerTool(
      'work_built',
      workInput.built,
      async (ctx, input) => {
        const { status } = await this.change(ctx, input.item, (item, checks) => ({
          item: item.state === 'building' ? withReportTime(markBuilt(item, checks)) : item,
          checks
        }))
        await this.d.checkers.start(ctx.callerSessionId, input.item)
        return status
      },
      tEnglish('work.builtDescription'),
      writes
    )
    mcp.registerTool(
      'report_check',
      workInput.check,
      async (ctx, input) => {
        const checker = checkerCaller(this.d.store, ctx)
        if (checker) return this.checkerReport(ctx, checker, input)
        if (input.couldNotRun !== undefined)
          throw new Error(tEnglish('work.checker.couldNotRunOnlyChecker'))
        if (caller(this.d.store, ctx).flow.fresh)
          throw new Error(tEnglish('work.checkedApart', { step: input.step, item: input.item }))
        const { item, ...report } = input
        const { status, changed } = await this.change(ctx, item, (current, checks, others) =>
          stamped(reportCheck(current, checks, report, others))
        )
        return { ...status, findings: reportedFindings(changed.findings) }
      },
      tEnglish('work.reportCheckDescription'),
      {
        ...writes,
        available: (ctx) => available(ctx) || checkerCaller(this.d.store, ctx) !== null,
        forCheckers: true
      }
    )
    mcp.registerTool(
      'report_fixes',
      workInput.fixes,
      async (ctx, input) =>
        (
          await this.change(ctx, input.item, (item, checks) =>
            stamped(reportFixes(item, checks, input.decisions))
          )
        ).status,
      tEnglish('work.reportFixesDescription'),
      writes
    )
    mcp.registerTool(
      'work_status',
      workInput.status,
      (ctx, input) => this.status(ctx, input.item),
      tEnglish('work.statusDescription'),
      { available, access: 'read', area: 'work' }
    )
  }

  private async start(
    ctx: MolylabContext,
    { recheck, ...input }: { title: string; ticket?: string; recheck?: string }
  ): Promise<{ item: string; steps: string[] }> {
    const { session, flow, chain } = opener(this.d.store, ctx)
    if (recheck && !canRecheck(flow)) throw new Error(tEnglish('work.recheck.unavailable'))
    const opened = recheck ? await this.recheckInput(session.work, chain, recheck, input) : input
    const { work, item } = startWork(session.work, chain, flow, opened)
    this.d.store.update((draft) => {
      const target = draft.sessions.find(({ id }) => id === session.id)
      if (target) target.work = work
    })
    return { item: item.id, steps: item.steps.map(({ skill }) => skill) }
  }

  private async change<T extends { item: WorkItem; checks: ItemChecks }>(
    ctx: MolylabContext,
    id: string,
    apply: (item: WorkItem, checks: ItemChecks, others: ItemChecks[]) => T
  ): Promise<{ status: ReturnType<typeof itemStatus>; changed: T }> {
    const { session, chain } = caller(this.d.store, ctx)
    const changed = await changeItem(
      this.d,
      session.id,
      chain,
      () => caller(this.d.store, ctx).session.work,
      id,
      apply
    )
    return { status: itemStatus(changed.item, changed.checks), changed }
  }

  // A checker's report lands on the item of the live session it checks, always as a fresh check.
  private async checkerReport(
    ctx: MolylabContext,
    view: CheckerView,
    { item, step, findings, earlier, couldNotRun }: CheckInput
  ): Promise<{ findings: { id: string; where: string }[] }> {
    const refusal = checkerRefusal(view.role, { item, step })
    if (refusal) throw new CommandRefusal(refusal)
    const owner = (): Session => {
      const live = checkerCaller(this.d.store, ctx)?.owner
      if (!live) throw new Error(tEnglish('work.checker.ownerGone'))
      return live
    }
    if (couldNotRun !== undefined && (findings.length > 0 || earlier?.length))
      throw new Error(tEnglish('work.checker.couldNotRunWithFindings'))
    const target = owner()
    const changed = await changeItem(
      this.d,
      target.id,
      chainOf(target),
      () => owner().work,
      item,
      (current, checks, others) =>
        stamped(
          couldNotRun === undefined
            ? reportCheck(current, checks, { step, fresh: true, findings, earlier }, others)
            : { item: stopCheck(current, step, couldNotRun), checks, findings: [] }
        )
    )
    await this.stamp(target.id, changed.item)
    await this.d.checkers.reported(ctx.callerSessionId, target.id, changed)
    return { findings: reportedFindings(changed.findings) }
  }

  private async recheckInput(
    work: SessionWork | undefined,
    chain: string,
    id: string,
    input: { title: string; ticket?: string }
  ): Promise<{ title: string; ticket?: string; recheck: WorkRecheck }> {
    const source = findItem(work, id)
    const file = await this.d.checks.read(chain)
    return recheckInput(
      { ...input, title: source.title },
      recheckOf(source, file.items[id] ?? emptyChecks())
    )
  }

  // The commit a round of checks is over is read when its last check comes in, so the builder's
  // fixes made after it fall into the next re-check.
  private async stamp(sessionId: string, item: WorkItem): Promise<void> {
    if (item.state === 'building' || item.steps.some(({ status }) => status === 'waiting')) return
    const commit = await this.d.head(sessionId)
    if (!commit) return
    this.d.store.update((draft) => {
      const target = draft.sessions
        .find(({ id }) => id === sessionId)
        ?.work?.items.find(({ id }) => id === item.id)
      if (target) target.checkedAt = commit
    })
  }

  private async status(
    ctx: MolylabContext,
    id: string | undefined
  ): Promise<{ rules: string[]; items: ReturnType<typeof itemStatus>[] }> {
    const { session, flow, chain } = caller(this.d.store, ctx)
    const items = id === undefined ? (session.work?.items ?? []) : [findItem(session.work, id)]
    const file = await this.d.checks.read(chain)
    return {
      rules: skillFlowRules(flow, session.skillFlow !== undefined),
      items: items.map((item) => itemStatus(item, file.items[item.id] ?? emptyChecks()))
    }
  }
}
