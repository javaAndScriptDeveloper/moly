import { X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import type { AppState } from '../../../shared/types'
import { countChanges, mainChanges, type ChangelogEntry } from '../changelog'
import type { GlyphState } from '../glyphs'
import { useAbout, useReleaseUpdate } from '../hooks'
import { pauseOffscreen } from '../offscreen-motion'
import { openSettings, run, useMoly } from '../store'
import { plural, t, type StringKey } from '../strings/t'
import {
  updateItems,
  type AgentItem,
  type MolyItem,
  type MolyUpdate,
  type UpdateAction,
  type UpdateItem,
  type UpdateState
} from '../update-card-view'
import { AgentLogo } from './AgentLogo'
import { MolyPeek } from './MolyPeek'
import { StatusGlyph } from './StatusGlyph'
import { WhatsNewDialog } from './WhatsNewDialog'

const LABEL: Record<UpdateAction['kind'], StringKey> = {
  update: 'updateCard.update',
  retry: 'updateCard.tryAgain',
  later: 'updateCard.later',
  check: 'updateCard.check',
  'see-failed': 'updateCard.checkFailed',
  restart: 'updateCard.restart',
  'retry-moly': 'updateCard.tryAgain',
  'later-moly': 'updateCard.later'
}

function perform(action: UpdateAction): void {
  switch (action.kind) {
    case 'update':
    case 'retry':
      return run(window.moly.updateCli(action.agent))
    case 'later':
      return run(window.moly.postponeCliUpdate(action.agent))
    case 'check':
      return run(window.moly.runSelfCheck())
    case 'see-failed':
      return openSettings('about')
    case 'restart':
      return run(window.moly.softRestart())
    case 'retry-moly':
      return run(window.moly.retryMolyUpdate())
    case 'later-moly':
      return run(window.moly.postponeMolyUpdate(action.offer))
  }
}

// An event that lands before the first read is newer, so the read never replaces it.
function useMolyUpdate(): MolyUpdate {
  const release = useReleaseUpdate()
  const [known, setKnown] = useState<Partial<Omit<MolyUpdate, 'release'>>>({})
  useEffect(() => {
    const off = window.moly.onEvent((event) => {
      if (event.type === 'restart-state')
        setKnown((known) => ({ ...known, restarting: event.running }))
      if (event.type === 'installed-build')
        setKnown((known) => ({ ...known, installed: event.version }))
      if (event.type === 'update-ready') setKnown((known) => ({ ...known, ready: event.update }))
    })
    run(
      window.moly
        .installedVersion()
        .then((installed) => setKnown((known) => ({ installed, ...known })))
    )
    run(window.moly.readyUpdate().then((ready) => setKnown((known) => ({ ready, ...known }))))
    return off
  }, [])
  return { ready: null, installed: null, restarting: null, ...known, release }
}

// One shape per state, so a state reads without its colour; an update on offer has none.
const GLYPH: Record<UpdateState, GlyphState | null> = {
  available: null,
  ready: null,
  updating: 'running',
  installed: 'done',
  failed: 'error'
}

function UpdateBody({
  item,
  children
}: {
  item: UpdateItem
  children?: ReactNode
}): React.JSX.Element {
  return (
    <>
      <div role="status" className="[overflow-wrap:anywhere]">
        <p className="text-[15px] leading-[21px] font-semibold">{item.title}</p>
        {item.line && <p className="mt-[3px] text-[13px] leading-[19px] text-fg-2">{item.line}</p>}
      </div>
      {item.state === 'updating' && (
        <div ref={pauseOffscreen} className="update-progress" aria-hidden="true" />
      )}
      {children}
      <div className="mt-3.5 flex flex-wrap gap-2 empty:hidden">
        {item.actions.map((action) => (
          <button
            key={action.kind}
            type="button"
            className={LABEL[action.kind] === 'updateCard.later' ? 'btn' : 'btn btn-primary'}
            onClick={() => perform(action)}
          >
            {t(LABEL[action.kind])}
          </button>
        ))}
      </div>
    </>
  )
}

function MainChanges({ news }: { news: ChangelogEntry[] }): React.JSX.Element {
  return (
    <>
      <h2 className="mt-3 text-[13px] leading-[19px] font-semibold">{t('updateCard.whatsNew')}</h2>
      <ul
        lang="en"
        className="mt-0.5 grid list-disc gap-[3px] pl-3.5 text-[13px] leading-[19px] [overflow-wrap:anywhere] text-fg-2 marker:text-muted"
      >
        {mainChanges(news).map((text, index) => (
          <li key={index}>{text}</li>
        ))}
      </ul>
    </>
  )
}

// In both rows the title says what the picture shows, so the picture is hidden from screen readers.
function MolyRow({
  item,
  alone,
  onShowChanges
}: {
  item: MolyItem
  // Beside agent rows only the link shows, so the card stays short.
  alone: boolean
  onShowChanges: () => void
}): React.JSX.Element {
  const changes = countChanges(item.news)
  const glyph = GLYPH[item.state]
  return (
    <div className="relative">
      <div className="update-scene" aria-hidden="true">
        <MolyPeek state={item.state} />
        <span className="update-say">{glyph ? <StatusGlyph state={glyph} /> : item.version}</span>
      </div>
      {item.state === 'installed' && (
        <button
          type="button"
          className="icon-btn absolute top-2 right-2 hover:bg-[rgba(255,255,255,0.18)] [&_.lucide]:text-[#fff]"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => run(window.moly.closeMolyUpdatedCard())}
        >
          <X />
        </button>
      )}
      <div className="p-4">
        <UpdateBody item={item}>
          {changes > 0 && (
            <>
              {alone && <MainChanges news={item.news} />}
              <button
                type="button"
                className="mt-1.5 text-[13px] leading-[19px] font-medium text-accent-ink underline underline-offset-[3px] hover:decoration-2"
                onClick={onShowChanges}
              >
                {plural('updateCard.allChanges', changes)}
              </button>
            </>
          )}
        </UpdateBody>
      </div>
    </div>
  )
}

