import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UnusableRelease } from '../../src/main/self-update/release-feed'
import { windowsInstaller } from '../../src/main/self-update/windows-installer'
import { checkWindowsSigner, signedBySame } from '../../src/main/self-update/windows-signer'
import { t } from '../../src/renderer/src/strings/t'

const OURS = { status: 'Valid', subject: 'CN=Moly, C=UA' }
const files = { running: 'C:\\Moly\\Moly.exe', update: "C:\\it's\\Moly-Setup.exe" }

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

it('takes only two valid signatures of one signer', () => {
  const same = (running: object, update: object): boolean =>
    signedBySame(JSON.stringify([running, update]))
  expect(same(OURS, OURS)).toBe(true)
  expect(same(OURS, { ...OURS, subject: 'CN=Other' })).toBe(false)
  expect(same(OURS, { ...OURS, status: 'HashMismatch' })).toBe(false)
  expect(same({ ...OURS, status: 'UnknownError' }, OURS)).toBe(false)
  const unsigned = { status: 'NotSigned', subject: null }
  expect(same(unsigned, unsigned)).toBe(false)
  const nameless = { status: 'Valid', subject: '' }
  expect(same(nameless, nameless)).toBe(false)
})

it.each([
  ['nothing', ''],
  ['one signer', JSON.stringify([OURS])],
  ['a status number', JSON.stringify([OURS, { ...OURS, status: 0 }])]
])('refuses the update when PowerShell prints %s', async (_name, stdout) => {
  await expect(checkWindowsSigner(files, {}, async () => ({ stdout }))).rejects.toThrow(
    t('settings.releaseUpdate.reason.signatureUnread')
  )
})

it('refuses the update when PowerShell fails, and one signed by someone else for good', async () => {
  await expect(
    checkWindowsSigner(files, {}, () => Promise.reject(new Error('timed out')))
  ).rejects.toThrow(t('settings.releaseUpdate.reason.signatureUnread'))
  const stdout = JSON.stringify([OURS, { ...OURS, subject: 'CN=Other' }])
  await expect(checkWindowsSigner(files, {}, async () => ({ stdout }))).rejects.toThrow(
    UnusableRelease
  )
})

it('passes the paths outside the script and drops another PowerShell’s module path', async () => {
  const run = vi.fn(async () => ({ stdout: JSON.stringify([OURS, OURS]) }))
  await checkWindowsSigner(files, { PSModulePath: 'C:\\pwsh7', Path: 'C:\\bin' }, run)
  expect(run).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('powershell.exe'),
    expect.not.arrayContaining([expect.stringContaining('Moly-Setup')]),
    expect.objectContaining({
      env: { Path: 'C:\\bin', MOLY_SIGNED_RUNNING: files.running, MOLY_SIGNED_UPDATE: files.update }
    })
  )
})

it('checks the signer again right before it starts the installer, then quits', async () => {
  const steps: string[] = []
  const checkSigner = vi.fn(async () => void steps.push('check'))
  const start = vi.fn(async (_file: string, args: readonly string[]) => {
    steps.push(args.join(' '))
  })
  const quit = (): void => void steps.push('quit')
  const installer = windowsInstaller({ running: files.running, quit, checkSigner, start })
  const release = await installer.accept('0.1.3', files.update)
  expect(steps).toEqual(['check'])
  await release.install(true)
  expect(steps.slice(1)).toEqual(['check', '--updated /S --force-run', 'quit'])
  await release.install(false)
  expect(steps.slice(4)).toEqual(['check', '--updated /S', 'quit'])
  checkSigner.mockRejectedValue(new Error('changed'))
  await expect(release.install(true)).rejects.toThrow('changed')
  expect(start).toHaveBeenCalledTimes(2)
  expect(steps.at(-1)).toBe('quit')
  expect(steps).toHaveLength(7)
})
