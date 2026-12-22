import { messageOf } from '../../shared/errors'
import { LocalizedError } from '../../shared/localized-error'
import type { Run } from '../../shared/orchestrator/builders'
import { startErrorLine } from '../diagnostics/error-line'
import { shorten } from '../../shared/latest-sentence'
import { SESSION_NAME_MAX_CHARS } from '../../shared/sessions'
import type {
  AgentKind,
  CreateSessionOptions,
  Session,
  TurnEnd,
  WorkItem
} from '../../shared/types'
import { stepName, TESTS_ONLY_STEP } from '../../shared/work-step'
import { t, tEnglish } from '../../renderer/src/strings/t'
import type { SessionManager } from '../agents/session-manager'
import type { StateStore } from '../store'
import { chainOf } from './chain'
import { checkerRun } from './checker-run'
import { flowSession } from './flow-session'
import {
  afterCheckerTurn,
  checkerOf,
  checksToStart,
  fixesPrompt,
  staleCheckers,
  stepWaiting
} from './fresh-checks'
import { MAX_NUDGES } from '../../shared/work-step-state'
import { stickItem } from './save-item'
import { stopKindOf } from '../limits/live-event'
import type { ItemChecks } from './work-items'

// Starts the sessions that run a flow's checks apart, brings their remarks to the builder and
// removes each one once it has reported or has nothing left to check.
export class CheckSessions {
  // Starts run one at a time, so two never give the same step a checker.
  private serial: Promise<void> = Promise.resolve()

  constructor(
    private readonly d: {
      store: Pick<StateStore, 'read' | 'update'>
      sessions: Pick<
        SessionManager,
        | 'createSession'
        | 'renameSession'
        | 'sendPrompt'
        | 'enqueue'
        | 'notice'
        | 'removeSession'
        | 'removeAfterTurn'
        | 'resumeQuitWork'
      >
      startOptions: (projectId: string, agent: AgentKind) => CreateSessionOptions
      whoReviews: (builderId: string) => Run | null
      startableAgents: (projectId: string) => AgentKind[]
      agentsSeeing: (
        projectId: string,
        skills: readonly string[]
      ) => Promise<Map<string, AgentKind[]>>
      continuing: (sessionId: string) => boolean
      // Only the tests check a fix of failed tests.
      fixingTests: (builderId: string) => boolean
    }
  ) {}

  // Never rejects: a check that cannot start is noted in the builder's session.
  start(builderId: string, itemId: string): Promise<void> {
    const next = this.serial.then(() => this.startNow(builderId, itemId))
    this.serial = next.catch(() => undefined)
    return next
  }

  // For checkers whose own turn end did not remove them: at launch, and once a session is removed.
  async sweep(): Promise<void> {
    const ids = this.d.store.read((state) =>
      staleCheckers(state).filter((id) => {
        const view = checkerOf(state, id)
        return !view || view.role.reported || !stepWaiting(view)
      })
    )
    await Promise.all(ids.map((id) => this.remove(id)))
  }

  // Launch recovery prepares saved prompts before checker work can resume.
  async recover(): Promise<void> {
    const waiting = this.d.store.read((state) =>
      state.sessions.flatMap(({ id }) => {
        const view = checkerOf(state, id)
        return view && !view.role.reported && stepWaiting(view) ? [view] : []
      })
    )
    for (const { checker } of waiting)
      if (checker.quitWork !== undefined && checker.status !== 'error')
        await this.d.sessions.resumeQuitWork(checker.id)
    for (const { owner, role } of waiting) if (owner) await this.start(owner.id, role.item)
  }

  async reported(
    checkerId: string,
    builderId: string,
    changed: { item: WorkItem; checks: ItemChecks }
  ): Promise<void> {
    this.d.store.update((draft) => {
      const role = draft.sessions.find(({ id }) => id === checkerId)?.checker
      if (role) role.reported = true
    })
    const text = fixesPrompt(changed.item, changed.checks)
    if (!text) return
    try {
      await this.d.sessions.enqueue(builderId, { origin: 'message', text, startsTurn: true })
    } catch (error) {
      this.d.sessions.notice(builderId, messageOf(error))
    }
  }