function AgentRow({ item }: { item: AgentItem }): React.JSX.Element {
  const { closed } = item
  const glyph = GLYPH[item.state]
  return (
    <div className="flex gap-3.5 p-4">
      <span className="update-mark" aria-hidden="true">
        <AgentLogo agent={item.id} title={null} decorative />
        {glyph && (
          <span className="update-badge">
            <StatusGlyph state={glyph} />
          </span>
        )}
      </span>
      <div className="min-w-0 flex-1">
        <UpdateBody item={item} />
      </div>
      {closed && (
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => run(window.moly.updateSettings({ cliNoticeClosed: closed }))}
        >
          <X />
        </button>
      )}
    </div>
  )
}

export function UpdateCard({ state }: { state: AppState }): React.JSX.Element {
  const status = useMoly((store) => store.cliUpdateStatus)
  const check = useMoly((store) => store.cliCheck)
  const moly = useMolyUpdate()
  const about = useAbout()
  // Kept as it was opened, so a check that changes the card leaves the window being read alone.
  const [reading, setReading] = useState<MolyItem | null>(null)
  const items = updateItems({
    status,
    check,
    noticeClosed: state.settings.cliNoticeClosed,
    moly,
    molyLater: state.molyUpdateLater,
    ranRelease: state.ranRelease,
    about
  })
  const restartable = items.some(
    (item) => item.id === 'moly' && item.state === 'ready' && item.version === reading?.version
  )
  return (
    <>
      {items.length > 0 && (
        <section aria-label={t('updateCard.title')} className="update-card">
          <ul>
            {items.map((item) => (
              <li key={item.id} className="border-t border-line first:border-t-0">
                {item.id === 'moly' ? (
                  <MolyRow
                    item={item}
                    alone={items.length === 1}
                    onShowChanges={() => setReading(item)}
                  />
                ) : (
                  <AgentRow item={item} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {reading && (
        <WhatsNewDialog
          version={reading.version}
          entries={reading.news}
          onRestart={
            restartable
              ? () => {
                  setReading(null)
                  perform({ kind: 'restart' })
                }
              : null
          }
          onClose={() => setReading(null)}
        />
      )}
    </>
  )
}
