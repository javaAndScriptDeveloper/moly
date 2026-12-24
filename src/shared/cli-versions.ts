import { t } from '../renderer/src/strings/t'
import type { CliReadErrors, CliUpdate, CliVersions, VerifiedCliVersions } from './types'

const VERIFIED_AGENTS = ['claude', 'codex'] as const

// Why a Claude or Codex version could not be read; either one keeps the CLI check from being verified.
export function verifiedReadErrors(readErrors: CliReadErrors): string[] {
  return VERIFIED_AGENTS.flatMap((agent) => readErrors[agent] ?? [])
}

// The Grok version a live check last ran.
export const GROK_CHECKED_VERSION = '1.0.77'

export function grokUncheckedNotice({ grok }: CliVersions): string | null {
  return grok === null || grok === GROK_CHECKED_VERSION
    ? null
    : t('cliCheck.grokUnchecked', { version: grok, checked: GROK_CHECKED_VERSION })
}

export function cliCheckState(
  current: CliVersions,
  verified: VerifiedCliVersions,
  readErrors: CliReadErrors
): 'verified' | 'unverified' {
  return verifiedReadErrors(readErrors).length === 0 &&
    VERIFIED_AGENTS.every((agent) => current[agent] === verified[agent])
    ? 'verified'
    : 'unverified'
}

/** Both are x.y.z. */
export function compareVersions(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true })
}

/** A newer version was found and is not installed. */
export function newerFound({ installed, latest }: CliUpdate): boolean {
  return installed !== null && latest !== null && compareVersions(installed, latest) < 0
}

/** The version Later is saved for: the newest known, or the installed one when the channel names none. */
export function offeredVersion({
  installed,
  latest
}: Pick<CliUpdate, 'installed' | 'latest'>): string | null {
  return latest ?? installed
}
