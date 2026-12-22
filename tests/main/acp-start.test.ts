import { ChildProcess, spawn } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { AcpSession } from '../../src/main/agents/acp-session'
import { t } from '../../src/renderer/src/strings/t'
import type { Platform } from '../../src/shared/platform'
import type { AgentProcess } from '../../src/shared/types'
import type { ProcessTable } from '../../src/main/process/process-table'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn()
}))
vi.mock('../../src/main/agents/adapters', () => ({
  adapterCommand: async () => ({ command: 'adapter', args: [], env: {} })
}))
const system = vi.hoisted(() => ({ platform: 'mac' as Platform }))
vi.mock('../../src/main/platform', () => ({
  get platform() {
    return system.platform
  }
}))
const readTable = vi.hoisted(() => vi.fn<() => Promise<ProcessTable>>())
vi.mock('../../src/main/process/process-table', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/process/process-table')>()),
  readProcessTable: readTable
}))
afterEach(() => {
  system.platform = 'mac'
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

const options = {
  kind: 'claude' as const,
  cwd: process.cwd(),
  pathValue: '',
  nodeRunner: process.execPath,
  onPermission: async () => ({ outcome: { outcome: 'cancelled' as const } })
}

it('reports a missing task folder before spawning an adapter', async () => {
  const path = '/missing-moly-task-folder'
  await expect(AcpSession.spawn({ ...options, cwd: path })).rejects.toThrow(
    t('errors.taskFolderMissing', { path })
  )
  expect(spawn).not.toHaveBeenCalled()
})

it('disposing terminates the adapter process group and resolves once it is gone', async () => {
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  let alive = true
  const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    if (signal === 'SIGKILL') {
      alive = false
      child.emit('exit', null, 'SIGKILL')
    }
    return true
  })
  const child = Object.assign(new ChildProcess(), {
    pid: 12345,
    stdin: new PassThrough(),
    stdout: new PassThrough()
  })
  vi.mocked(spawn).mockReturnValue(child)
  const session = await AcpSession.spawn(options)
  const stopped = session.dispose()
  await vi.advanceTimersByTimeAsync(0)
  expect(kill).toHaveBeenCalledWith(-12345, 'SIGTERM')
  await vi.advanceTimersByTimeAsync(2000)
  expect(kill).toHaveBeenCalledWith(-12345, 'SIGKILL')
  await vi.advanceTimersByTimeAsync(50)
  await stopped
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects a file as a task folder before spawning', async () => {
  const path = `${process.cwd()}/package.json`
  await expect(AcpSession.spawn({ ...options, cwd: path })).rejects.toThrow(
    t('errors.taskFolderMissing', { path })
  )
  expect(spawn).not.toHaveBeenCalled()
})

it('waits for durable ownership before returning and forgets it only after group termination', async () => {
  const child = Object.assign(new ChildProcess(), {
    pid: 12345,
    stdin: new PassThrough(),
    stdout: new PassThrough()
  })
  vi.mocked(spawn).mockReturnValue(child)
  const registered = Promise.withResolvers<void>()
  const saved = Promise.withResolvers<void>()
  const onRecord = vi.fn(() => {
    registered.resolve()
    return saved.promise
  })
  const onStopped = vi.fn(async () => {})
  let ready = false
  const spawning = AcpSession.spawn({ ...options, onRecord, onStopped }).then((session) => {
    ready = true
    return session
  })
  await registered.promise
  expect(ready).toBe(false)
  const env = vi.mocked(spawn).mock.calls[0]?.[2]?.env
  const record = { pid: 12345, token: env?.MOLY_AGENT_GROUP_ID }
  expect(record.token).toEqual(expect.any(String))
  expect(onRecord).toHaveBeenCalledWith(record)
  saved.resolve()
  const session = await spawning
  expect(onStopped).not.toHaveBeenCalled()
  vi.spyOn(process, 'kill').mockImplementation(() => {
    expect(onStopped).not.toHaveBeenCalled()
    child.emit('exit', 0, null)
    throw Object.assign(new Error('gone'), { code: 'ESRCH' })
  })
  await session.dispose()
  expect(onStopped).toHaveBeenCalledWith(record)
})

function windowsAgent(): ChildProcess {
  system.platform = 'windows'
  const child = Object.assign(new ChildProcess(), {
    pid: 12345,
    stdin: new PassThrough(),
    stdout: new PassThrough()
  })
  vi.mocked(spawn).mockReturnValue(child)
  return child
}
const startedAt = 1763625600123
const tableWithAgent = (): ProcessTable => ({
  rows: new Map([[12345, { pid: 12345, parentPid: 1, startedAt, commandLine: null }]]),
  children: new Map()
})

it('on Windows remembers the agent before reading its start time, then adds it', async () => {
  windowsAgent()
  const order: string[] = []
  const onRecord = vi.fn(async (record: AgentProcess) => {
    order.push(record.startedAt === undefined ? 'remembered' : 'timed')
  })
  readTable.mockImplementation(async () => {
    order.push('read')
    return tableWithAgent()
  })
  await AcpSession.spawn({ ...options, onRecord })
  expect(order).toEqual(['remembered', 'read', 'timed'])
  expect(onRecord).toHaveBeenLastCalledWith(expect.objectContaining({ pid: 12345, startedAt }))
})

it('on Windows does not remember again an agent that exited during the read', async () => {
  const child = windowsAgent()
  const onRecord = vi.fn(async () => {})
  readTable.mockImplementation(async () => {
    Object.assign(child, { exitCode: 1 })
    return tableWithAgent()
  })
  await AcpSession.spawn({ ...options, onRecord })
  expect(onRecord).toHaveBeenCalledTimes(1)
  expect(onRecord).toHaveBeenCalledWith(expect.not.objectContaining({ startedAt }))
})
