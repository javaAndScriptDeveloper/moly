import type { AppState, PresetResult, Session, WorkChecks, WorkItem } from '../../shared/types'
import { t, tEnglish } from '../../renderer/src/strings/t'
import { namedFiles } from '../../shared/named-files'
import { openItemsWithoutFlow } from '../../shared/work-flow'
import type { SessionManager } from '../agents/session-manager'
import { validateSkillName } from '../skills/placement'
import type { StateStore } from '../store'
import { chainOf } from './chain'
import type { ChecksFiles } from './checks-files'
import { editFlow, restoredFlow, turnFlowOff } from './flow-edit'
import { logTotalsFailure, type SkillStats } from './skill-stats'
import { moveToFixed } from './stats'
import { flowSession, workSession } from './flow-session'
import { changeItem } from './save-item'
import type { CheckSessions } from './check-sessions'
import { fixesPrompt } from './fresh-checks'
import { heldSteps } from '../../shared/work-step-state'
import { stepName } from '../../shared/work-step'
import {
  closeItem,
  dismissLook,
  emptyChecks,
  findItem,
  fixRemarkAnyway,
  remarksOf,
  reopenItem,
  runAgain,
  skipStep,
  unskipStep,
  type ItemChecks
} from './work-items'

const NAMED_FILES = 20

// What the user does from the Skill flow panel: reading the remarks, dismissing, and sending work back.
export class WorkPanel {
  constructor(
    private readonly d: {
      store: Pick<StateStore, 'read' | 'update'>
      checks: Pick<ChecksFiles, 'read' | 'update'>
      stats: Pick<SkillStats, 'update' | 'today'>
      sessions: Pick<SessionManager, 'enqueue'>
      checkers: Pick<CheckSessions, 'start'>
      // While a task's failed tests are fixed, only the tests check the fix: no checker starts.
      fixingTests: (builderId: string) => boolean
      placeInSpace: (spaceId: string, names: string[]) => Promise<PresetResult>
      // Wakes the orchestrator task the session builds, if any, so it moves on from the change.
      itemChanged: (sessionId: string) => Promise<void>
    }
  ) {}

  async read(sessionId: string): Promise<WorkChecks> {
    const session = this.d.store.read((state) => state.sessions.find(({ id }) => id === sessionId))
    if (!session?.work) return {}
    const file = await this.d.checks.read(chainOf(session))
    return Object.fromEntries(
      session.work.items.map((item) => [
        item.id,
        remarksOf(file.items[item.id] ?? emptyChecks(), item)
      ])
    )
  }

  async fixAnyway(sessionId: string, itemId: string, finding: string): Promise<void> {
    const session = this.session(sessionId)
    const item = findItem(session.work, itemId)
    const file = await this.d.checks.read(chainOf(session))
    const remark = remarksOf(file.items[itemId] ?? emptyChecks(), item)
      .flatMap((step) => step.remarks)
      .find(({ id }) => id === finding)
    if (remark?.outcome !== 'declined') throw new Error(t('work.notDeclined', { finding }))
    const { move } = await this.change(sessionId, itemId, (current, checks) =>
      fixRemarkAnyway(current, checks, finding)
    )
    if (move)
      await this.d.stats
        .update((stats) => moveToFixed(stats, move.day, move.skill))
        .catch(logTotalsFailure)
    await this.d.sessions.enqueue(sessionId, {
      origin: 'message',
      text: tEnglish('work.fixAnyway', {
        finding,
        item: item.id,
        title: item.title,
        remark: remark.text
      }),
      startsTurn: true
    })
  }

  async dismiss(sessionId: string, itemId: string): Promise<void> {
    await this.change(sessionId, itemId, dismissLook)
  }

  // Needs the session's work tools. A fresh flow starts checkers for every waiting step of the item
  // no live checker holds; any other flow asks the builder to run the step and report it.
  async runStepAgain(sessionId: string, itemId: string, step: string): Promise<void> {
    this.session(sessionId, workSession)
    const run = this.d.store.read((state) => {
      const found = flowSession(state, sessionId)
      return (
        found && {
          fresh: found.flow.fresh !== undefined,
          held: heldSteps(state, chainOf(found.session), itemId).has(step)
        }
      )
    })
    if (!run) throw new Error(t('work.runAgain.toolsOff'))
    if (run.fresh && this.d.fixingTests(sessionId)) throw new Error(t('work.runAgain.fixingTests'))
    if (run.fresh && run.held) throw new Error(t('work.runAgain.running', { step: stepName(step) }))
    await this.changeAndWake(
      sessionId,
      itemId,
      (item, checks) => ({ item: runAgain(item, checks, step), checks }),
      ({ item }) =>
        run.fresh
          ? this.d.checkers.start(sessionId, itemId)
          : this.tell(
              sessionId,
              tEnglish('work.runAgain.prompt', { skill: step, title: item.title, item: item.id })
            )
    )
  }

  // With no step left waiting, the builder gets the remarks still waiting for its decision.
  async skipStep(sessionId: string, itemId: string, step: string): Promise<void> {
    await this.changeAndWake(
      sessionId,
      itemId,
      (item, checks) => skipStep(item, checks, step),
      async (changed) => {
        const toolsOn = this.d.store.read((state) => flowSession(state, sessionId) !== null)
        const text = toolsOn && fixesPrompt(changed.item, changed.checks)
        if (text) await this.tell(sessionId, text)
      }
    )
  }

