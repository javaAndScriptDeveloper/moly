import { t } from '../../renderer/src/strings/t'
import { splitLines } from '../../shared/lines'
import { parseElapsed } from '../process/mac-process-start'
import { runFile, runFileSync } from '../process/spawn'

export const AGENT_GROUP_MARKER = 'MOLY_AGENT_GROUP_ID'

export interface SnapshotRow {
  pid: number
  parentPid: number
  group: number
  /** Unix ms, from the elapsed time ps rounds to whole seconds. */
  startedAt: number
  /** The session token on the line; null when it has none, CONFLICTING_TOKEN when the line names two. */
  token: string | null
}

const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/
const MARKER_PREFIX = `${AGENT_GROUP_MARKER}=`
// ps prints the arguments before the environment, so a marker typed into an argument can sit beside the real
// one. Tokens are letters, digits and dashes, so no real token is empty: a line with two disagreeing markers
// matches no session and is not unmarked either. A single marker typed into the arguments of a process that has
// none cannot be told from its environment in ps text, so that process reads as marked.
export const CONFLICTING_TOKEN = ''

function tokenOn(command: string): string | null {
  const tokens = new Set(
    command
      .split(/\s+/)
      .filter((word) => word.startsWith(MARKER_PREFIX))
      .map((word) => word.slice(MARKER_PREFIX.length))
  )
  if (tokens.size > 1) return CONFLICTING_TOKEN
  return tokens.values().next().value ?? null
}

function inspectionFailed(): Error {
  // ps eww prints other processes' environments; its output never goes into an error.
  return new Error(t('errors.agentProcessInspectionFailed'))
}

// A line that is no row (a stray line, an etime ps did not print as one) is skipped, never an error: a row left
// out is a process nothing signals. ps escapes control characters, so an argument never runs over to a next line.
/** Throws when no line is Moly's own: a table without the caller is cut off or not ps output. */
export function parseSnapshot(output: string, now: number, ownPid: number): SnapshotRow[] {
  const rows: SnapshotRow[] = []
  for (const line of splitLines(output)) {
    const parts = LINE.exec(line)
    if (!parts) continue
    const elapsed = parseElapsed(parts[4])
    if (elapsed === null) continue
    rows.push({
      pid: Number(parts[1]),
      parentPid: Number(parts[2]),
      group: Number(parts[3]),
      startedAt: now - elapsed,
      token: tokenOn(parts[5])
    })
  }
  if (!rows.some((row) => row.pid === ownPid)) throw inspectionFailed()
  return rows
}

const PS_ARGS = ['eww', '-axo', 'pid=,ppid=,pgid=,etime=,command=']
const PS_OPTIONS = { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }

/** Every process on this Mac in one ps read. */
export function readProcessSnapshot(
  run: typeof runFileSync = runFileSync,
  ownPid = process.pid
): SnapshotRow[] {
  const now = Date.now()
  let output: string
  try {
    output = run('/bin/ps', PS_ARGS, { ...PS_OPTIONS, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    throw inspectionFailed()
  }
  return parseSnapshot(output, now, ownPid)
}

/** readProcessSnapshot without blocking the main thread, for reads nothing waits on. */
export async function loadProcessSnapshot(
  run: typeof runFile = runFile,
  ownPid = process.pid
): Promise<SnapshotRow[]> {
  const now = Date.now()
  let output: string
  try {
    output = (await run('/bin/ps', PS_ARGS, PS_OPTIONS)).stdout
  } catch {
    throw inspectionFailed()
  }
  return parseSnapshot(output, now, ownPid)
}
