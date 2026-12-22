import { isLiveSession } from './sessions'
import type { Session, SessionSkillFlow, SessionWork, WorkItem } from './types'

export function isOpenItem(item: WorkItem): boolean {
  return item.state !== 'done'
}

export function hasOpenItems(work: SessionWork): boolean {
  return work.items.some(isOpenItem)
}

// The flow a session's work items run under: its own, else the one it had when it was turned off,
// for as long as an item it opened is not done. Only the session's own flow opens new items.
export function workFlow(session: Pick<Session, 'skillFlow' | 'work'>): SessionSkillFlow | null {
  if (session.skillFlow) return session.skillFlow
  return session.work?.flow && hasOpenItems(session.work) ? session.work.flow : null
}

// A live session whose open work items have no flow to report to, as after the flow was lost
// mid-check: its work tools refuse until the flow is restored. Empty when nothing is stranded.
export function openItemsWithoutFlow(session: Session): WorkItem[] {
  if (!isLiveSession(session) || workFlow(session)) return []
  return session.work?.items.filter(isOpenItem) ?? []
}