  async turnEnded(event: TurnEnd): Promise<void> {
    const id = event.sessionId
    const view = this.d.store.read((state) => checkerOf(state, id))
    if (!view) return
    const { role, owner, item } = view
    const next = afterCheckerTurn({
      reported: role.reported === true,
      waiting: stepWaiting(view),
      cleanEnd:
        event.started && !event.retrying && event.stopReason === 'end_turn' && event.error === null,
      failed: event.error !== null && event.stopReason !== 'cancelled',
      continuing: Boolean(event.retrying || view.checker.backgroundWork) || this.d.continuing(id),
      reminders: role.reminders
    })
    if (next === 'remove' || next === 'replace') {
      // Not awaited: removal waits for this turn, but its replacement must hold the step before
      // the next turn-end handler decides whether the task is still being checked.
      void this.d.sessions.removeAfterTurn(id).catch(removalFailed)
      if (next === 'replace' && owner) await this.start(owner.id, role.item)
      return
    }
    if (next === 'wait') return
    this.d.store.update((draft) => {
      const current = draft.sessions.find((session) => session.id === id)?.checker
      if (current) current.reminders += 1
    })
    const title = item?.title ?? role.item
    if (next === 'remind')
      await this.d.sessions.enqueue(id, {
        origin: 'message',
        text: tEnglish('work.checker.remind', { skill: role.step, title, item: role.item }),
        startsTurn: true
      })
    else if (owner) {
      stickItem(
        this.d.store,
        owner.id,
        role.item,
        t('work.checker.didNotReport', { count: MAX_NUDGES }),
        'check-could-not-run'
      )
      this.d.sessions.notice(
        owner.id,
        t('work.checker.gaveUp', { skill: role.step, title, count: MAX_NUDGES })
      )
    }
  }

  private async startNow(builderId: string, itemId: string): Promise<void> {
    if (this.d.fixingTests(builderId)) return
    const stale = this.d.store.read((state) => {
      const live = flowSession(state, builderId)
      if (!live) return []
      const chain = chainOf(live.session)
      return staleCheckers(state).filter((id) => {
        const role = state.sessions.find((session) => session.id === id)?.checker
        return role?.chain === chain && role.item === itemId
      })
    })
    for (const id of stale) await this.remove(id)
    const plan = this.d.store.read((state) => {
      const live = flowSession(state, builderId)
      const item = live?.session.work?.items.find(({ id }) => id === itemId)
      if (!live || !item) return null
      const chain = chainOf(live.session)
      return {
        builder: live.session,
        task: live.task,
        item,
        chain,
        steps: checksToStart(live.flow, item, state, chain)
      }
    })
    if (!plan) return
    const { builder, task, item, chain } = plan
    const skills = item.recheck ? [] : plan.steps.filter((step) => step !== TESTS_ONLY_STEP)
    let reach: Promise<Map<string, AgentKind[]>> | undefined
    for (const step of plan.steps) {
      let created: string | null = null
      let agent: AgentKind | undefined
      try {
        // Read in the first step's try, so a failed read is reported as that check's failed start.
        reach ??= this.d.agentsSeeing(task.projectId, skills)
        const seeing = skills.includes(step) ? ((await reach).get(step) ?? []) : null
        const run = this.checkerRunFor(builder, task.projectId, step, seeing)
        agent = run.agent
        const { session } = await this.d.sessions.createSession(task.id, run.agent, {
          ...this.d.startOptions(task.projectId, run.agent),
          model: run.model,
          effort: run.effort,
          skillFlowId: null,
          spawnedBySessionId: builder.id,
          checker: { chain, item: item.id, step, reminders: 0 }
        })
        created = session.id
        this.d.sessions.renameSession(
          session.id,
          shorten(
            t('work.checker.name', { skill: stepName(step), title: item.title }),
            SESSION_NAME_MAX_CHARS
          )
        )
        await this.d.sessions.sendPrompt(session.id, checkerPrompt(item, step))
      } catch (error) {
        // A checker that never got its prompt would hold the step forever.
        if (created) await this.remove(created)
        stickItem(
          this.d.store,
          builder.id,
          item.id,
          t('work.checker.couldNotStart', { message: startErrorLine(error) }),
          error instanceof NoCheckerError ? 'needs-author' : stopKindOf(error, agent)
        )
        this.d.sessions.notice(
          builder.id,
          t('work.checker.startFailed', {
            skill: step,
            title: item.title,
            message: messageOf(error)
          })
        )
        return
      }
    }
  }

  private checkerRunFor(
    builder: Session,
    projectId: string,
    step: string,
    seeing: readonly AgentKind[] | null
  ): Run {
    const startable = this.d.startableAgents(projectId)
    const run = checkerRun({
      whoReviews: this.d.whoReviews(builder.id),
      builder: builder.agent,
      startable,
      seeing
    })
    if (run) return run
    if (startable.length === 0) throw new NoCheckerError('work.checker.noAgentStarts')
    throw new NoCheckerError('work.checker.noAgentSees', (say) => ({
      skill: step,
      agents: startable.map((agent) => say(`vendor.${agent}`)).join(', ')
    }))
  }

  private async remove(id: string): Promise<void> {
    await this.d.sessions.removeSession(id).catch(removalFailed)
  }
}

// No agent here can run the check, which only the author can change.
class NoCheckerError extends LocalizedError {}

function checkerPrompt(item: WorkItem, step: string): string {
  if (item.recheck) return tEnglish('work.checker.recheckPrompt', { title: item.title })
  if (step === TESTS_ONLY_STEP)
    return tEnglish('work.checker.testsOnlyPrompt', { title: item.title })
  return tEnglish('work.checker.prompt', { skill: step, title: item.title })
}

function removalFailed(error: unknown): void {
  console.error('Removing a checker session failed', error)
}
