import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InstalledBuild, newerBuild, readBuild } from '../../src/main/installed-build'

const running = { builtAt: '2026-11-14T08:00:00.000Z', commit: 'a'.repeat(40) }
const newer = { builtAt: '2026-11-14T08:01:00.000Z', commit: 'b'.repeat(40) }

it('recognizes newer build timestamps, ignoring equal, older and invalid identities', () => {
  expect(newerBuild(running, newer)).toBe(true)
  for (const installed of [
    running,
    { ...running, builtAt: 'invalid' },
    { builtAt: '2026-11-13T08:00:00.000Z' }
  ])
    expect(newerBuild(running, installed)).toBe(false)
  expect(newerBuild(newer, running)).toBe(false)
  expect(newerBuild({ builtAt: 'invalid' }, newer)).toBe(false)
})

it('coalesces focus and periodic checks, emits changes and ignores late results after disposal', async () => {
  const read = vi.fn(async () => newer)
  const changed = vi.fn()
  const report = vi.fn()
  const monitor = new InstalledBuild({ running, read, changed, report })
  await Promise.all([monitor.check(0), monitor.check(0)])
  expect(read).toHaveBeenCalledOnce()
  expect(monitor.version).toBe('bbbbbbb')
  expect(changed).toHaveBeenCalledOnce()
  await monitor.check(179_999)
  expect(read).toHaveBeenCalledOnce()
  await monitor.check(180_000)
  expect(read).toHaveBeenCalledTimes(2)
  expect(changed).toHaveBeenCalledOnce()
  const pending = Promise.withResolvers<typeof running>()
  read.mockReturnValue(pending.promise)
  const checking = monitor.check(360_000)
  monitor.dispose()
  pending.resolve(running)
  await checking
  await monitor.check(540_000)
  expect(read).toHaveBeenCalledTimes(3)
  expect(changed).toHaveBeenCalledOnce()
})

it('reports a failed read and retries on the next permitted check', async () => {
  const error = new Error('read failed')
  const read = vi.fn(async () => newer).mockRejectedValueOnce(error)
  const report = vi.fn()
  const monitor = new InstalledBuild({ running, read, changed: vi.fn(), report })
  await monitor.check(0)
  expect(report).toHaveBeenCalledWith(error)
  await monitor.check(180_000)
  expect(monitor.version).toBe('bbbbbbb')
})

it('names a build installed over an earlier newer one, and none once the running one is back', async () => {
  const read = vi.fn(async () => newer)
  const changed = vi.fn()
  const monitor = new InstalledBuild({ running, read, changed, report: vi.fn() })
  await monitor.check(0)
  read.mockResolvedValue({ builtAt: '2026-11-14T08:02:00.000Z', commit: 'c'.repeat(40) })
  await monitor.check(180_000)
  expect(monitor.version).toBe('ccccccc')
  read.mockResolvedValue(running)
  await monitor.check(360_000)
  expect(monitor.version).toBeNull()
  expect(changed).toHaveBeenCalledTimes(3)
})

it('names the newer build by its version over a release, and by its commit over a source build', async () => {
  const installed = { ...newer, version: '0.1.3', release: true }
  for (const [release, name] of [
    [true, '0.1.3'],
    [false, 'bbbbbbb']
  ] as const) {
    const monitor = new InstalledBuild({
      running: { ...running, release },
      read: async () => installed,
      changed: vi.fn(),
      report: vi.fn()
    })
    await monitor.check(0)
    expect(monitor.version).toBe(name)
  }
  const unversioned = new InstalledBuild({
    running: { ...running, release: true },
    read: async () => newer,
    changed: vi.fn(),
    report: vi.fn()
  })
  await unversioned.check(0)
  expect(unversioned.version).toBe('bbbbbbb')
})

it('reads bundle metadata, tolerates replacement gaps and reports malformed files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'moly-build-'))
  const path = join(root, 'build.json')
  try {
    expect(await readBuild(path)).toBeNull()
    await writeFile(path, JSON.stringify(newer))
    expect(await readBuild(path)).toEqual(newer)
    const versioned = { ...newer, version: '0.1.3' }
    await writeFile(path, JSON.stringify({ ...versioned, release: true }))
    expect(await readBuild(path)).toEqual(versioned)
    await writeFile(path, '{')
    await expect(readBuild(path)).rejects.toThrow('Could not check the installed version')
    for (const broken of ['{}', JSON.stringify({ builtAt: newer.builtAt })]) {
      await writeFile(path, broken)
      await expect(readBuild(path)).rejects.toThrow('Could not check the installed version')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('wires focus and three-minute checks and cleans up the timer and listener', async () => {
  vi.useFakeTimers()
  try {
    const window = new EventEmitter()
    const read = vi.fn(async () => newer)
    const monitor = new InstalledBuild({ running, read, changed: vi.fn(), report: vi.fn() })
    const stop = monitor.watch(window)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledOnce()
    window.emit('focus')
    await vi.advanceTimersByTimeAsync(179_999)
    expect(read).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    stop()
    expect(window.listenerCount('focus')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
