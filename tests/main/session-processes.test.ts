import { describe, expect, it, vi } from 'vitest'
import { t } from '../../src/renderer/src/strings/t'
import {
  CONFLICTING_TOKEN,
  parseSnapshot,
  loadProcessSnapshot,
  readProcessSnapshot
} from '../../src/main/agents/process-snapshot'
import { selectSessionProcesses, withRecorded } from '../../src/main/agents/session-processes'
import type { AgentProcess } from '../../src/shared/types'
import type { SnapshotRow } from '../../src/main/agents/process-snapshot'

const NOW = 1_700_000_000_000
const OWN = 500
const TOKEN = 'token-a'
const record = { pid: 100, token: TOKEN }

function row(
  pid: number,
  parentPid: number,
  group: number,
  token: string | null,
  age = 60
): SnapshotRow {
  return { pid, parentPid, group, startedAt: NOW - age * 1000, token }
}

describe('parseSnapshot', () => {
  const ps = [
    '  100     1   100       01:00 node adapter.js MOLY_AGENT_GROUP_ID=token-a HOME=/Users/x',
    '  200   100   200  1-02:03:04 chrome --flag MOLY_AGENT_GROUP_ID=token-a',
    '  300     1   300       00:07 sleep 1',
    `  ${OWN}     1   ${OWN}       00:09 Moly Lab`,
    'not a line',
    '  400   100   400       00:03 bash -c echo one',
    '  402     1   402       xx:yy node MOLY_AGENT_GROUP_ID=token-z',
    '  401     1   401     01:02:03 node'
  ].join('\n')

  it('reads pid, parent, group, start and token', () => {
    expect(parseSnapshot(ps, NOW, OWN)).toEqual([
      { pid: 100, parentPid: 1, group: 100, startedAt: NOW - 60_000, token: 'token-a' },
      { pid: 200, parentPid: 100, group: 200, startedAt: NOW - 93_784_000, token: 'token-a' },
      { pid: 300, parentPid: 1, group: 300, startedAt: NOW - 7_000, token: null },
      { pid: OWN, parentPid: 1, group: OWN, startedAt: NOW - 9_000, token: null },
      { pid: 400, parentPid: 100, group: 400, startedAt: NOW - 3_000, token: null },
      { pid: 401, parentPid: 1, group: 401, startedAt: NOW - 3_723_000, token: null }
    ])
  })

  it('gives a line that names two sessions a token no session has', () => {
    const line = (command: string): string =>
      `${OWN} 1 ${OWN} 00:01 Moly\n300 1 300 00:01 ${command}\n`
    const spoofed = 'grep MOLY_AGENT_GROUP_ID=token-a MOLY_AGENT_GROUP_ID=token-b HOME=/x'
    expect(parseSnapshot(line(spoofed), NOW, OWN)[1].token).toBe(CONFLICTING_TOKEN)
    const same = 'node MOLY_AGENT_GROUP_ID=token-a MOLY_AGENT_GROUP_ID=token-a'
    expect(parseSnapshot(line(same), NOW, OWN)[1].token).toBe('token-a')
  })

  it('refuses a table without Moly itself, with an error that holds no output', () => {
    expect(() => parseSnapshot('100 1 100 00:01 secret SECRET=1', NOW, OWN)).toThrow(
      t('errors.agentProcessInspectionFailed')
    )
  })
})

describe('readProcessSnapshot', () => {
  it('reads once with a 16 MB buffer and hides ps output when it fails', () => {
    const calls: unknown[][] = []
    const rows = readProcessSnapshot((...args) => {
      calls.push(args)
      return `${OWN} 1 ${OWN} 00:01 Moly`
    }, OWN)
    expect(rows).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0][2]).toMatchObject({ maxBuffer: 16 * 1024 * 1024 })

    const failing = (): never => {
      throw Object.assign(new Error('boom'), { stdout: 'SECRET=1' })
    }
    const error = (() => {
      try {
        return readProcessSnapshot(failing, OWN)
      } catch (thrown) {
        return thrown
      }
    })()
    expect(error).toEqual(new Error(t('errors.agentProcessInspectionFailed')))
    expect(error).not.toHaveProperty('cause')
  })

  it('loads without blocking, and hides ps output when it fails', async () => {
    const rows = await loadProcessSnapshot(
      vi.fn().mockResolvedValue({ stdout: `${OWN} 1 ${OWN} 00:01 Moly`, stderr: '' }),
      OWN
    )
    expect(rows).toHaveLength(1)
    const failing = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('boom'), { stdout: 'SECRET=1' }))
    await expect(loadProcessSnapshot(failing, OWN)).rejects.toEqual(
      new Error(t('errors.agentProcessInspectionFailed'))
    )
  })
})

