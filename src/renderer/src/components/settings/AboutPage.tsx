import { useState } from 'react'
import { mayCheckReleases } from '../../../../shared/release-update'
import { AGENT_KINDS, type About } from '../../../../shared/types'
import { errorMessage, formatDay } from '../../format'
import { useAbout, useReleaseUpdate } from '../../hooks'
import { releaseUpdateLines } from '../../release-update-view'
import { openSettings, run } from '../../store'
import { t } from '../../strings/t'
import { CliInstallControl } from '../CliInstallControl'
import { Page } from '../Page'
import { SelfCheckSection } from '../SelfCheckSection'
import { CommandCounts } from './CommandCounts'
import { Row, RowGroup } from '../SettingRows'
import { StatusGlyph } from '../StatusGlyph'

export function AboutPage(): React.JSX.Element {
  const about = useAbout()
  return (
    <Page title={t('settings.about')}>
      <RowGroup>
        {about && <BuildRow about={about} />}
        <DiagnosticsRow />
        <CommandCounts />
        {AGENT_KINDS.map((agent) => (
          <div key={agent} className="px-3.5 py-2.5 text-[13px]">
            <span className="block font-medium">{t(`accountsPage.vendor.${agent}`)}</span>
            <CliInstallControl agent={agent} />
          </div>
        ))}
        <Row name={t('selfcheck.title')}>
          <SelfCheckSection />
        </Row>
        <Row name={t('settings.changelog')}>
          <button
            type="button"
            className="btn"
            onClick={() => openSettings('changelog', null, null, null, 'push')}
          >
            {t('settings.openChangelog')}
          </button>
        </Row>
      </RowGroup>
    </Page>
  )
}

function BuildRow({ about }: { about: About }): React.JSX.Element {
  const update = useReleaseUpdate()
  const lines = update ? releaseUpdateLines(update) : []
  return (
    <Row
      name={t('settings.build', {
        version: about.version,
        builtAt: formatDay(about.builtAt)
      })}
      line={
        about.release && (
          <>
            {t('settings.updatesFromReleases')}
            <span role="status" className="mt-1 block text-fg-2 empty:hidden">
              {lines.map(({ glyph, text }) => (
                <span key={text} className="flex items-center gap-1.5 [overflow-wrap:anywhere]">
                  <StatusGlyph state={glyph} />
                  {text}
                </span>
              ))}
            </span>
          </>
        )
      }
    >
      {update && (
        <button
          type="button"
          className="btn"
          disabled={!mayCheckReleases(update)}
          onClick={() => run(window.moly.checkReleaseUpdate())}
        >
          {t('settings.releaseUpdate.checkNow')}
        </button>
      )}
    </Row>
  )
}

type Export =
  | { kind: 'idle' | 'saving' }
  | { kind: 'saved'; path: string }
  | { kind: 'failed'; message: string }

function DiagnosticsRow(): React.JSX.Element {
  const [state, setState] = useState<Export>({ kind: 'idle' })
  const save = (): void => {
    setState({ kind: 'saving' })
    window.moly.exportDiagnostics().then(
      (path) => setState({ kind: 'saved', path }),
      (error: unknown) => setState({ kind: 'failed', message: errorMessage(error) })
    )
  }
  const line =
    state.kind === 'saved' ? (
      <>
        {t('diagnostics.saved', { file: state.path.split(/[\\/]/).pop() ?? state.path })}{' '}
        <button
          type="button"
          className="link"
          onClick={() => run(window.moly.showDiagnostics(state.path))}
        >
          {t('diagnostics.show')}
        </button>
      </>
    ) : state.kind === 'failed' ? (
      <span role="alert">{state.message}</span>
    ) : (
      t('diagnostics.help')
    )
  return (
    <Row name={t('diagnostics.export')} line={line}>
      <button type="button" className="btn" disabled={state.kind === 'saving'} onClick={save}>
        {t('diagnostics.export')}
      </button>
    </Row>
  )
}
