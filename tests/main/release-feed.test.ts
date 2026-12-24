import type { UpdateInfo } from 'electron-updater'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  releaseFeed,
  UnusableRelease,
  type ReleaseFeed
} from '../../src/main/self-update/release-feed'
import { t } from '../../src/renderer/src/strings/t'

type Updater = Parameters<typeof releaseFeed>[0]

function fakeUpdater(over: Partial<Updater> = {}): Updater {
  return {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    allowDowngrade: true,
    disableDifferentialDownload: false,
    logger: console,
    requestHeaders: null,
    updateConfigPath: null,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(async () => null),
    downloadUpdate: vi.fn(async () => []),
    ...over
  }
}

const from = (updater: Updater, address?: string): ReleaseFeed =>
  releaseFeed(updater, { config: '/app/resources/app-update.yml', address })

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

const failing = (message: string, code?: string): Updater =>
  fakeUpdater({
    checkForUpdates: vi.fn(async () => {
      throw Object.assign(new Error(message), code && { code })
    })
  })

it('takes stable releases only, installs nothing itself and sends an id every copy shares', async () => {
  const updater = fakeUpdater()
  await from(updater).newer()
  expect(updater).toMatchObject({
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: false,
    disableDifferentialDownload: true,
    requestHeaders: { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' }
  })
  expect(updater.setFeedURL).not.toHaveBeenCalled()
})

it('takes releases from a server on this computer when told to', async () => {
  const updater = fakeUpdater()
  await from(updater, 'http://127.0.0.1:8080/').newer()
  expect(updater.setFeedURL).toHaveBeenCalledWith('http://127.0.0.1:8080/')
})

it.each([
  'https://example.com:8080/',
  'http://127.0.0.1.example.com:8080/',
  'http://127.0.0.1@example.com:8080/',
  'http://192.168.1.5:8080/',
  'file:///tmp/feed',
  'nonsense'
])('refuses the address %s and asks no server', async (address) => {
  const updater = fakeUpdater()
  await expect(from(updater, address).newer()).rejects.toThrow(
    t('settings.releaseUpdate.reason.notThisComputer')
  )
  expect(updater.setFeedURL).not.toHaveBeenCalled()
  expect(updater.checkForUpdates).not.toHaveBeenCalled()
})

it('refuses a version file on this computer that names a file elsewhere', async () => {
  const offering = (url: string, listed = true): Updater => {
    const updateInfo = {
      version: '0.1.3',
      files: listed ? [{ url, sha512: '' }] : [],
      path: url,
      sha512: '',
      releaseDate: ''
    }
    return fakeUpdater({
      checkForUpdates: async () => ({
        isUpdateAvailable: true,
        updateInfo,
        versionInfo: updateInfo
      })
    })
  }
  const address = 'http://127.0.0.1:8080/'
  await expect(from(offering('Moly.zip'), address).newer()).resolves.toMatchObject({
    version: '0.1.3'
  })
  await expect(from(offering('http://192.168.1.5:8080/Moly.zip'), address).newer()).rejects.toThrow(
    t('settings.releaseUpdate.reason.notThisComputer')
  )
  await expect(
    from(offering('http://192.168.1.5:8080/Moly.zip', false), address).newer()
  ).rejects.toThrow(t('settings.releaseUpdate.reason.badAnswer'))
})

const reason = 'settings.releaseUpdate.reason'
it.each([
  ['net::ERR_FAILED', undefined, t(`${reason}.unreachable`, { code: 'ERR_FAILED' })],
  ['Cannot find latest-mac.yml', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', t(`${reason}.noFile`)],
  ['Cannot parse releases feed', 'ERR_UPDATER_INVALID_RELEASE_FEED', t(`${reason}.badAnswer`)],
  ['503 Service Unavailable', 'HTTP_ERROR_503', t(`${reason}.badAnswer`)],
  ['Cannot download "https://host/a.zip", status 503: ', undefined, t(`${reason}.badAnswer`)],
  ['no space left', 'ENOSPC', t(`${reason}.unexpected`, { code: 'ENOSPC' })]
])('explains the failure %s', async (message, code, text) => {
  await expect(from(failing(message, code)).newer()).rejects.toThrow(text)
})

it('logs what failed without the response headers', async () => {
  const updater = failing(
    '503 Busy\nurl: https://host/a\nHeaders: {"set-cookie":"x"}',
    'HTTP_ERROR_503'
  )
  await expect(from(updater).newer()).rejects.toThrow()
  expect(console.error).toHaveBeenCalledExactlyOnceWith(
    t('settings.releaseUpdate.log', { detail: 'HTTP_ERROR_503 503 Busy\nurl: https://host/a' })
  )
})

it('offers the changelog a release carries, and none when it is not plain text', async () => {
  const offering = (releaseNotes: UpdateInfo['releaseNotes']): Updater => {
    const updateInfo = {
      version: '0.1.3',
      files: [],
      path: '',
      sha512: '',
      releaseDate: '',
      releaseNotes
    }
    return fakeUpdater({
      checkForUpdates: async () => ({
        isUpdateAvailable: true,
        updateInfo,
        versionInfo: updateInfo
      })
    })
  }
  const version = '0.1.3'
  expect(await from(offering('# Changelog')).newer()).toEqual({ version, changelog: '# Changelog' })
  expect(await from(offering(null)).newer()).toEqual({ version, changelog: null })
  expect(await from(offering([{ version, note: 'x' }])).newer()).toEqual({
    version,
    changelog: null
  })
})

it('says where the downloaded file is, and refuses a download that names none', async () => {
  const updater = fakeUpdater({ downloadUpdate: async () => ['/cache/Moly.zip'] })
  await expect(from(updater).download()).resolves.toBe('/cache/Moly.zip')
  await expect(from(fakeUpdater()).download()).rejects.toThrow(
    t('settings.releaseUpdate.reason.badAnswer')
  )
})

it('tells a file that cannot be used from a download that broke off', async () => {
  const breaking = (code: string): Updater =>
    fakeUpdater({
      downloadUpdate: async () => {
        throw Object.assign(new Error('failed'), { code })
      }
    })
  await expect(from(breaking('ERR_CHECKSUM_MISMATCH')).download()).rejects.toThrow(UnusableRelease)
  await expect(from(breaking('ECONNRESET')).download()).rejects.not.toThrow(UnusableRelease)
})
