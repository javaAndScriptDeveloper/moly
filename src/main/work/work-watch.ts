import type { Task, TurnEnd, WorkItem } from '../../shared/types'
import type { SessionManager, ToolCallHandler } from '../agents/session-manager'
import { needsReplyCheck } from '../agents/quick-replies'
import { git } from '../git'
import type { StateStore } from '../store'
import { chainOf } from './chain'
import { flowSession } from './flow-session'
import { checkedApart } from './fresh-checks'
import { planNudge } from './nudge-policy'
import { activeDuring, EditCalls, noteUnchecked, trackedPath, workActive } from './unchecked'

type Worktree = Pick<Task, 'projectId' | 'worktreePath'>

// Watches sessions whose items run under a flow: nudges at turn end, and while the session's own
// flow is on, notes the changes no work item covers.
export class WorkWatch {
  private readonly edits = new Map<string, EditCalls>()
  private readonly turns = new Map<string, { head: string | null; items: WorkItem[] }>()

  constructor(
    private readonly d: {
      store: Pick<StateStore, 'read' | 'update'>
      sessions: Pick<SessionManager, 'enqueue' | 'getPendingAttention'>
      gitEnv: (projectId: string) => Promise<NodeJS.ProcessEnv>
      continuing: (sessionId: string) => boolean
      // Called once when an item of the session becomes stuck.
      itemStuck: (sessionId: string) => Promise<void>
    }
  ) {}

  // Runs for every tool call of every live session, so it reads only what it needs.
  readonly toolCall: ToolCallHandler = (sessionId, update) => {
    const target = this.d.store.read((state) => {
      const live = flowSession(state, sessionId)
      return (
        live?.session.skillFlow && {
          worktree: live.task.worktreePath,
          active: workActive(live.session.work)
        }
      )
    })
    if (!target) return
    const calls = this.edits.get(sessionId) ?? new EditCalls()
    this.edits.set(sessionId, calls)
    const files = calls.observe(update).flatMap((path) => trackedPath(target.worktree, path) ?? [])
    if (files.length) this.note(sessionId, files, target.active)
  }

  async turnStarted(sessionId: string): Promise<void> {
    const target = this.d.store.read((state) => {
      const live = flowSession(state, sessionId)
      return live && { worktree: worktreeOf(live.task), items: live.session.work?.items ?? [] }
    })
    if (!target) return
    this.turns.set(sessionId, { head: await this.head(target.worktree), items: target.items })
  }

  async turnEnded(event: TurnEnd): Promise<void> {
    const id = event.sessionId
    this.edits.delete(id)
    const worktree = this.d.store.read((state) => {
      const live = flowSession(state, id)
      return live && worktreeOf(live.task)
    })
    if (!worktree) {
      this.turns.delete(id)
      return
    }
    const before = this.turns.get(id)
    const head = await this.head(worktree)
    const files =
      before?.head && head && head !== before.head
        ? await this.committed(worktree, before.head)
        : []
    const live = this.d.store.read((state) => {
      const found = flowSession(state, id)
      if (!found) return null
      const { work, pendingQuestion, operatorWait } = found.session
      const items = work?.items ?? []
      return {
        task: found.task,
        notes: found.session.skillFlow !== undefined,
        items,
        checkedApart: checkedApart(state, chainOf(found.session), items),
        asked: Boolean(pendingQuestion || operatorWait),
        queued: state.pendingPrompts.some(
          (prompt) => prompt.sessionId === id && prompt.status === 'queued'
        )
      }
    })
    if (!live) return
    if (live.notes && files.length) this.note(id, files, activeDuring(before?.items, live.items))
    if (live.items.length) this.markLanded(id, await this.landed(live.task, head))
    const attention = this.d.sessions.getPendingAttention()
    const plan = planNudge({
      cleanEnd:
        event.started && !event.retrying && event.stopReason === 'end_turn' && event.error === null,
      askedUser: needsReplyCheck(event.finalMessage),
      queued: live.queued,
      waitingOnUser:
        attention.requests.some((request) => request.sessionId === id) ||
        Object.hasOwn(attention.quickReplies, id) ||
        live.asked,
      continuing: this.d.continuing(id),
      checkedApart: live.checkedApart,
      items: live.items
    })
    if (plan)
      this.d.store.update((draft) => {
        const work = draft.sessions.find((entry) => entry.id === id)?.work
        if (work) work.items = plan.items
      })
    this.turns.set(id, { head, items: plan?.items ?? live.items })
    // Before the prompt, so a prompt that fails to queue cannot hide a stuck item.
    if (plan?.stuck) void this.d.itemStuck(id)
    if (plan?.text)
      await this.d.sessions.enqueue(id, { origin: 'message', text: plan.text, startsTurn: true })
  }

  forget(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.edits.delete(id)
      this.turns.delete(id)
    }
  }

  private note(sessionId: string, files: string[], active: boolean): void {
    this.d.store.update((draft) => {
      const session = draft.sessions.find(({ id }) => id === sessionId)
      if (!session) return
      session.work = noteUnchecked(
        session.work ?? { chain: chainOf(session), items: [], unchecked: [] },
        files,
        active
      )
    })
  }

  private markLanded(sessionId: string, landed: boolean): void {
    const current = this.d.store.read(
      (state) => state.sessions.find(({ id }) => id === sessionId)?.work?.landed === true
    )
    if (current === landed) return
    this.d.store.update((draft) => {
      const work = draft.sessions.find(({ id }) => id === sessionId)?.work
      if (!work) return
      if (landed) work.landed = true
      else delete work.landed
    })
  }

  // Landed: the branch has commits of its own and every one of them is in the base ref. Only checked at a
  // turn end against the task's base ref, so a squash merge, a merge after the last turn, or an adopted
  // task (its base is a fixed commit) is not detected.
  private async landed(task: Task, head: string | null): Promise<boolean> {
    if (!head || !task.baseCommit || head === task.baseCommit) return false
    try {
      const env = await this.d.gitEnv(task.projectId)
      const outside = await git(
        task.worktreePath,
        ['rev-list', '--count', head, `^${task.baseRef}`],
        env
      )
      return outside.trim() === '0'
    } catch (error) {
      console.error('Checking whether the branch landed failed', error)
      return false
    }
  }

  private async head(task: Worktree): Promise<string | null> {
    try {
      const env = await this.d.gitEnv(task.projectId)
      return (await git(task.worktreePath, ['rev-parse', '--verify', '-q', 'HEAD'], env)).trim()
    } catch (error) {
      console.error('Reading the worktree head failed', error)
      return null
    }
  }

  private async committed(task: Worktree, from: string): Promise<string[]> {
    try {
      const env = await this.d.gitEnv(task.projectId)
      const out = await git(
        task.worktreePath,
        ['log', '--no-merges', '--name-only', '-z', '--format=', `${from}..HEAD`],
        env
      )
      return out
        .split('\0')
        .map((line) => line.trim())
        .flatMap((file) => (file ? (trackedPath(task.worktreePath, file) ?? []) : []))
    } catch (error) {
      console.error('Reading new commits failed', error)
      return []
    }
  }
}

function worktreeOf({ projectId, worktreePath }: Task): Worktree {
  return { projectId, worktreePath }
}
