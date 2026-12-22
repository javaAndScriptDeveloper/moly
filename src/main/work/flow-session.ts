import type { AppState, Session, SessionSkillFlow, Task } from '../../shared/types'
import { workFlow } from '../../shared/work-flow'

// The one rule for whose work items the tools and the watcher act on: a session whose items run
// under a flow and that is not being removed, handed on or archived.
export function flowSession(
  state: AppState,
  sessionId: string
): { session: Session; task: Task; flow: SessionSkillFlow } | null {
  const live = liveSession(state, sessionId)
  const flow = live && workFlow(live.session)
  return live && flow ? { ...live, flow } : null
}

// What the author acts on from the panel: any such session with work items, flow or not, so the
// items of a session that lost its flow can still be skipped or closed.
export function workSession(
  state: AppState,
  sessionId: string
): { session: Session; task: Task } | null {
  const live = liveSession(state, sessionId)
  return live?.session.work ? live : null
}

function liveSession(state: AppState, sessionId: string): { session: Session; task: Task } | null {
  const session = state.sessions.find(({ id }) => id === sessionId)
  if (!session || session.removing || session.supersededBy || session.archivedAt) return null
  const task = state.tasks.find(({ id }) => id === session.taskId)
  return task ? { session, task } : null
}
