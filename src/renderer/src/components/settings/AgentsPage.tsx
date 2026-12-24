import { platformSupport } from '../../../../shared/platform-support'
import type { Settings } from '../../../../shared/types'
import { cliUpdatesView } from '../../cli-updates-view'
import { macLimitChoices } from '../../orchestrator-settings-view'
import { currentPlatform } from '../../platform'
import { run, useMoly } from '../../store'
import { plural, t } from '../../strings/t'
import { ChoiceMenu } from '../ChoiceMenu'
import { MergePolicyPicker } from '../ExecutionSettings'
import { Page } from '../Page'
import { NumberRow, Row, RowGroup } from '../SettingRows'
import { StatusGlyph } from '../StatusGlyph'
import { StrictLinksSection } from '../StrictLinksSection'

function positiveWhole(text: string): number | null {
  const value = Number(text)
  return text.trim() !== '' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function MachineStatusLine({ auto }: { auto: boolean }): React.JSX.Element | null {
  const status = useMoly((store) => store.machineStatus)
  if (!status) return null
  return (
    <span className="block">
      {plural('settings.machineStatus', status.cores, { ...status })}
      {auto && plural('settings.machineAutoChoice', status.autoCeiling)}
    </span>
  )
}

function CliUpdatesRow({ enabled }: { enabled: boolean }): React.JSX.Element {
  const status = useMoly((store) => store.cliUpdateStatus)
  const check = useMoly((store) => store.cliCheck)
  const view = status && cliUpdatesView(status, check)
  return (
    <Row
      name={t('settings.keepAgentsUpdated')}
      line={
        <>
          {t('settings.keepAgentsUpdatedHelp')}
          {view?.lines.map(({ agent, name, versions, outcome }) => (
            <span key={agent} className="mt-1 block text-fg-2">
              <span className="font-medium">{name}</span> · {versions}
              <span role="status" className="flex items-center gap-1.5">
                {outcome.glyph && <StatusGlyph state={outcome.glyph} />}
                {outcome.text}
              </span>
            </span>
          ))}
        </>
      }
    >
      <button
        type="button"
        className="btn"
        disabled={!view || view.checking}
        onClick={() => run(window.moly.checkCliUpdates())}
      >
        {t('settings.cliUpdates.checkNow')}
      </button>
      <button
        type="button"
        role="switch"
        className="toggle"
        aria-label={t('settings.keepAgentsUpdated')}
        aria-checked={enabled}
        onClick={() => run(window.moly.updateSettings({ keepAgentsUpdated: !enabled }))}
      />
    </Row>
  )
}

export function AgentsPage({ settings }: { settings: Settings }): React.JSX.Element {
  return (
    <Page title={t('settings.agents')}>
      <RowGroup>
        <NumberRow
          name={t('settings.idleReaperMinutes')}
          line={t('settings.idleReaperHelp')}
          invalid={t('settings.idleReaperInvalid')}
          errorId="idle-reaper-error"
          value={settings.idleReaperMinutes}
          unit={t('settings.minutesUnit')}
          min={1}
          step={1}
          parse={positiveWhole}
          onValid={(idleReaperMinutes) => run(window.moly.updateSettings({ idleReaperMinutes }))}
        />
        <Row
          name={t('settings.tasksOnThisMac')}
          line={
            <>
              {t('settings.tasksOnThisMacHelp')}
              <MachineStatusLine auto={settings.tasksOnThisMac === 'auto'} />
            </>
          }
        >
          <ChoiceMenu
            label={t('settings.tasksOnThisMac')}
            choices={macLimitChoices(settings.tasksOnThisMac)}
            value={settings.tasksOnThisMac}
            onChoose={(tasksOnThisMac) => run(window.moly.updateSettings({ tasksOnThisMac }))}
          />
        </Row>
        <CliUpdatesRow enabled={settings.keepAgentsUpdated} />
        <Row name={t('execution.merge')} line={t('settings.mergePolicyHelp')}>
          <MergePolicyPicker
            value={settings.mergePolicy}
            onChange={(mergePolicy) => run(window.moly.updateSettings({ mergePolicy }))}
          />
        </Row>
      </RowGroup>
      {platformSupport(currentPlatform()).strictHome && (
        <div className="mt-5">
          <StrictLinksSection links={settings.strictHomeLinks} />
        </div>
      )}
    </Page>
  )
}
