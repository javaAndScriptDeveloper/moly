import { expect, it, vi } from 'vitest'
import type { InstallFailure } from '../../src/main/self-update/failed-install'
import { UnusableRelease } from '../../src/main/self-update/release-feed'
import { ReleaseUpdates } from '../../src/main/self-update/release-updates'
import type {
  AcceptedRelease,
  ReleaseInstaller
} from '../../src/main/self-update/release-installer'
import type { OfferedRelease, ReleaseUpdate } from '../../src/shared/types'

interface Setup {
  updates: ReleaseUpdates
  newer: ReturnType<typeof vi.fn<() => Promise<OfferedRelease | null>>>
  download: ReturnType<typeof vi.fn<() => Promise<string>>>
  accept: ReturnType<typeof vi.fn<ReleaseInstaller['accept']>>
  installer: { takenBySystem: AcceptedRelease | null }
  seen: ReleaseUpdate[]
}

const offered = (version: string): OfferedRelease => ({
  version,
  changelog: `Changes of ${version}`
})

const accepted = (version: string): AcceptedRelease => ({ version, install: async () => {} })

function setup(failure: InstallFailure | null = null): Setup {
  let failed = failure
  const newer = vi.fn<() => Promise<OfferedRelease | null>>(async () => offered('0.1.3'))
  const download = vi.fn<() => Promise<string>>(async () => '/cache/update')
  const accept = vi.fn<ReleaseInstaller['accept']>(async (version) => accepted(version))
  const installer: Setup['installer'] & ReleaseInstaller = { takenBySystem: null, accept }
  const seen: ReleaseUpdate[] = []
  const updates = new ReleaseUpdates({
    feed: { newer, download },
    installer,
    failed: {
      get failure() {
        return failed
      },
      clear: async () => {
        failed = null
      }
    },
    changed: (update) => seen.push(update)
  })
  return { updates, newer, download, accept, installer, seen }
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

it('downloads a newer release and says each step', async () => {
  const { updates, seen } = setup()
  await updates.check('schedule')
  await settled()
  expect(seen).toEqual([
    { check: { state: 'running' }, found: null },
    { check: { state: 'done' }, found: { ...offered('0.1.3'), state: 'downloading' } },
    { check: { state: 'done' }, found: { ...offered('0.1.3'), state: 'downloaded' } }
  ])
})

it('downloads nothing when the running version is the newest', async () => {
  const { updates, newer, download } = setup()
  newer.mockResolvedValue(null)
  await updates.check('author')
  expect(download).not.toHaveBeenCalled()
  expect(updates.current).toEqual({ check: { state: 'done' }, found: null })
})

it('does not check again while a check or a download runs', async () => {
  const { updates, newer, download } = setup()
  const file = Promise.withResolvers<string>()
  download.mockReturnValue(file.promise)
  await Promise.all([updates.check('schedule'), updates.check('author')])
  await updates.check('author')
  expect(newer).toHaveBeenCalledOnce()
  file.resolve('/cache/update')
  await settled()
  await updates.check('author')
  expect(newer).toHaveBeenCalledTimes(2)
})

it('keeps a downloaded update through a failed check, and fetches only a newer one after it', async () => {
  const { updates, newer, download } = setup()
  await updates.check('schedule')
  await settled()
  newer.mockRejectedValueOnce(new Error('offline'))
  await updates.check('schedule')
  expect(updates.current).toEqual({
    check: { state: 'failed', reason: 'offline' },
    found: { ...offered('0.1.3'), state: 'downloaded' }
  })
  await updates.check('schedule')
  expect(download).toHaveBeenCalledOnce()
  newer.mockResolvedValue(offered('0.1.4'))
  await updates.check('schedule')
  await settled()
  expect(updates.current.found).toEqual({ ...offered('0.1.4'), state: 'downloaded' })
})

it('forgets a downloaded release that is no longer offered', async () => {
  const { updates, newer } = setup()
  await updates.check('schedule')
  await settled()
  newer.mockResolvedValue(null)
  await updates.check('schedule')
  expect(updates.current.found).toBeNull()
})

it('tries a download that broke off again at the next check', async () => {
  const { updates, download } = setup()
  download.mockRejectedValueOnce(new Error('offline'))
  await updates.check('schedule')
  await settled()
  expect(updates.current.found).toMatchObject({ state: 'failed', reason: 'offline' })
  await updates.check('schedule')
  await settled()
  expect(updates.current.found).toEqual({ ...offered('0.1.3'), state: 'downloaded' })
})

it('keeps an unusable download with its reason until the author checks again', async () => {
  const { updates, download } = setup()
  download.mockRejectedValueOnce(new UnusableRelease('damaged'))
  await updates.check('schedule')
  await settled()
  const failed = { version: '0.1.3', state: 'failed', reason: 'damaged', lasting: true }
  expect(updates.current.found).toEqual(failed)
  await updates.check('schedule')
  expect(updates.current.found).toEqual(failed)
  expect(download).toHaveBeenCalledOnce()
  await updates.check('author')
  await settled()
  expect(updates.current.found).toEqual({ ...offered('0.1.3'), state: 'downloaded' })
})

it('offers a release only once its signature is accepted', async () => {
  const { updates, accept } = setup()
  const answer = Promise.withResolvers<AcceptedRelease>()
  accept.mockReturnValueOnce(answer.promise)
  await updates.check('schedule')
  await settled()
  expect(accept).toHaveBeenCalledWith('0.1.3', '/cache/update')
  expect(updates.current.found?.state).toBe('downloading')
  expect(updates.ready).toBeNull()
  answer.resolve(accepted('0.1.3'))
  await settled()
  expect(updates.current.found?.state).toBe('downloaded')
  expect(updates.ready?.version).toBe('0.1.3')
})

it('never offers a release signed by someone else', async () => {
  const { updates, accept } = setup()
  accept.mockRejectedValue(new UnusableRelease('foreign'))
  await updates.check('schedule')
  await settled()
  expect(updates.current.found).toMatchObject({ state: 'failed', reason: 'foreign', lasting: true })
  expect(updates.ready).toBeNull()
})

it('installs no earlier release while a newer one downloads, unless the system holds it', async () => {
  const { updates, newer, download, installer } = setup()
  await updates.check('schedule')
  await settled()
  newer.mockResolvedValue(offered('0.1.4'))
  download.mockReturnValue(new Promise(() => {}))
  await updates.check('schedule')
  expect(updates.ready).toBeNull()
  installer.takenBySystem = accepted('0.1.3')
  expect(updates.ready?.version).toBe('0.1.3')
})

it('tells a failed install at once and tries it again only when asked', async () => {
  const { updates, download } = setup({ update: '0.1.3', reason: 'it did not finish.' })
  const failed = { version: '0.1.3', state: 'install-failed', reason: 'it did not finish.' }
  expect(updates.current.found).toEqual(failed)
  await updates.check('schedule')
  await updates.check('author')
  expect(updates.current).toEqual({ check: { state: 'done' }, found: failed })
  expect(download).not.toHaveBeenCalled()
  await updates.retry()
  await settled()
  expect(updates.current.found).toEqual({ ...offered('0.1.3'), state: 'downloaded' })
})

it('takes up a newer release after a failed install', async () => {
  const { updates, newer } = setup({ update: '0.1.3', reason: 'x' })
  newer.mockResolvedValue(offered('0.1.4'))
  await updates.check('schedule')
  await settled()
  expect(updates.current.found).toEqual({ ...offered('0.1.4'), state: 'downloaded' })
})
