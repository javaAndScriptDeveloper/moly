import { ChevronDown, ChevronRight, Eye, Undo2, X } from 'lucide-react'
import { Fragment, useState } from 'react'
import { MIN_PREVIEW_WIDTH, type Session } from '../../../shared/types'
import { workFlow } from '../../../shared/work-flow'
import { errorMessage } from '../format'
import { useFlowEvidence, useWorkChecks } from '../hooks'
import { panelView, type PanelItem, type SkillRow } from '../skill-flow-panel'
import { run, showSkillFlowPanel, useMoly } from '../store'
import { listNames, plural, t } from '../strings/t'
import { LostWorkTools } from './LostWorkTools'
import { SessionSkillFlow } from './SessionSkillFlow'
import { SkillFlowPips } from './SkillFlowPips'
import type { GlyphState } from '../glyphs'
import { StatusGlyph } from './StatusGlyph'
import { CloseItemAction, StuckStepActions } from './StuckStepActions'

const ROW_GLYPHS = {
  done: 'done',
  skipped: 'paused',
  running: 'running',
  waiting: 'queued',
  'no-report': 'warning',
  'lost-contact': 'disconnected'
} as const satisfies Record<SkillRow['state'], GlyphState>

function RemarkList({ row }: { row: SkillRow }): React.JSX.Element {
  return (
    <ul className="mb-1 ml-1">
      {row.remarks.map((remark) => (
        <li key={remark.id} className="flex gap-2 py-[3px] text-xs leading-[17px] text-fg-2">
          <span
            aria-label={t(
              remark.outcome === 'fixed'
                ? 'work.panel.remarkFixed'
                : remark.outcome === 'declined'
                  ? 'work.panel.remarkDeclined'
                  : remark.outside
                    ? 'work.panel.remarkOutside'
                    : 'work.panel.remarkOpen'
            )}
            className={`w-3 flex-none text-center ${remark.outcome === 'fixed' ? 'text-st-done' : 'text-muted'}`}
          >
            {remark.outcome === 'fixed' ? '✓' : remark.outcome === 'declined' ? '✕' : '·'}
          </span>
          <span
            className={`min-w-0 [overflow-wrap:anywhere] ${remark.outcome === 'declined' ? 'text-muted' : ''}`}
          >
            {remark.text}
            {remark.outcome === 'declined' && (
              <em className="ml-1 text-[11px] not-italic">{t('work.panel.remarkDeclined')}</em>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

function SkillRows({
  item,
  sessionId,
  busy,
  toolsOn,
  act
}: {
  item: PanelItem
  sessionId: string
  busy: boolean
  toolsOn: boolean
  act: (action: Promise<unknown>) => void
}): React.JSX.Element {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const toggle = (name: string): void =>
    setOpened((current) => {
      const next = new Set(current)
      if (!next.delete(name)) next.add(name)
      return next
    })
  return (
    <>
      {item.rows.map((row) => {
        const { skill } = row
        const expandable = row.remarks.length > 0
        const open = opened.has(row.name)
        const Chevron = open ? ChevronDown : ChevronRight
        return (
          <Fragment key={row.name}>
            <button
              type="button"
              aria-expanded={expandable ? open : undefined}
              disabled={!expandable}
              className={`flex min-h-[30px] w-full items-center gap-2 rounded-[4px] px-1 text-left text-[12.5px] ${expandable ? 'hover:bg-fill' : 'cursor-default'}`}
              onClick={() => toggle(row.name)}
            >
              <StatusGlyph state={ROW_GLYPHS[row.state]} />
              <span
                className={`min-w-0 flex-1 truncate ${row.state === 'done' ? '' : 'text-muted'}`}
              >
                {row.name}
              </span>
              {row.selfCheck && (
                <span className="rounded-[4px] bg-sel px-[5px] text-[10.5px] leading-4 text-accent-ink">
                  {t('work.panel.selfCheck')}
                </span>
              )}
              <span className="flex-none text-xs text-muted">{row.summary}</span>
              {expandable && <Chevron className="lucide size-3.5 flex-none text-muted" />}
            </button>
            {open && <RemarkList row={row} />}
            {row.stuck && skill !== null && (
              <StuckStepActions
                item={item}
                skill={skill}
                name={row.name}
                sessionId={sessionId}
                busy={busy}
                toolsOn={toolsOn}
              />
            )}
            {row.state === 'skipped' && skill !== null && !item.closed && (
              <UndoButton
                label={t('work.panel.undoSkip')}
                busy={busy}
                onClick={() => act(window.moly.unskipWorkStep(sessionId, item.id, skill))}
              />
            )}
          </Fragment>
        )
      })}
    </>
  )
}

function UndoButton({
  label,
  busy,
  onClick
}: {
  label: string
  busy: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <div className="mb-1.5 ml-6">
      <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClick}>
        <Undo2 aria-hidden />
        {label}
      </button>
    </div>
  )
}

function WorthALook({
  item,
  sessionId,
  busy,
  act
}: {
  item: PanelItem
  sessionId: string
  busy: boolean
  act: (action: Promise<unknown>) => void
}): React.JSX.Element {
  const dismiss = (
    <button
      type="button"
      className="btn btn-ghost"
      disabled={busy}
      onClick={() => act(window.moly.dismissWorkLook(sessionId, item.id))}
    >
      {t('work.panel.dismiss')}
    </button>
  )
  return (
    <div className="mt-1.5 mb-2.5 rounded-md bg-[color-mix(in_srgb,var(--st-wait)_7%,transparent)] px-2.5 py-2">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-st-wait">
        <Eye className="lucide size-3.5" />
        {t('work.panel.look')}
      </div>
      {item.look.map((entry, index) => (
        <div key={entry.kind === 'stuck' ? 'stuck' : entry.finding} className="mt-1">
          {entry.kind === 'stuck' ? (
            <p className="text-[12.5px] leading-[18px]">{t('work.panel.lookStuck')}</p>
          ) : (
            <>
              <p className="text-[12.5px] leading-[18px] [overflow-wrap:anywhere]">
                {t('work.panel.lookDeclined', { remark: entry.remark })}
              </p>
              {entry.reason && (
                <p className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]">
                  {t('work.panel.lookReason', { reason: entry.reason })}
                </p>
              )}
            </>
          )}
          <div className="mt-2 flex gap-1.5">
            {entry.kind === 'declined' && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => act(window.moly.fixRemarkAnyway(sessionId, item.id, entry.finding))}
              >
                {t('work.panel.fixAnyway')}
              </button>
            )}
            {index === item.look.length - 1 && dismiss}
          </div>
        </div>
      ))}
    </div>
  )
}

function ItemBlock({
  item,
  sessionId,
  open,
  busy,
  toolsOn,
  toggle,
  act
}: {
  item: PanelItem
  sessionId: string
  open: boolean
  busy: boolean
  toolsOn: boolean
  toggle: () => void
  act: (action: Promise<unknown>) => void
}): React.JSX.Element {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="border-t border-line">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-9 w-full items-center gap-2 py-1.5 pr-2.5 pl-3 text-left hover:bg-fill"
        onClick={toggle}
      >
        <Chevron className="lucide size-3.5 flex-none text-muted" />
        <span className="min-w-0 flex-1">
          <b className="block truncate text-[13px] font-medium">{item.title}</b>
          <small className="text-[11.5px] text-muted">
            {item.status}
            {item.ticket && (
              <>
                {' · '}
                <span className="num">{item.ticket}</span>
              </>
            )}
          </small>
        </span>
        <SkillFlowPips pips={item.pips} />
      </button>
      {open && (
        <div className="pr-3 pb-2.5 pl-8">
          {item.closed && (
            <UndoButton
              label={t('work.panel.reopen')}
              busy={busy}
              onClick={() => act(window.moly.reopenWorkItem(sessionId, item.id))}
            />
          )}
          {item.stuck && <CloseItemAction item={item} sessionId={sessionId} busy={busy} />}
          {item.look.length > 0 && (
            <WorthALook item={item} sessionId={sessionId} busy={busy || !toolsOn} act={act} />
          )}
          <SkillRows item={item} sessionId={sessionId} busy={busy} toolsOn={toolsOn} act={act} />
        </div>
      )}
    </div>
  )
}

function UncheckedRow({
  files,
  busy,
  check
}: {
  files: string[]
  busy: boolean
  check: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="border-t border-line">
      <div className="flex min-h-9 items-center gap-2 py-1.5 pr-2.5 pl-3">
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => setOpen(!open)}
        >
          <Chevron className="lucide size-3.5 flex-none text-muted" />
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[13px] font-medium text-st-wait">
              {plural('work.unchecked', files.length)}
            </b>
            <small className="text-[11.5px] text-muted">{t('work.panel.unchecked')}</small>
          </span>
        </button>
        <button type="button" className="btn" disabled={busy} onClick={check}>
          {t('work.panel.checkChanges')}
        </button>
      </div>
      {open && (
        <ul className="pr-3 pb-2 pl-8">
          {files.map((file) => (
            <li key={file} className="num py-0.5 text-[11.5px] text-muted [overflow-wrap:anywhere]">
              {file}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// The Skill flow tab of the right-hand panel: the session's steps, then its work.
export function SkillFlowPanel({ session }: { session: Session }): React.JSX.Element {
  const width = useMoly((store) => store.state?.settings.previewWidth ?? null)
  const previewOpen = useMoly((store) => store.previews[session.id]?.open ?? false)
  const { checks, failure } = useWorkChecks(session.id, session.work)
  const evidence = useFlowEvidence(session)
  const [actFailure, setActFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const error = actFailure ?? failure
  const act = (action: Promise<unknown>): void => {
    setActFailure(null)
    setBusy(true)
    action
      .catch((rejection: unknown) => setActFailure(errorMessage(rejection)))
      .finally(() => setBusy(false))
  }
  const view = session.work ? panelView(session.work, checks, evidence) : null
  const flow = session.skillFlow
  const workable = workFlow(session) !== null
  return (
    <section
      aria-label={t('work.panel.tab')}
      className="relative flex min-h-0 shrink-0 flex-col border-l border-line bg-bg"
      style={{
        width: width === null ? '50%' : Math.max(MIN_PREVIEW_WIDTH, width),
        minWidth: MIN_PREVIEW_WIDTH,
        maxWidth: 'calc(100% - 360px)'
      }}
    >
      <div className="pv-bar">
        <span className="flex-1 truncate px-1 text-[13px] font-semibold">
          {t('work.panel.tab')}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label={t('work.panel.close')}
          title={t('work.panel.close')}
          onClick={() => {
            showSkillFlowPanel(session.id, false)
            if (previewOpen) run(window.moly.closePreview(session.id), session.id)
          }}
        >
          <X className="lucide size-3.5" />
        </button>
      </div>
      {error && (
        <p
          role="alert"
          className="flex min-h-[30px] flex-none items-center border-b border-line px-3 py-1 text-xs text-st-error"
        >
          {error}
        </p>
      )}
      <LostWorkTools session={session} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {flow ? (
          <SessionSkillFlow session={session} flow={flow} />
        ) : (
          workable && (
            <div className="px-3.5 pt-3 pb-1">
              <h2 className="text-[11px] font-semibold text-muted">{t('work.panel.heading')}</h2>
              <p className="mt-1 text-xs text-muted [overflow-wrap:anywhere]">
                {t('work.panel.checksOff', { items: listNames(view?.openTitles ?? []) })}
              </p>
            </div>
          )
        )}
        <div className="flex items-center gap-1.5 px-3.5 pt-3.5 pb-1 text-[11px] font-semibold text-muted">
          <h2>{t('work.panel.work')}</h2>
          {view && <span className="ml-auto font-normal">{view.counts}</span>}
        </div>
        {view && (view.open.length > 0 || view.unchecked.length > 0 || view.done) ? (
          <>
            {view.open.map((item, index) => {
              const open = expanded[item.id] ?? (index === 0 || item.look.length > 0)
              return (
                <ItemBlock
                  key={item.id}
                  item={item}
                  sessionId={session.id}
                  open={open}
                  busy={busy}
                  toolsOn={workable}
                  toggle={() => setExpanded({ ...expanded, [item.id]: !open })}
                  act={act}
                />
              )
            })}
            {flow && view.unchecked.length > 0 && (
              <UncheckedRow
                files={view.unchecked}
                busy={busy}
                check={() => act(window.moly.checkUncheckedChanges(session.id))}
              />
            )}
            {view.done && (
              <div className="border-t border-line py-1.5 pr-2.5 pl-3">
                <div className="pl-[22px]">
                  <b className="block text-[13px] font-normal text-muted">{view.done.label}</b>
                  <small className="text-[11.5px] text-muted">{view.done.summary}</small>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="px-3.5 pt-1.5 text-xs text-muted">{t('work.panel.empty')}</p>
        )}
      </div>
    </section>
  )
}
