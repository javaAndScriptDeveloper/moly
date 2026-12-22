import type { AgentProcess, ProcessIdentity } from '../../shared/types'
import type { SnapshotRow } from './process-snapshot'

// ps rounds elapsed time to whole seconds and the two reads are not at the same instant, so the same process
// reads up to about a second apart; two seconds leaves room for both. A reused pid starts after the old process ended, far beyond this.
const START_TOLERANCE_MS = 2000

function sameIdentity(a: ProcessIdentity, b: ProcessIdentity): boolean {
  return a.pid === b.pid && Math.abs(a.startedAt - b.startedAt) <= START_TOLERANCE_MS
}

/** Whether a process of the record's group still carries its token; a group nothing of carries it may be another process's, with the pid reused. */
export function ownsGroup(rows: readonly SnapshotRow[], record: AgentProcess): boolean {
  return rows.some((row) => row.group === record.pid && row.token === record.token)
}

export interface SessionProcesses {
  /** The session's process group id. */
  group: number
  /** Every process tied to the session outside its group. */
  outside: ProcessIdentity[]
  /** The part of `outside` the record does not hold yet. */
  toRecord: ProcessIdentity[]
}

/**
 * The processes of one session outside its group, tied to it by its marker, by a recorded pid that is still the
 * same process, or by the parent chain from its group. A process tied to another token, pid 1 and below, and
 * Moly itself are never listed.
 */
export function selectSessionProcesses(
  rows: readonly SnapshotRow[],
  record: AgentProcess,
  ownPid: number
): SessionProcesses {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const children = new Map<number, SnapshotRow[]>()
  for (const row of rows) {
    const siblings = children.get(row.parentPid)
    if (siblings) siblings.push(row)
    else children.set(row.parentPid, [row])
  }

  const eligible = (row: SnapshotRow): boolean =>
    row.pid > 1 && row.pid !== ownPid && (row.token === null || row.token === record.token)
  const recorded = record.outside ?? []
  const outside = new Map<number, SnapshotRow>()
  const add = (row: SnapshotRow): boolean => {
    if (row.group === record.pid || !eligible(row) || outside.has(row.pid)) return false
    outside.set(row.pid, row)
    return true
  }

  for (const row of rows) if (row.token === record.token) add(row)
  for (const known of recorded) {
    const row = byPid.get(known.pid)
    if (row && sameIdentity(row, known)) add(row)
  }

  const members = rows.filter((row) => row.group === record.pid)
  const owned = ownsGroup(rows, record)
  const pending = [...outside.values(), ...(owned ? members.filter(eligible) : [])]
  const visited = new Set(pending.map((row) => row.pid))
  for (let row = pending.pop(); row; row = pending.pop()) {
    for (const child of children.get(row.pid) ?? []) {
      if (visited.has(child.pid) || !eligible(child)) continue
      visited.add(child.pid)
      add(child)
      pending.push(child)
    }
  }

  const found = [...outside.values()].map(({ pid, startedAt }) => ({ pid, startedAt }))
  return {
    group: record.pid,
    outside: found,
    toRecord: found.filter((row) => !recorded.some((known) => sameIdentity(row, known)))
  }
}

/**
 * The record with the processes `found` adds and without the entries `rows` shows gone or reused; the same record
 * when nothing changes. `rows` is the snapshot `found` was selected from.
 */
export function withRecorded(
  record: AgentProcess,
  rows: readonly SnapshotRow[],
  found: SessionProcesses
): AgentProcess {
  const recorded = record.outside ?? []
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const running = recorded.filter((known) => {
    const row = byPid.get(known.pid)
    return row !== undefined && sameIdentity(row, known)
  })
  if (found.toRecord.length === 0 && running.length === recorded.length) return record
  return { ...record, outside: [...running, ...found.toRecord] }
}
