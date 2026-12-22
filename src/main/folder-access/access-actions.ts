import { t } from '../../renderer/src/strings/t'
import type { WatchedService } from '../../shared/types'
import { openExternalLogged } from '../open-log'
import { runFile } from '../process/spawn'
import { folderOf, isWatched } from '../../shared/folder-access'

const PRIVACY_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security'

// Full Disk Access is granted only by hand in its own pane; macOS never asks for it.
export function settingsUrl(service: WatchedService): string {
  const pane = folderOf(service) === null ? 'Privacy_AllFiles' : 'Privacy_FilesAndFolders'
  return `${PRIVACY_SETTINGS}?${pane}`
}

export async function openAccessSettings(service: WatchedService): Promise<void> {
  try {
    await openExternalLogged('folder-access', 'settings', settingsUrl(service))
  } catch (error) {
    throw new Error(t('folderAccess.openSettingsFailed'), { cause: error })
  }
}

/**
 * Forgets macOS's answer to `bundleId` for one folder's service, so the next access asks again.
 * Only the three folder services reach tccutil: a reset of any other would clear more than one
 * folder's answer, or one macOS never asks for.
 */
export async function askAccessAgain(service: WatchedService, bundleId: string): Promise<void> {
  const folder = isWatched(service) ? folderOf(service) : null
  if (folder === null) throw new Error(t('folderAccess.askAgainNotOffered'))
  try {
    await runFile('/usr/bin/tccutil', ['reset', service, bundleId], { timeout: 10_000 })
  } catch (error) {
    throw new Error(
      t('folderAccess.askAgainFailed', { folder: t(`folderAccess.folders.${folder}`) }),
      { cause: error }
    )
  }
}
