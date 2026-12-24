import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FailedInstall } from '../../src/main/self-update/failed-install'
import { forgetInstalled, leaveIntoRelease } from '../../src/main/self-update/release-exit'
import { t } from '../../src/renderer/src/strings/t'

let root: string
let failed: FailedInstall
const report = vi.fn()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-release-exit-'))
  failed = new FailedInstall(join(root, 'failed'))
  report.mockClear()
})
afterEach(() => rm(root, { recursive: true, force: true }))

const nextStart = async (): Promise<FailedInstall> => {
  const next = new FailedInstall(join(root, 'failed'))
  await next.load()
  return next
}

it('writes the attempt down before it hands over', async () => {
  const saved: (string | null)[] = []
  const install = vi.fn(async () => {
    saved.push((await nextStart()).held)
  })
  const ready = { version: '0.1.3', install }
  expect(await leaveIntoRelease({ kind: 'relaunch', ready, failed, report })).toBe(true)
  expect(install).toHaveBeenLastCalledWith(true)
  expect(saved).toEqual(['0.1.3'])
  expect((await nextStart()).reasonFor('0.1.3')).toBe(
    t('settings.releaseUpdate.reason.notFinished')
  )
})

it('installs on a quit, and leaves a shutdown or nothing ready to the usual exit', async () => {
  const install = vi.fn(async () => {})
  const ready = { version: '0.1.3', install }
  expect(await leaveIntoRelease({ kind: 'shutdown', ready, failed, report })).toBe(false)
  expect(await leaveIntoRelease({ kind: 'quit', ready: null, failed, report })).toBe(false)
  expect(install).not.toHaveBeenCalled()
  expect((await nextStart()).held).toBeNull()
  expect(await leaveIntoRelease({ kind: 'quit', ready, failed, report })).toBe(true)
  expect(install).toHaveBeenCalledExactlyOnceWith(false)
})

it('keeps why a hand-over failed and lets the app leave the usual way', async () => {
  const ready = { version: '0.1.3', install: () => Promise.reject(new Error('changed')) }
  expect(await leaveIntoRelease({ kind: 'relaunch', ready, failed, report })).toBe(false)
  expect((await nextStart()).reasonFor('0.1.3')).toBe('changed')
  expect(report).toHaveBeenCalledOnce()
})

it('forgets the attempt once that version or a newer one runs', async () => {
  await failed.record('0.1.10', 'reason')
  await forgetInstalled(failed, '0.1.9')
  expect(failed.held).toBe('0.1.10')
  await forgetInstalled(failed, '0.1.10')
  expect((await nextStart()).held).toBeNull()
})