  async unskipStep(sessionId: string, itemId: string, step: string): Promise<void> {
    await this.changeAndWake(sessionId, itemId, (item, checks) => unskipStep(item, checks, step))
  }

  async closeItem(sessionId: string, itemId: string): Promise<void> {
    await this.changeAndWake(sessionId, itemId, (item, checks) => ({
      item: closeItem(item),
      checks
    }))
  }

  async reopenItem(sessionId: string, itemId: string): Promise<void> {
    await this.changeAndWake(sessionId, itemId, (item, checks) => ({
      item: reopenItem(item, checks),
      checks
    }))
  }

  // The list clears when the agent starts a work item for these files.
  async checkUnchecked(sessionId: string): Promise<void> {
    const files = this.session(sessionId).work?.unchecked ?? []
    if (files.length === 0) throw new Error(t('work.noUnchecked'))
    await this.d.sessions.enqueue(sessionId, {
      origin: 'message',
      text: tEnglish('work.checkChanges', { files: namedFiles(files, NAMED_FILES, tEnglish) }),
      startsTurn: true
    })
  }

  // Skills the edit adds are placed in the session's space first, so no step names a skill the agent lacks.
  async editFlow(sessionId: string, skills: string[]): Promise<PresetResult | null> {
    const before = this.d.store.read((state) => {
      const live = flowSession(state, sessionId)
      const space = state.projects.find(({ id }) => id === live?.task.projectId)?.spaceId
      return live && { ...live.session, spaceId: space }
    })
    const flow = before?.skillFlow
    if (!flow) throw new Error(t('work.notActive'))
    skills.forEach(validateSkillName)
    // Refuses an invalid flow before anything is placed; the edit itself is made after placement.
    editFlow(flow, before.work, skills)
    const added = skills.filter((name) => !flow.skills.includes(name))
    const placed = added.length ? await this.place(before.spaceId, added) : null
    // Placement waits on the skills queue; the edit applies to the session as it is now.
    const session = this.session(sessionId)
    if (!session.skillFlow) throw new Error(t('work.notActive'))
    const edit = editFlow(session.skillFlow, session.work, skills)
    this.d.store.update((draft) => {
      const target = draft.sessions.find(({ id }) => id === sessionId)
      if (!target) return
      target.skillFlow = edit.flow
      if (edit.work) target.work = edit.work
    })
    if (edit.line)
      await this.d.sessions.enqueue(sessionId, {
        origin: 'message',
        text: edit.line,
        startsTurn: false
      })
    return placed
  }

  private async place(spaceId: string | undefined, names: string[]): Promise<PresetResult> {
    if (!spaceId) throw new Error(t('work.flow.noSpace'))
    const result = await this.d.placeInSpace(spaceId, names)
    if (result.failed.length)
      throw new Error(
        t('work.flow.placeFailed', {
          reasons: result.failed.map(({ path, message }) => `${path}: ${message}`).join('\n')
        })
      )
    return result
  }

  // Applies to new work only: items not done yet keep running under the flow until they are done.
  async turnOff(sessionId: string): Promise<void> {
    if (!this.session(sessionId).skillFlow) throw new Error(t('work.checksOff'))
    this.d.store.update((draft) => {
      const target = draft.sessions.find(({ id }) => id === sessionId)
      if (target) turnFlowOff(target)
    })
  }

  // Brings the tools back for open items whose flow was lost, then asks the agent to finish them;
  // the line waits in the queue behind a running turn.
  async restore(sessionId: string): Promise<void> {
    let restored: string[] = []
    this.d.store.update((draft) => {
      const target = draft.sessions.find(({ id }) => id === sessionId)
      const items = target ? openItemsWithoutFlow(target) : []
      if (!target?.work || items.length === 0) return
      target.work.flow = restoredFlow(items)
      restored = items.map(({ id }) => id)
    })
    if (restored.length === 0) throw new Error(t('work.notLost'))
    await this.tell(
      sessionId,
      tEnglish('work.restored', { items: new Intl.ListFormat('en').format(restored) })
    )
  }

  // The author's changes to an item reach sessions that lost their flow too (workSession).
  private session(
    sessionId: string,
    find: (state: AppState, id: string) => { session: Session } | null = flowSession
  ): Session {
    const found = this.d.store.read((state) => find(state, sessionId))
    if (!found) throw new Error(t('work.notActive'))
    return found.session
  }

  // The task is woken even when telling the agent fails, since the change is already saved. Woken
  // after the agent is told, so the task sees the builder busy with the prompt.
  private async changeAndWake<T extends { item: WorkItem; checks: ItemChecks }>(
    sessionId: string,
    itemId: string,
    apply: (item: WorkItem, checks: ItemChecks) => T,
    then?: (changed: T) => Promise<void>
  ): Promise<void> {
    const changed = await this.change(sessionId, itemId, apply)
    try {
      await then?.(changed)
    } finally {
      await this.d.itemChanged(sessionId)
    }
  }

  private async tell(sessionId: string, text: string): Promise<void> {
    await this.d.sessions.enqueue(sessionId, { origin: 'message', text, startsTurn: true })
  }

  private async change<T extends { item: WorkItem; checks: ItemChecks }>(
    sessionId: string,
    itemId: string,
    apply: (item: WorkItem, checks: ItemChecks) => T
  ): Promise<T> {
    const session = this.session(sessionId, workSession)
    return changeItem(
      this.d,
      sessionId,
      chainOf(session),
      () => this.session(sessionId, workSession).work,
      itemId,
      apply
    )
  }
}
