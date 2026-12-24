import { Fragment } from 'react'
import type { ChangeGroup } from '../changelog'
import { t } from '../strings/t'

// The changelog is written in English only; the headings are translated.
export function ChangeGroups({ groups }: { groups: ChangeGroup[] }): React.JSX.Element {
  return (
    <>
      {groups.map(({ kind, changes }) => (
        <Fragment key={kind ?? ''}>
          {kind && (
            <h3 className="mt-3 mb-1 text-[13px] font-semibold">
              {t(`settings.changeGroups.${kind}`)}
            </h3>
          )}
          <ul lang="en" className="grid list-disc gap-1 pl-4 text-fg-2 marker:text-faint">
            {changes.map((change, index) => (
              <li key={index}>{change.text}</li>
            ))}
          </ul>
        </Fragment>
      ))}
    </>
  )
}
