import { platformSupport } from '../../../shared/platform-support'
import type {
  OrchestratorSettings,
  OrchestratorSettingsChange
} from '../../../shared/orchestrator/state'
import { useAbout } from '../hooks'
import { currentPlatform } from '../platform'
import { t } from '../strings/t'
import { Section } from './Section'
import { SettingRow } from './SettingRows'
import { useLoaded } from './skills/hooks'

// Shown only in Moly Lab's own source, and never in a release copy, which does not update from it.
export function SelfUpdate({
  projectId,
  settings,
  change
}: {
  projectId: string
  settings: OrchestratorSettings
  change: (next: OrchestratorSettingsChange) => void
}): React.JSX.Element | null {
  const ownSource = useLoaded(
    () => window.moly.readIsMolyLabSource(projectId),
    [projectId],
    'orchestrator.setup.detectFailed'
  )
  const about = useAbout()
  // An unreadable package.json cannot show the project is Moly Lab's own, so nothing about updates
  // appears, as in any other project.
  if (ownSource.value !== true || !about || about.release) return null
  if (!platformSupport(currentPlatform()).selfUpdate) {
    return (
      <Section title={t('orchestrator.selfUpdate.title')}>
        <p className="max-w-[600px] text-xs leading-[18px] text-muted">
          {t('orchestrator.selfUpdate.manualOnWindows')}
        </p>
      </Section>
    )
  }
  return (
    <Section title={t('orchestrator.selfUpdate.title')}>
      <SettingRow
        title={t('orchestrator.selfUpdate.update')}
        line={t(`orchestrator.selfUpdate.updateLine.${settings.selfUpdate ? 'on' : 'off'}`)}
        control={
          <button
            type="button"
            role="switch"
            className="toggle mt-0.5"
            aria-label={t('orchestrator.selfUpdate.update')}
            aria-checked={settings.selfUpdate}
            onClick={() => change({ selfUpdate: !settings.selfUpdate })}
          />
        }
      />
    </Section>
  )
}
