import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import { withDeadline } from '../deadline'
import { UnusableRelease } from './release-feed'
import type { AcceptedRelease, ReleaseInstaller } from './release-installer'

export const ACCEPT_LIMIT_MS = 5 * 60_000

interface SystemUpdater {
  on(event: 'update-downloaded', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  removeListener(event: 'update-downloaded' | 'error', listener: (error: Error) => void): unknown
  checkForUpdates(): void
  quitAndInstall(): void
}

// electron-updater leaves a downloaded file on a local server the system updater already points at.
// The system updater takes it from there, checks that it is signed like the running app, and from
// then on installs it after any exit.
export function macInstaller(d: {
  system: SystemUpdater
  quit: () => void
  // Keeps the app alive once its windows are closed.
  outliveWindows: () => void
  // Keeps why the system did not reopen Moly.
  reopenFailed: (version: string, error: Error) => Promise<void>
}): ReleaseInstaller {
  let offered = ''
  let taken: AcceptedRelease | null = null

  const install = async (version: string, relaunch: boolean): Promise<void> => {
    if (!relaunch) return d.quit()
    // quitAndInstall asks for the reopening only after the last window closed; Electron's own quit
    // at that moment would end the app before it does.
    d.outliveWindows()
    // Only a quit is left: the system still holds the release, and a copy Moly reopened itself would
    // run into its install.
    d.system.once('error', (error) => {
      void d.reopenFailed(version, refusal(error)).finally(d.quit)
    })
    d.system.quitAndInstall()
  }

  const release = (version: string): AcceptedRelease => ({
    version,
    install: (relaunch) => install(version, relaunch)
  })

  // Never removed: an answer after the time limit still means the system holds the file.
  d.system.on('update-downloaded', () => {
    taken = release(offered)
  })

  return {
    get takenBySystem() {
      return taken
    },
    async accept(version) {
      offered = version
      const answer = Promise.withResolvers<void>()
      const accepted = (): void => answer.resolve()
      const refused = (error: Error): void => answer.reject(refusal(error))
      d.system.on('update-downloaded', accepted)
      d.system.on('error', refused)
      try {
        d.system.checkForUpdates()
        await withDeadline(
          answer.promise,
          ACCEPT_LIMIT_MS,
          t('settings.releaseUpdate.reason.systemSilent')
        )
      } finally {
        d.system.removeListener('update-downloaded', accepted)
        d.system.removeListener('error', refused)
      }
      return release(version)
    }
  }
}

function refusal(cause: Error): Error {
  const detail = messageOf(cause)
  console.error(t('settings.releaseUpdate.log', { detail }))
  if ('domain' in cause && cause.domain === 'SQRLCodeSignatureErrorDomain')
    return new UnusableRelease(t('settings.releaseUpdate.reason.foreignSignature'), { cause })
  return new Error(t('settings.releaseUpdate.reason.systemRefused', { detail }), { cause })
}
