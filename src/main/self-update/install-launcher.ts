import { spawnDetached, type ChildProcess } from '../process/spawn'
import { once } from 'node:events'
import { mkdir, rm } from 'node:fs/promises'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import type { OrchestratorEvent } from '../../shared/orchestrator/state'
import { exists } from '../errno'
import { helperRunning, installOps, readJournal } from './install-ops'
import {
  INSTALL_STEPS,
  installLayout,
  installReport,
  journalFile,
  recovery,
  rollBack,
  type InstallPaths,
  type Journal,
  type Recovery
} from './install-plan'

export interface Helper {
  // The bundled helper script and the app's own executable, which runs it as Node.
  script: string
  execPath: string
}

// What this start does about an install a helper ran: none, still running, or left unfinished.
export async function installRecovery(work: string): Promise<Recovery> {
  const journal = await readJournal(work)
  return recovery(journal, journal !== null && (await helperRunning(journal.helper, work)))
}

// Starts a new helper for the unfinished journal; the app quits right after.
export async function resumeInstall(o: Helper & { work: string }): Promise<void> {
  const journal = await readJournal(o.work)
  if (journal) await handOver(o, journal)
}

// Writes the journal of a new install and starts the helper; the app quits right after, once its
// state is saved. A helper that cannot start leaves no journal behind, so the app opens as it was.
export async function beginInstall(
  o: Helper & { commit: string; paths: InstallPaths }
): Promise<void> {
  const { work } = o.paths
  await mkdir(work, { recursive: true })
  await dropEarlierKept(work, o.paths)
  const journal: Journal = {
    commit: o.commit,
    paths: o.paths,
    helper: 0,
    phase: 'install',
    pending: [...INSTALL_STEPS]
  }
  await installOps(process.env).save(journal)
  try {
    await handOver(o, journal)
  } catch (error) {
    await rm(journalFile(work), { force: true })
    throw error
  }
}

// Tells about a finished rollback or a stuck install once. A rollback leaves nothing worth keeping; a
// stuck install keeps the previous app and the state copy the message points to.
export async function installOutcome(
  done: Extract<Recovery, { kind: 'rolled-back' | 'stuck' }>,
  at: string
): Promise<{ message: string; event: OrchestratorEvent }> {
  const { work } = done.journal.paths
  if (done.kind === 'stuck') await rm(journalFile(work), { force: true })
  else await rm(work, { recursive: true, force: true })
  return installReport(done, at)
}

// A new install replaces the state copy, so the app an earlier install kept can no longer be gone
// back to. One kept under the same name is replaced by the helper; one kept under an earlier name
// would stay hidden beside the app for good.
async function dropEarlierKept(work: string, paths: InstallPaths): Promise<void> {
  const earlier = await readJournal(work)
  if (earlier?.phase !== 'installed') return
  const { kept } = installLayout(earlier.paths)
  if (kept !== installLayout(paths).kept) await rm(kept, { recursive: true, force: true })
}

// The install the author can go back from: one that finished and still has the previous app and
// the state copy it kept.
export async function keptInstall(work: string): Promise<Journal | null> {
  const journal = await readJournal(work)
  if (journal?.phase !== 'installed') return null
  const { kept, stateBackup } = installLayout(journal.paths)
  return (await exists(kept)) && (await exists(stateBackup)) ? journal : null
}

// Starts a helper that puts back the app and state the install kept; the app quits right after and
// the helper opens the previous version.
export async function startGoingBack(o: Helper & { journal: Journal }): Promise<void> {
  await handOver(o, rollBack(o.journal))
}

// Starts a helper for the journal and saves it with the helper's pid. A helper whose journal could
// not be saved is stopped, as it would run an older journal.
async function handOver(o: Helper, journal: Journal): Promise<void> {
  const helper = await spawnHelper(o, journal.paths.work)
  try {
    await installOps(process.env).save({ ...journal, helper: helper.pid })
  } catch (error) {
    const { child } = helper
    // A helper that already exited has fired its exit event; waiting for it would never end.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    throw error
  }
  helper.child.unref()
}

// Detached with no pipes, so it outlives the app that started it.
async function spawnHelper(
  helper: Helper,
  work: string
): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawnDetached(helper.execPath, [helper.script, work, String(process.pid)], {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1'
  })
  try {
    await once(child, 'spawn')
  } catch (error) {
    throw new Error(t('orchestrator.update.install.notStarted', { reason: messageOf(error) }), {
      cause: error
    })
  }
  if (child.pid === undefined)
    throw new Error(
      t('orchestrator.update.install.notStarted', {
        reason: t('orchestrator.update.install.noProcess')
      })
    )
  return { child, pid: child.pid }
}