describe('selectSessionProcesses', () => {
  const pids = (rows: { pid: number }[]): number[] =>
    rows.map((entry) => entry.pid).sort((a, b) => a - b)

  it('lists a marked process in another group, and leaves the group itself out', () => {
    const rows = [row(100, 1, 100, TOKEN), row(101, 100, 100, TOKEN), row(200, 1, 200, TOKEN)]
    const found = selectSessionProcesses(rows, record, OWN)
    expect(found.group).toBe(100)
    expect(pids(found.outside)).toEqual([200])
    expect(found.toRecord).toEqual(found.outside)
  })

  it('lists descendants of the group in other groups, through any depth, and records them', () => {
    const rows = [
      row(100, 1, 100, TOKEN),
      row(150, 100, 100, null),
      row(200, 150, 200, null),
      row(201, 200, 200, null),
      row(300, 1, 300, null)
    ]
    const found = selectSessionProcesses(rows, record, OWN)
    expect(pids(found.outside)).toEqual([200, 201])
    expect(pids(found.toRecord)).toEqual([200, 201])
  })

  it('lists a recorded pid that is still the same process, within ps rounding', () => {
    const rows = [row(200, 1, 200, null, 60)]
    const near = { ...record, outside: [{ pid: 200, startedAt: NOW - 61_000 }] }
    expect(pids(selectSessionProcesses(rows, near, OWN).outside)).toEqual([200])
    expect(selectSessionProcesses(rows, near, OWN).toRecord).toEqual([])
  })

  it('pins the start tolerance at two seconds', () => {
    const at = (offset: number): AgentProcess => ({
      ...record,
      outside: [{ pid: 200, startedAt: NOW - 60_000 - offset }]
    })
    const rows = [row(200, 1, 200, null, 60)]
    expect(pids(selectSessionProcesses(rows, at(2000), OWN).outside)).toEqual([200])
    expect(selectSessionProcesses(rows, at(2001), OWN).outside).toEqual([])
  })

  it('refuses a recorded pid that another process reused', () => {
    const reused = { ...record, outside: [{ pid: 200, startedAt: NOW - 600_000 }] }
    expect(selectSessionProcesses([row(200, 1, 200, null, 60)], reused, OWN).outside).toEqual([])
  })

  it('follows the children of a recorded process after the group is gone', () => {
    const rows = [row(200, 1, 200, null, 60), row(210, 200, 210, null, 30)]
    const known = { ...record, outside: [{ pid: 200, startedAt: NOW - 60_000 }] }
    expect(pids(selectSessionProcesses(rows, known, OWN).outside)).toEqual([200, 210])
  })

  it('never lists a process tied to another token, nor what hangs under it', () => {
    const rows = [
      row(100, 1, 100, TOKEN),
      row(200, 100, 200, 'token-b'),
      row(210, 200, 210, null),
      row(300, 1, 300, 'token-b')
    ]
    const found = selectSessionProcesses(
      rows,
      { ...record, outside: [{ pid: 300, startedAt: NOW - 60_000 }] },
      OWN
    )
    expect(found.outside).toEqual([])
  })

  it('does not list a marked process under a parent of another token, nor a recorded pid in the group', () => {
    const rows = [
      row(100, 1, 100, TOKEN),
      row(200, 100, 200, 'token-b'),
      row(210, 200, 210, TOKEN),
      row(101, 100, 100, null)
    ]
    const known = { ...record, outside: [{ pid: 101, startedAt: NOW - 60_000 }] }
    expect(pids(selectSessionProcesses(rows, known, OWN).outside)).toEqual([210])
  })

  it('never lists pid 1, Moly itself, or children of a group nobody marked', () => {
    const rows = [
      row(1, 0, 1, TOKEN),
      row(OWN, 1, OWN, TOKEN),
      row(100, 1, 100, null),
      row(200, 100, 200, null)
    ]
    const known = {
      ...record,
      outside: [
        { pid: 1, startedAt: NOW - 60_000 },
        { pid: OWN, startedAt: NOW - 60_000 }
      ]
    }
    expect(selectSessionProcesses(rows, known, OWN).outside).toEqual([])
  })
})

describe('withRecorded', () => {
  const rows = [row(100, 1, 100, TOKEN), row(200, 100, 200, null, 30)]
  const update = (known: AgentProcess, snapshot: SnapshotRow[]): AgentProcess =>
    withRecorded(known, snapshot, selectSessionProcesses(snapshot, known, OWN))

  it('adds what the record does not hold yet, and gives back the same record when nothing changes', () => {
    const found = update(record, rows)
    expect(found).toEqual({ ...record, outside: [{ pid: 200, startedAt: NOW - 30_000 }] })
    expect(update(found, rows)).toBe(found)
  })

  it('keeps a recorded process after its parent is gone, and drops one that exited or was reused', () => {
    const known = {
      ...record,
      outside: [
        { pid: 200, startedAt: NOW - 30_000 },
        { pid: 300, startedAt: NOW - 30_000 },
        { pid: 400, startedAt: NOW - 30_000 }
      ]
    }
    const later = [row(100, 1, 100, TOKEN), row(200, 1, 200, null, 31), row(400, 1, 400, null, 5)]
    expect(update(known, later)).toEqual({
      ...record,
      outside: [{ pid: 200, startedAt: NOW - 30_000 }]
    })
  })
})
