import type { SessionStatus } from '../../shared/types'
import type { ToolArgs } from './chat-thread'
import { plural, t } from './strings/t'

type ToolStatus = ToolArgs['status']

export type GlyphState =
  | 'waiting'
  | 'error'
  | 'paused'
  | 'done'
  | 'running'
  | 'queued'
  | 'idle'
  | 'info'
  | 'warning'
  | 'disconnected'

// A stopped session shows the idle glyph.
export function sessionGlyph(session: {
  status: SessionStatus
  paused: boolean
  needsYou: boolean
  done: boolean
  backgroundRunning?: number
}): GlyphState {
  if (session.needsYou) return 'waiting'
  if (session.paused) return 'paused'
  if (session.status === 'error') return 'error'
  if (session.status === 'running' || (session.backgroundRunning ?? 0) > 0) return 'running'
  if (session.status === 'queued') return 'queued'
  if (session.done) return 'done'
  return 'idle'
}

export function toolGlyph(status: ToolStatus): GlyphState {
  const glyphs: Record<ToolStatus, GlyphState> = {
    pending: 'queued',
    in_progress: 'running',
    completed: 'done',
    failed: 'error',
    interrupted: 'idle'
  }
  return glyphs[status]
}

export function sessionGlyphLabel(session: Parameters<typeof sessionGlyph>[0]): string {
  const glyph = sessionGlyph(session)
  if (glyph !== 'running') return t(`status.${glyph}`)
  if (session.status === 'running') return t('status.agentWorking')
  const count = session.backgroundRunning ?? 0
  return plural('status.backgroundTasks', count)
}
