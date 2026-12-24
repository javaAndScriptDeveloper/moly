import { compareVersions } from '../../shared/cli-versions'

/**
 * `offer`: a newer version is known but may not be installed now: auto-update is off, the author put
 * that version off or the agent is busy.
 * `off`: the same for a channel that names no version, so there is nothing to offer.
 */
export type UpdateDecision = 'off' | 'unsupported' | 'current' | 'offer' | 'update'

/** `unreported`: the channel has no way to ask, so only running its update tells. A failed lookup is neither. */
export type LatestVersion = { kind: 'known'; version: string } | { kind: 'unreported' }

export interface UpdateFacts {
  /** Moly may install without a click: the setting is on and the author has not put this version off. */
  auto: boolean
  updatable: boolean
  installed: string
  latest: LatestVersion
  minimum: string
  busy: boolean
}

export function decideUpdate(facts: UpdateFacts): UpdateDecision {
  const { auto, updatable, installed, latest, minimum, busy } = facts
  if (!updatable) return 'unsupported'
  if (latest.kind === 'unreported') return auto && !busy ? 'update' : 'off'
  if (compareVersions(installed, latest.version) >= 0) {
    // A channel that offers nothing newer cannot lift an install Moly refuses to start.
    return compareVersions(installed, minimum) >= 0 ? 'current' : 'unsupported'
  }
  return auto && !busy ? 'update' : 'offer'
}

export const CHECK_INTERVAL_MS = 24 * 60 * 60_000

/** A CLI is checked again once its last check is a day old; never checked, or an unreadable time, means now. */
export function checkDue(checkedAt: string | null, now: number): boolean {
  return checkedAt === null || !(now - Date.parse(checkedAt) < CHECK_INTERVAL_MS)
}
