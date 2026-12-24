import { X } from 'lucide-react'
import { useId } from 'react'
import type { ChangelogEntry } from '../changelog'
import { t } from '../strings/t'
import { ChangeGroups } from './ChangeGroups'
import { ChangelogEntries } from './ChangelogEntries'
import { useModal } from './skills/hooks'

export function WhatsNewDialog({
  version,
  entries,
  onRestart,
  onClose
}: {
  version: string
  entries: ChangelogEntry[]
  // Null when a restart would not lead into this version.
  onRestart: (() => void) | null
  onClose: () => void
}): React.JSX.Element {
  const { ref, onCancel } = useModal(onClose, false)
  const titleId = useId()
  return (
    <dialog
      ref={ref}
      onCancel={onCancel}
      onClose={onClose}
      closedby="any"
      aria-labelledby={titleId}
      className="whats-new m-auto w-[500px] rounded-[14px] bg-bg text-[13px] text-fg shadow-pop backdrop:bg-scrim"
    >
      <div className="flex max-h-[calc(100vh-48px)] flex-col">
        <header className="flex items-center gap-3 border-b border-line py-3 pr-3 pl-5">
          <h1 id={titleId} className="min-w-0 flex-1 text-[15px] leading-[21px] font-semibold">
            {t('updateCard.whatsNewIn', { version })}
          </h1>
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
          >
            <X />
          </button>
        </header>
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={titleId}
          className="min-h-0 flex-1 overflow-auto px-5 pt-1 pb-4 [overflow-wrap:anywhere]"
        >
          {entries.length > 1 ? (
            <div className="pt-3">
              <ChangelogEntries entries={entries} />
            </div>
          ) : (
            entries.map(({ version, groups }) => <ChangeGroups key={version} groups={groups} />)
          )}
        </div>
        <footer className="flex gap-2 border-t border-line px-5 py-3">
          {onRestart && (
            <button type="button" className="btn btn-primary" onClick={onRestart}>
              {t('updateCard.restart')}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
