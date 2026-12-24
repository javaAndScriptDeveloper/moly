import type { ReleaseUpdate } from '../../shared/types'
import { oneLine } from './format'
import type { GlyphState } from './glyphs'
import { t } from './strings/t'

export interface ReleaseUpdateLine {
  glyph: GlyphState
  text: string
}

// What About says about releases; a failed check does not hide an update found earlier.
export function releaseUpdateLines({ check, found }: ReleaseUpdate): ReleaseUpdateLine[] {
  const lines: ReleaseUpdateLine[] = []
  if (check.state === 'running')
    lines.push({ glyph: 'running', text: t('settings.releaseUpdate.checking') })
  if (check.state === 'failed')
    lines.push({
      glyph: 'error',
      text: t('settings.releaseUpdate.checkFailed', { reason: oneLine(check.reason) })
    })
  if (check.state === 'done' && !found)
    lines.push({ glyph: 'done', text: t('settings.releaseUpdate.upToDate') })
  if (found) lines.push(foundLine(found))
  return lines
}

type Found = NonNullable<ReleaseUpdate['found']>

function foundLine(found: Found): ReleaseUpdateLine {
  const { version } = found
  switch (found.state) {
    case 'downloading':
      return { glyph: 'running', text: t('settings.releaseUpdate.downloading', { version }) }
    case 'downloaded':
      return { glyph: 'done', text: t('settings.releaseUpdate.downloaded', { version }) }
    case 'failed':
    case 'install-failed':
      return { glyph: 'error', text: failedText(found) }
  }
}

export function failedText({
  version,
  state,
  reason
}: Extract<Found, { state: 'failed' | 'install-failed' }>): string {
  return t(
    state === 'failed'
      ? 'settings.releaseUpdate.downloadFailed'
      : 'settings.releaseUpdate.installFailed',
    { version, reason: oneLine(reason) }
  )
}
