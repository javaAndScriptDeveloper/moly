import { parseChangelog } from '../changelog'
import { useAbout } from '../hooks'
import { t } from '../strings/t'
import { ChangelogEntries } from './ChangelogEntries'
import { Page } from './Page'

export function ChangelogPanel(): React.JSX.Element {
  const about = useAbout()
  return (
    <Page title={t('settings.changelog')}>
      {about && <ChangelogEntries entries={parseChangelog(about.changelog)} />}
    </Page>
  )
}
