import type { Session } from '../../../shared/types'
import { openItemsWithoutFlow } from '../../../shared/work-flow'
import { run } from '../store'
import { listNames, t } from '../strings/t'
import { StatusGlyph } from './StatusGlyph'

// Open work items whose flow was lost cannot be reported or closed by the agent until it comes back.
export function LostWorkTools({ session }: { session: Session }): React.JSX.Element | null {
  const stranded = openItemsWithoutFlow(session)
  if (stranded.length === 0) return null
  return (
    <div
      role="status"
      className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-4 text-xs"
    >
      <StatusGlyph state="error" />
      <span className="min-w-0 truncate">
        {t('work.lostTools', { items: listNames(stranded.map(({ id }) => id)) })}
      </span>
      <button
        type="button"
        className="btn ml-auto"
        onClick={() => run(window.moly.restoreWorkTools(session.id), session.id)}
      >
        {t('work.restoreTools')}
      </button>
    </div>
  )
}
