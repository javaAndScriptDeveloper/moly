import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { endAgentProcesses } from '../../src/main/agents/end-agent-processes'
import type { SnapshotRow } from '../../src/main/agents/process-snapshot'
import { t } from '../../src/renderer/src/strings/t'
import type { AgentProcess } from '../../src/shared/types'

const NOW = 1_700_000_000_000
const OWN = 500
const record: AgentProcess = { pid: 100, token: 'tok' }

function row(pid: number, parentPid: number, token: string | null, startedAt = NOW): SnapshotRow {
  return { pid, parentPid, group: pid, startedAt, token }
}

const before = [
  row(OWN, 1, null),
  row(100, 1, 'tok'),
  // Left the group with its marker scrubbed; tied to the session only by its parent.
  row(200, 100, null),
  row(300, 1, 'tok')
]

let alive: Set<number>
let signals: [number, string | number | undefined][]

beforeEach(() => {
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  alive = new Set([-100, 200, 300])
  signals = []
  vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    signals.push([target, signal])
    if (!alive.has(target)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    if (signal === 'SIGKILL') alive.delete(target)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('remembers outside processes before any signal, then ends them with the group', async () => {
  const remember = vi.fn<(record: AgentProcess) => Promise<void>>(async () => {
    expect(signals).toEqual([])
  })
  const ending = endAgentProcesses(record, remember, { snapshot: () => before, ownPid: OWN })
  await vi.advanceTimersByTimeAsync(0)
  expect(remember).toHaveBeenCalledWith({
    ...record,
    outside: [
      { pid: 300, startedAt: NOW },
      { pid: 200, startedAt: NOW }
    ]
  })
  expect(signals).toEqual([
    [-100, 'SIGTERM'],
    [300, 'SIGTERM'],
    [200, 'SIGTERM']
  ])
  alive.clear()
  await vi.advanceTimersByTimeAsync(50)
  await expect(ending).resolves.toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('SIGKILLs only survivors a fresh snapshot still ties to the session', async () => {
  // By the kill, pid 200 is a different process: another start time, no parent in the session.
  const after = [
    row(OWN, 1, null),
    row(100, 1, 'tok'),
    row(200, 1, null, NOW + 60_000),
    row(300, 1, 'tok')
  ]
  const snapshots = [before, after]
  const ending = endAgentProcesses(record, async () => {}, {
    snapshot: () => snapshots.shift() ?? after,
    ownPid: OWN
  })
  await vi.advanceTimersByTimeAsync(2000)
  expect(signals).toContainEqual([-100, 'SIGKILL'])
  expect(signals).toContainEqual([300, 'SIGKILL'])
  expect(signals).not.toContainEqual([200, 'SIGKILL'])
  alive.delete(200)
  await vi.advanceTimersByTimeAsync(50)
  await expect(ending).resolves.toBeUndefined()
})

it('treats a process gone between the snapshot and the signal as ended', async () => {
  alive = new Set()
  await expect(
    endAgentProcesses(record, async () => {}, { snapshot: () => before, ownPid: OWN })
  ).resolves.toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it('fails the stop when a process survives SIGKILL', async () => {
  vi.mocked(process.kill).mockReturnValue(true)
  const ending = expect(
    endAgentProcesses(record, async () => {}, { snapshot: () => before, ownPid: OWN })
  ).rejects.toThrow(t('errors.agentStopTimeout'))
  await vi.advanceTimersByTimeAsync(4000)
  await ending
})

it('still ends the group when the snapshot cannot be read, and reports the failure', async () => {
  const unreadable = new Error(t('errors.agentProcessInspectionFailed'))
  const ending = expect(
    endAgentProcesses(record, async () => {}, {
      snapshot: () => {
        throw unreadable
      },
      ownPid: OWN
    })
  ).rejects.toBe(unreadable)
  alive = new Set([-100])
  await vi.advanceTimersByTimeAsync(2050)
  await ending
  expect(signals).toContainEqual([-100, 'SIGTERM'])
  expect(signals).toContainEqual([-100, 'SIGKILL'])
})

it('still SIGKILLs the group when the snapshot at kill time cannot be read, and reports the failure', async () => {
  const unreadable = new Error(t('errors.agentProcessInspectionFailed'))
  const snapshots = [before]
  const ending = expect(
    endAgentProcesses(record, async () => {}, {
      snapshot: () => {
        const rows = snapshots.shift()
        if (!rows) throw unreadable
        return rows
      },
      ownPid: OWN
    })
  ).rejects.toBe(unreadable)
  await vi.advanceTimersByTimeAsync(2000)
  await ending
  expect(signals).toContainEqual([-100, 'SIGKILL'])
  expect(signals).not.toContainEqual([200, 'SIGKILL'])
})

it('still ends every process when saving the record fails, and reports the failure', async () => {
  const unsaved = new Error('disk full')
  const ending = expect(
    endAgentProcesses(record, () => Promise.reject(unsaved), {
      snapshot: () => before,
      ownPid: OWN
    })
  ).rejects.toBe(unsaved)
  await vi.advanceTimersByTimeAsync(0)
  expect(signals).toEqual([
    [-100, 'SIGTERM'],
    [300, 'SIGTERM'],
    [200, 'SIGTERM']
  ])
  alive.clear()
  await vi.advanceTimersByTimeAsync(50)
  await ending
})
