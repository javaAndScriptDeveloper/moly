import type { AppUpdater } from 'electron-updater'
import { t } from '../../renderer/src/strings/t'
import { devServerAddress } from '../../shared/dev-url'
import type { OfferedRelease } from '../../shared/types'
import { messageOf } from '../../shared/errors'
import { hasCode } from '../errno'

// The whole file came and must not be used; fetching it again brings the same one.
export class UnusableRelease extends Error {}

export interface ReleaseFeed {
  // The newest release when it is newer than the running one, else null.
  newer(): Promise<OfferedRelease | null>
  // Downloads the version newer() found last and says where its file is.
  download(): Promise<string>
}

// electron-updater sends an id with every request, by default a random one it keeps for good. This
// one is the same in every copy, so it tells nobody apart.
const SHARED_ID = '00000000-0000-0000-0000-000000000000'

export function releaseFeed(
  updater: Pick<
    AppUpdater,
    | 'autoDownload'
    | 'autoInstallOnAppQuit'
    | 'allowPrerelease'
    | 'allowDowngrade'
    | 'disableDifferentialDownload'
    | 'logger'
    | 'requestHeaders'
    | 'updateConfigPath'
    | 'setFeedURL'
    | 'checkForUpdates'
    | 'downloadUpdate'
  >,
  // config: the app-update.yml naming the release repository. address: a server on this computer
  // to take releases from instead, for trying a signed build.
  { config, address }: { config: string; address: string | undefined }
): ReleaseFeed {
  updater.updateConfigPath = config
  updater.requestHeaders = { 'x-user-staging-id': SHARED_ID }
  updater.allowPrerelease = false
  updater.allowDowngrade = false
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  // Releases carry no block maps, which a partial download needs.
  updater.disableDifferentialDownload = true
  // explained() logs failures.
  updater.logger = null
  return {
    async newer() {
      if (address) {
        requireThisComputer(address)
        updater.setFeedURL(address)
      }
      const result = await explained(updater.checkForUpdates())
      if (!result?.isUpdateAvailable) return null
      const { version, files, releaseNotes } = result.updateInfo
      if (address) {
        // Without files electron-updater downloads the file's older `path` field.
        if (!files?.length) throw new Error(t('settings.releaseUpdate.reason.badAnswer'))
        for (const { url } of files) requireThisComputer(new URL(url, address).href)
      }
      return { version, changelog: typeof releaseNotes === 'string' ? releaseNotes : null }
    },
    async download() {
      const [file] = await explained(updater.downloadUpdate())
      if (file === undefined) throw new Error(t('settings.releaseUpdate.reason.badAnswer'))
      return file
    }
  }
}

function requireThisComputer(address: string): void {
  if (!devServerAddress(address))
    throw new Error(t('settings.releaseUpdate.reason.notThisComputer'))
}

async function explained<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    console.error(t('settings.releaseUpdate.log', { detail: logDetail(error) }))
    throw clearError(error)
  }
}

const LOG_LENGTH = 300

// An HTTP failure's message ends with the response's headers, which stay out of the log.
function logDetail(error: unknown): string {
  const [message = ''] = messageOf(error).split('\nHeaders:')
  return `${failureCode(error)} ${message.slice(0, LOG_LENGTH)}`
}

function clearError(cause: unknown): Error {
  if (hasCode(cause, 'ERR_CHECKSUM_MISMATCH'))
    return new UnusableRelease(t('settings.releaseUpdate.reason.damaged'), { cause })
  if (hasCode(cause, 'ERR_UPDATER_INVALID_SIGNATURE'))
    return new UnusableRelease(t('settings.releaseUpdate.reason.foreignSignature'), { cause })
  return new Error(reasonOf(cause), { cause })
}

function reasonOf(error: unknown): string {
  const message = messageOf(error)
  const unreachable = /net::(ERR_\w+)/.exec(message)?.[1]
  if (unreachable) return t('settings.releaseUpdate.reason.unreachable', { code: unreachable })
  const code = failureCode(error)
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || code === 'ERR_UPDATER_ZIP_FILE_NOT_FOUND')
    return t('settings.releaseUpdate.reason.noFile')
  // A download the server refuses has no code, only this message.
  if (/^(HTTP_ERROR|ERR_UPDATER|ERR_XML)_/.test(code) || message.startsWith('Cannot download'))
    return t('settings.releaseUpdate.reason.badAnswer')
  return t('settings.releaseUpdate.reason.unexpected', { code })
}

function failureCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'UNKNOWN'
}
