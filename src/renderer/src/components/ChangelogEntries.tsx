import type { ChangelogEntry } from '../changelog'
import { formatDay } from '../format'
import { ChangeGroups } from './ChangeGroups'

export function ChangelogEntries({ entries }: { entries: ChangelogEntry[] }): React.JSX.Element[] {
  return entries.map(({ version, date, groups }) => (
    <section key={version} className="border-t border-line py-4 first:border-t-0 first:pt-1">
      <header className="mb-2.5 flex items-baseline gap-2.5">
        <h2 className="num text-[13px] font-semibold">{version}</h2>
        <time dateTime={date} className="text-xs text-muted">
          {formatDay(date)}
        </time>
      </header>
      <ChangeGroups groups={groups} />
    </section>
  ))
}
