import { t } from '../../renderer/src/strings/t'
import { compareVersions } from '../../shared/cli-versions'
import { messageOf } from '../../shared/errors'
import type { ExitKind } from '../soft-restart'
import type { FailedInstall } from './failed-install'
import { installOnExit } from './install-on-exit'
import type { AcceptedRelease } from './release-installer'

// Leaves Moly into the release that is ready; false when the app has to leave the usual way. The
// attempt is saved as failed first, and only the new version's start clears it, so an install that
// never finished is told instead of repeated.
export async function leaveIntoRelease(d: {
  kind: ExitKind
  ready: AcceptedRelease | null
  failed: FailedInstall
  report: (error: unknown) => void
}): Promise<boolean> {
  const { kind, ready, failed, report } = d
  const version = installOnExit({
    kind,
    ready: ready?.version ?? null,
    failed: failed.held,
    // An installer copies no state, so a problem saving it does not hold a release back.
    problems: []
  })
  if (!ready || version === null) return false
  await failed.record(version, t('settings.releaseUpdate.reason.notFinished')).catch(report)
  try {
    await ready.install(kind === 'relaunch')
    return true
  } catch (error) {
    report(error)
    await failed.record(version, messageOf(error)).catch(report)
    return false
  }
}

// At launch: a failure is told only while the running version is older than the one that failed.
export async function forgetInstalled(failed: FailedInstall, running: string): Promise<void> {
  if (failed.held !== null && compareVersions(running, failed.held) >= 0) await failed.clear()
}
