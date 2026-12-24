import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ACCEPT_LIMIT_MS, macInstaller } from '../../src/main/self-update/mac-installer'
import { UnusableRelease } from '../../src/main/self-update/release-feed'
import type { ReleaseInstaller } from '../../src/main/self-update/release-installer'
import { t } from '../../src/renderer/src/strings/t'

function setup(): {
  installer: ReleaseInstaller
  system: EventEmitter
  steps: string[]
} {
  const steps: string[] = []
  const system = Object.assign(new EventEmitter(), {
    checkForUpdates: () => void steps.push('check'),
    quitAndInstall: () => void steps.push('quit-and-install')
  })
  const installer = macInstaller({
    system,
    quit: () => void steps.push('quit'),
    outliveWindows: () => void steps.push('outlive-windows'),
    reopenFailed: async (version, error) => void steps.push(`${version}: ${error.message}`)
  })
  return { installer, system, steps }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('accepts a release once the system updater has taken it', async () => {
  const { installer, system, steps } = setup()
  const accepting = installer.accept('0.1.3', '/cache/Moly.zip')
  expect(steps).toEqual(['check'])
  expect(installer.takenBySystem).toBeNull()
  system.emit('update-downloaded')
  await expect(accepting).resolves.toMatchObject({ version: '0.1.3' })
  expect(installer.takenBySystem?.version).toBe('0.1.3')
  expect(system.listenerCount('error')).toBe(0)
})

it('tells a foreign signature from a system updater that failed', async () => {
  const { installer, system } = setup()
  const foreign = installer.accept('0.1.3', '')
  system.emit(
    'error',
    Object.assign(new Error('did not pass'), { domain: 'SQRLCodeSignatureErrorDomain' })
  )
  await expect(foreign).rejects.toThrow(UnusableRelease)
  expect(console.error).toHaveBeenCalledWith(
    t('settings.releaseUpdate.log', { detail: 'did not pass' })
  )
  const readOnly = installer.accept('0.1.3', '')
  system.emit('error', new Error('read-only volume'))
  await expect(readOnly).rejects.toThrow(
    t('settings.releaseUpdate.reason.systemRefused', { detail: 'read-only volume' })
  )
  expect(installer.takenBySystem).toBeNull()
})

it('gives up on a silent system updater, yet knows of a file it takes later', async () => {
  const { installer, system } = setup()
  const accepting = expect(installer.accept('0.1.3', '')).rejects.toThrow(
    t('settings.releaseUpdate.reason.systemSilent')
  )
  await vi.advanceTimersByTimeAsync(ACCEPT_LIMIT_MS)
  await accepting
  system.emit('update-downloaded')
  expect(installer.takenBySystem?.version).toBe('0.1.3')
})

it('only quits for a quit, and has the system updater reopen Moly on a relaunch', async () => {
  const { installer, system, steps } = setup()
  const accepting = installer.accept('0.1.3', '')
  system.emit('update-downloaded')
  const release = await accepting
  steps.length = 0
  await release.install(false)
  expect(steps).toEqual(['quit'])
  steps.length = 0
  await release.install(true)
  expect(steps).toEqual(['outlive-windows', 'quit-and-install'])
  system.emit('error', new Error('could not relaunch'))
  await vi.advanceTimersByTimeAsync(0)
  const reason = t('settings.releaseUpdate.reason.systemRefused', { detail: 'could not relaunch' })
  expect(steps.slice(2)).toEqual([`0.1.3: ${reason}`, 'quit'])
})
