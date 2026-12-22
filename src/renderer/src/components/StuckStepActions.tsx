import { Archive, RotateCcw, SkipForward, type LucideIcon } from 'lucide-react'
import { useId, useState } from 'react'
import type { PanelItem } from '../skill-flow-panel'
import { t } from '../strings/t'
import { ConfirmDialog } from './ConfirmDialog'

function ConfirmedAction({
  label,
  busyLabel,
  icon: Icon,
  title,
  body,
  disabled,
  describedBy,
  run
}: {
  label: string
  busyLabel: string
  icon: LucideIcon
  title: string
  body: string
  disabled: boolean
  describedBy?: string
  run: () => Promise<void>
}): React.JSX.Element {
  const [asking, setAsking] = useState(false)
  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={disabled}
        aria-describedby={describedBy}
        onClick={() => setAsking(true)}
      >
        <Icon aria-hidden />
        {label}
      </button>
      {asking && (
        <ConfirmDialog
          title={title}
          confirmLabel={label}
          busyLabel={busyLabel}
          icon={<Icon aria-hidden />}
          onConfirm={run}
          onClose={() => setAsking(false)}
        >
          <p>{body}</p>
        </ConfirmDialog>
      )}
    </>
  )
}

export function StuckStepActions({
  item,
  skill,
  name,
  sessionId,
  busy,
  toolsOn
}: {
  item: PanelItem
  skill: string
  name: string
  sessionId: string
  busy: boolean
  // Run again needs the session's work tools; skip does not.
  toolsOn: boolean
}): React.JSX.Element {
  const reasonId = useId()
  return (
    <div className="mb-1.5 ml-6">
      <div className="flex flex-wrap gap-1.5">
        <ConfirmedAction
          label={t('work.panel.runAgain')}
          busyLabel={t('work.panel.runBusy')}
          icon={RotateCcw}
          title={t('work.panel.runAsk', { step: name })}
          body={t('work.panel.runBody', { title: item.title })}
          disabled={busy || !toolsOn}
          describedBy={toolsOn ? undefined : reasonId}
          run={() => window.moly.runWorkStepAgain(sessionId, item.id, skill)}
        />
        <ConfirmedAction
          label={t('work.panel.skipStep')}
          busyLabel={t('work.panel.skipBusy')}
          icon={SkipForward}
          title={t('work.panel.skipAsk', { step: name })}
          body={t('work.panel.skipBody', { title: item.title })}
          disabled={busy}
          run={() => window.moly.skipWorkStep(sessionId, item.id, skill)}
        />
      </div>
      {!toolsOn && (
        <p id={reasonId} className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
          {t('work.runAgain.toolsOff')}
        </p>
      )}
    </div>
  )
}

export function CloseItemAction({
  item,
  sessionId,
  busy
}: {
  item: PanelItem
  sessionId: string
  busy: boolean
}): React.JSX.Element {
  return (
    <div className="mb-1.5">
      <ConfirmedAction
        label={t('work.panel.closeItem')}
        busyLabel={t('work.panel.closeBusy')}
        icon={Archive}
        title={t('work.panel.closeAsk', { title: item.title })}
        body={t('work.panel.closeBody')}
        disabled={busy}
        run={() => window.moly.closeWorkItem(sessionId, item.id)}
      />
    </div>
  )
}
