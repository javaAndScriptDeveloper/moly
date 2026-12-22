import { ListChecks, PanelRight } from 'lucide-react'
import { Fragment } from 'react'
import type { Session } from '../../../shared/types'
import { useFlowEvidence } from '../hooks'
import { flowLine } from '../skill-flow-line'
import { showSkillFlowPanel, useMoly } from '../store'
import { t } from '../strings/t'
import { SkillFlowPips } from './SkillFlowPips'

const TONE = { quiet: 'text-muted', warn: 'text-st-wait', err: 'text-st-error' }

// One line above the composer; the panel holds the rest.
export function SkillFlowLine({ session }: { session: Session }): React.JSX.Element | null {
  const line = flowLine(session.work, useFlowEvidence(session))
  const panelOpen = useMoly((store) => store.skillFlowPanels[session.id] === true)
  if (!line) return null
  return (
    <button
      type="button"
      aria-label={t('work.line.open')}
      className="mb-1.5 flex h-[30px] w-full items-center gap-2.5 overflow-hidden rounded-md border border-line pr-2 pl-2.5 text-left text-xs whitespace-nowrap hover:bg-fill"
      onClick={() => showSkillFlowPanel(session.id, true)}
    >
      <ListChecks className="lucide size-3.5 flex-none text-muted" />
      {line.title !== null && (
        <span className="flex flex-none items-center gap-1.5">
          <span className="max-w-[200px] truncate text-fg-2">{line.title}</span>
          <SkillFlowPips pips={line.pips} />
          {line.step && <span className="text-muted">{line.step}</span>}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">
        {line.notes.map(({ text, tone }, index) => (
          <Fragment key={text}>
            {(index > 0 || line.title !== null) && <span className="text-faint"> · </span>}
            <span className={TONE[tone]}>{text}</span>
          </Fragment>
        ))}
      </span>
      <PanelRight
        className={`lucide size-3.5 flex-none ${panelOpen ? 'text-accent-ink' : 'text-muted'}`}
      />
    </button>
  )
}
