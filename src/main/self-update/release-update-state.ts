import type { OfferedRelease, ReleaseUpdate } from '../../shared/types'
import type { InstallFailure } from './failed-install'

export type ReleaseUpdateStep =
  | { type: 'check-started' }
  | { type: 'check-failed'; reason: string }
  // newer: the release on offer, null when the running one is the newest. retry: take up a version
  // whose download failed for good.
  | { type: 'checked'; newer: OfferedRelease | null; retry: boolean }
  // The newer version's last install failed or never finished.
  | { type: 'install-held'; failure: InstallFailure }
  // Its signature is accepted too.
  | { type: 'downloaded'; release: OfferedRelease }
  // lasting: the same file would fail again.
  | { type: 'download-failed'; version: string; reason: string; lasting: boolean }

export function releaseUpdateAtLaunch(failure: InstallFailure | null): ReleaseUpdate {
  return { check: { state: 'none' }, found: failure && installFailed(failure) }
}

export function nextReleaseUpdate(update: ReleaseUpdate, step: ReleaseUpdateStep): ReleaseUpdate {
  const { found } = update
  switch (step.type) {
    case 'check-started':
      return { check: { state: 'running' }, found }
    case 'check-failed':
      return { check: { state: 'failed', reason: step.reason }, found }
    case 'checked':
      return { check: { state: 'done' }, found: foundAfter(found, step) }
    case 'install-held':
      return { check: { state: 'done' }, found: installFailed(step.failure) }
    case 'downloaded':
      return { ...update, found: { ...step.release, state: 'downloaded' } }
    case 'download-failed': {
      const { version, reason, lasting } = step
      return { ...update, found: { version, state: 'failed', reason, lasting } }
    }
  }
}

function installFailed({ update, reason }: InstallFailure): ReleaseUpdate['found'] {
  return { version: update, state: 'install-failed', reason }
}

// Another try at a lasting failure would fetch the whole file for nothing, so only the author asks
// for it. A failed install that is no longer held was let go by Try again.
function foundAfter(
  found: ReleaseUpdate['found'],
  { newer, retry }: Extract<ReleaseUpdateStep, { type: 'checked' }>
): ReleaseUpdate['found'] {
  if (newer === null) return null
  const again =
    found?.state === 'install-failed' || (found?.state === 'failed' && (retry || !found.lasting))
  return found?.version === newer.version && !again ? found : { ...newer, state: 'downloading' }
}
