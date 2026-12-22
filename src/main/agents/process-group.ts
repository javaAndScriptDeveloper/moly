import { setTimeout as sleep } from 'node:timers/promises'
import { t } from '../../renderer/src/strings/t'
import { hasCode } from '../errno'

/**
 * Signals a pid, or a process group when `target` is negative. ESRCH means it is gone; macOS answers EPERM for
 * a group left with only unreaped zombies and for a pid that now belongs to another user. Either way nothing of
 * ours is left to signal, and it returns false.
 */
export function signalProcess(target: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(target, signal)
    return true
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'ESRCH' && code !== 'EPERM') throw error
    return false
  }
}

/** SIGKILL to the whole group at once, with no grace period. */
export function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    // The group is gone by now; its exit is on the way.
    if (!hasCode(error, 'ESRCH')) throw error
  }
}

export class ProcessGroupTerminationError extends Error {}

const KILL_GRACE_MS = 2000
const POLL_MS = 50
const STOP_TIMEOUT_MS = 2 * KILL_GRACE_MS

/**
 * SIGTERM to every target, then after the grace SIGKILL to what `stillOurs` returns from the ones left alive. A
 * target is a pid, or a process group when negative. Throws when a target outlives SIGKILL.
 */
export async function endTargets(
  targets: readonly number[],
  stillOurs: (alive: number[]) => number[]
): Promise<void> {
  let alive = targets.filter((target) => signalProcess(target, 'SIGTERM'))
  for (let elapsed = 0; elapsed < STOP_TIMEOUT_MS && alive.length > 0; elapsed += POLL_MS) {
    await sleep(POLL_MS)
    alive = alive.filter((target) => signalProcess(target, 0))
    if (elapsed + POLL_MS === KILL_GRACE_MS && alive.length > 0) {
      alive = stillOurs(alive)
      for (const target of alive) signalProcess(target, 'SIGKILL')
    }
  }
  if (alive.length > 0) throw new ProcessGroupTerminationError(t('errors.agentStopTimeout'))
}

// Children are spawned `detached`, so each leads its own process group and a negative pid reaches every process
// it started.
export async function terminateProcessGroup(pid: number | undefined): Promise<void> {
  if (pid === undefined) return
  await endTargets([-pid], (alive) => alive)
}
