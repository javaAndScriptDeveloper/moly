import type { AgentProcess } from '../../shared/types'
import { endTargets, signalProcess, terminateProcessGroup } from './process-group'
import { readProcessSnapshot } from './process-snapshot'
import { ownsGroup, selectSessionProcesses, withRecorded } from './session-processes'

interface EndOptions {
  snapshot?: typeof readProcessSnapshot
  ownPid?: number
  verifyGroup?: boolean
}

/**
 * Ends one session on macOS: its process group and every process of it outside the group. Outside processes the
 * record does not hold yet are passed to `remember` before any signal, so the record names them even if Moly dies
 * mid-stop. A survivor of SIGTERM gets SIGKILL only while a fresh snapshot still ties it to the session. A failed
 * read or save still ends what it can, then throws. With `verifyGroup` (the start-up sweep, where a recorded group
 * id may have been reused) the group is signalled only while a process of it still carries the session's token,
 * and an unreadable snapshot signals nothing. A leftover that stays in the group with its marker scrubbed after
 * the marked ones are gone is then not signalled, and its record is not kept: a reused group id is the worse risk.
 */
export async function endAgentProcesses(
  record: AgentProcess,
  remember: (record: AgentProcess) => Promise<void>,
  { snapshot = readProcessSnapshot, ownPid = process.pid, verifyGroup = false }: EndOptions = {}
): Promise<void> {
  let rows, found
  try {
    rows = snapshot()
    found = selectSessionProcesses(rows, record, ownPid)
  } catch (error) {
    if (!verifyGroup) await terminateProcessGroup(record.pid)
    throw error
  }
  const current = withRecorded(record, rows, found)
  const unsaved =
    current === record
      ? null
      : await remember(current).then(
          () => null,
          (error: unknown) => ({ error })
        )

  const group = -record.pid
  const groupTargets = !verifyGroup || ownsGroup(rows, record) ? [group] : []
  await endTargets([...groupTargets, ...found.outside.map(({ pid }) => pid)], (alive) => {
    let rows
    try {
      rows = snapshot()
    } catch (error) {
      if (!verifyGroup && alive.includes(group)) signalProcess(group, 'SIGKILL')
      throw error
    }
    const kept = alive.includes(group) && (!verifyGroup || ownsGroup(rows, current)) ? [group] : []
    // A pid that exited during the grace may already be another process's; only what still matches is killed.
    return [...kept, ...selectSessionProcesses(rows, current, ownPid).outside.map(({ pid }) => pid)]
  })
  if (unsaved) throw unsaved.error
}
