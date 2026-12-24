import { latestSentence, shorten } from '../shared/latest-sentence'
import type { MolyEvent, Session, Settings, Task, TurnEnd } from '../shared/types'
import { t } from '../renderer/src/strings/t'
import { sessionLabel } from './session-label'
import type { StateStore } from './store'

const BANNER_TITLE_LIMIT = 80
const BANNER_BODY_LIMIT = 160

export type NotificationType = keyof Settings['notifications']
export interface AppNotification {
  type: NotificationType
  sessionId: string | null
  title: string
  body: string
}

export class Notifier {
  private readonly waiting = new Set<string>()
  private readonly running = new Set<string>()
  private readonly replies = new Map<string, string>()

  constructor(
    private readonly deps: {
      store: StateStore
      show: (notification: AppNotification) => void
      setBadge: (count: number) => void
      isFocused: () => boolean
    }
  ) {}

  observe(event: MolyEvent): void {
    switch (event.type) {
      case 'permission-request':
        this.permissionRequested(event)
        break
      case 'permission-resolved':
        if (this.waiting.delete(event.requestId)) this.deps.setBadge(this.waiting.size)
        break
      case 'session-status':
        this.statusChanged(event)
        break
    }
  }

  private permissionRequested(event: Extract<MolyEvent, { type: 'permission-request' }>): void {
    if (this.waiting.has(event.requestId)) return
    this.waiting.add(event.requestId)
    this.deps.setBadge(this.waiting.size)
    const context = this.sessionContext(event.sessionId)
    if (!context) return
    const { session, task } = context
    this.notify({
      type: 'waiting',
      sessionId: session.id,
      title: t('notifications.waitingTitle', { session: session.name }),
      body: event.title
        ? t('notifications.waitingBody', { task: task.title, request: event.title })
        : task.title
    })
  }

  private statusChanged(event: Extract<MolyEvent, { type: 'session-status' }>): void {
    const reply = this.replies.get(event.sessionId)
    this.replies.delete(event.sessionId)
    if (event.status === 'running') {
      this.running.add(event.sessionId)
      return
    }
    const wasRunning = this.running.delete(event.sessionId)
    if (!wasRunning || (event.status !== 'idle' && event.status !== 'error')) return
    const context = this.sessionContext(event.sessionId)
    if (!context) return
    const { session, task } = context
    // The process that asked was replaced, so its turn is over while the question still waits.
    const stillAsks = session.pendingQuestion?.restored === true
    if (session.limitHit || (event.status === 'idle' && (session.spawnedBySessionId || stillAsks)))
      return
    this.notify({
      type: 'finished',
      sessionId: session.id,
      title: t(
        event.status === 'error' ? 'notifications.stoppedTitle' : 'notifications.finishedTitle',
        { session: session.name }
      ),
      body: event.error
        ? t('notifications.errorBody', { task: task.title, error: event.error })
        : reply || task.title
    })
  }

  onTurnEnd(event: TurnEnd): void {
    if (event.retrying) return
    if (this.running.has(event.sessionId)) {
      this.replies.set(event.sessionId, latestSentence(event.finalMessage))
    }
    if (event.error !== null || event.origins.includes('compact')) return
    const context = this.sessionContext(event.sessionId)
    if (!context?.session.spawnedBySessionId || context.session.checker || context.session.limitHit)
      return
    this.notify({
      type: 'spawned',
      sessionId: event.sessionId,
      title: t('comms.spawnedTitle', {
        label: sessionLabel(this.deps.store.get(), event.sessionId)
      }),
      body: context.task.title
    })
  }

  private sessionContext(sessionId: string): { session: Session; task: Task } | undefined {
    const state = this.deps.store.get()
    const session = state.sessions.find(({ id }) => id === sessionId)
    const task = state.tasks.find(({ id }) => id === session?.taskId)
    if (!session || !task) return
    return { session, task }
  }

  notify(notification: AppNotification): void {
    if (!this.deps.store.get().settings.notifications[notification.type]) return
    // macOS cuts long banners mid-word.
    if (!this.deps.isFocused())
      this.deps.show({
        ...notification,
        title: shorten(notification.title, BANNER_TITLE_LIMIT),
        body: shorten(notification.body, BANNER_BODY_LIMIT)
      })
  }
}
