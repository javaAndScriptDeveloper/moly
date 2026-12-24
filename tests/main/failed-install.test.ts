import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FailedInstall } from '../../src/main/self-update/failed-install'
import { t } from '../../src/renderer/src/strings/t'

const COMMIT = 'b'.repeat(40)
let root: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-failed-install-'))
  file = join(root, 'updates', 'install-failed')
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('keeps the failed commit and its reason for the next start, until cleared', async () => {
  const failed = new FailedInstall(file)
  await failed.load()
  expect(failed.held).toBeNull()
  await failed.record(COMMIT, 'The signature differs.\nSecond line')
  const next = new FailedInstall(file)
  await next.load()
  expect(next.held).toBe(COMMIT)
  expect(next.reasonFor(COMMIT)).toBe('The signature differs.\nSecond line')
  expect(next.reasonFor('c'.repeat(40))).toBeNull()
  await next.clear()
  expect(next.held).toBeNull()
  expect(next.reasonFor(COMMIT)).toBeNull()
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  await next.clear()
})

it('says no reason was saved for a file that holds only the commit', async () => {
  const failed = new FailedInstall(join(root, 'install-failed'))
  await writeFile(join(root, 'install-failed'), COMMIT)
  await failed.load()
  expect(failed.reasonFor(COMMIT)).toBe(t('orchestrator.update.install.noReason'))
})

it('holds the failed commit back even when it cannot be saved, naming the path', async () => {
  await writeFile(join(root, 'updates'), 'not a folder')
  const failed = new FailedInstall(file)
  await expect(failed.record(COMMIT, 'reason')).rejects.toThrow(
    t('errors.fileFailed', { path: join(root, 'updates'), code: 'EEXIST' })
  )
  expect(failed.held).toBe(COMMIT)
})

it('lifts the hold only while a retry restarts, keeping the reason if it does not go ahead', async () => {
  const failed = new FailedInstall(file)
  await failed.record(COMMIT, 'reason')
  const first = Promise.withResolvers<void>()
  const held: (string | null)[] = []
  const retrying = failed.retry(() => {
    held.push(failed.held)
    return first.promise
  })
  // A second click only brings the restart under way forward; it must not end its retry.
  await failed.retry(async () => {})
  held.push(failed.held)
  first.resolve()
  await retrying
  expect(held).toEqual([null, null])
  expect(failed.held).toBe(COMMIT)
  expect(failed.reasonFor(COMMIT)).toBe('reason')
  await expect(failed.retry(() => Promise.reject(new Error('quit')))).rejects.toThrow('quit')
  expect(failed.held).toBe(COMMIT)
})
