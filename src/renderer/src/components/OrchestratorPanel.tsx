import { ArrowLeft, Settings, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { reducedMotion } from '../dom'
import type { OrchestratorPanelState, OrchestratorPanelView } from '../store'
import { t } from '../strings/t'

export const ORCHESTRATOR_PANEL_ID = 'orchestrator-work'
const FLASH_MS = 1800

// The work beside the orchestrator's conversation, with its settings behind the gear. Its content
// marks each task's element with data-orchestrator-task; the panel brings the shown one into view
// and marks it for a moment.
export function OrchestratorPanel({
  shown,
  view,
  onView,
  onClose,
  tools,
  status,
  children
}: {
  shown: OrchestratorPanelState['shown']
  view: OrchestratorPanelView
  onView: (view: OrchestratorPanelView) => void
  onClose: () => void
  tools?: ReactNode
  status?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!shown) return
    const row = body.current?.querySelector(
      `[data-orchestrator-task="${CSS.escape(shown.taskId)}"]`
    )
    if (!(row instanceof HTMLElement)) return
    row.scrollIntoView({ block: 'nearest' })
    if (reducedMotion()) return
    const flash = row.animate(
      [{ backgroundColor: 'var(--sel)' }, { backgroundColor: 'var(--sel)', offset: 0.4 }, {}],
      { duration: FLASH_MS, easing: 'ease-out' }
    )
    return () => flash.cancel()
  }, [shown])
  return (
    <section
      id={ORCHESTRATOR_PANEL_ID}
      aria-label={t('orchestrator.tasks')}
      className="flex min-h-0 w-[400px] max-w-[50%] shrink-0 flex-col border-l border-line bg-bg"
    >
      <div className="pv-bar">
        {view === 'settings' && (
          <button type="button" className="btn btn-ghost" onClick={() => onView('work')}>
            <ArrowLeft className="lucide size-3.5" />
            {t('orchestrator.tasks')}
          </button>
        )}
        <h2 className="min-w-0 truncate pl-0.5 text-[13px] font-semibold">
          {t(view === 'work' ? 'orchestrator.tasks' : 'orchestrator.panel.settings')}
        </h2>
        <div className="flex-1" />
        {view === 'work' && tools}
        {view === 'work' && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('orchestrator.panel.settings')}
            title={t('orchestrator.panel.settings')}
            onClick={() => onView('settings')}
          >
            <Settings className="lucide size-3.5" />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={t('orchestrator.panel.close')}
          title={t('orchestrator.panel.close')}
          onClick={onClose}
        >
          <X className="lucide size-3.5" />
        </button>
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-3.5 pt-1.5 pb-5">
        {children}
      </div>
      {status}
    </section>
  )
}
