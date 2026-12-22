import { runFile, spawnProcess } from '../process/spawn'
import { readFile, rename, rm } from 'node:fs/promises'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import { writeAtomically } from '../atomic-write'
import { killProcessGroup } from '../agents/process-group'
import { exists, hasCode } from '../errno'
import { appExecutable } from './app-bundle'
import { journalFile, journalSchema, type Journal } from './install-plan'
import type { InstallOps } from './install-runner'

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const START_LIMIT_MS = 2 * 60_000
const POLL_MS = 500

export function installOps(env: NodeJS.ProcessEnv): InstallOps {
  // In its own process group, so a build that misses its start is killed with the helpers it runs in
  // that group. Agents lead groups of their own and are not reached; they write to their own folders.
  const startApp = (app: string): ReturnType<typeof spawnProcess> =>
    spawnProcess(appExecutable(app), [], { detached: true, stdio: 'ignore', env })
  return {
    exists,
    // Clones on APFS: the state copy and the staged app take no extra space or time.
    copy: async (from, to) => {
      await runFile('ditto', ['--clone', from, to])
    },
    move: rename,
    remove: (path) => rm(path, { recursive: true, force: true }),
    register: async (app) => {
      await runFile(LSREGISTER, ['-f', app])
    },
    unregister: async (app) => {
      await runFile(LSREGISTER, ['-u', app])
    },
    start: (app, marker) => {
      const child = startApp(app)
      const started: StartedApp = {
        onExit: (listener) => child.once('exit', listener),
        onError: (listener) => child.once('error', listener),
        unref: () => child.unref(),
        kill: () => {
          if (child.pid !== undefined) killProcessGroup(child.pid)
        }
      }
      return waitForWindow(started, () => exists(marker))
    },
    launch: (app) => startApp(app).unref(),
    save: (journal) =>
      writeAtomically(journalFile(journal.paths.work), JSON.stringify(journal, null, 2))
  }
}

interface StartedApp {
  onExit: (listener: (code: number | null, signal: NodeJS.Signals | null) => void) => void
  onError: (listener: (error: Error) => void) => void
  // Kills the app and every process it started.
  kill: () => void
  unref: () => void
}

// Null once the app wrote its marker; otherwise why it did not. An app that misses the limit is
// killed and waited for, so the rollback never moves a state folder it still writes to.
export function waitForWindow(
  child: StartedApp,
  started: () => Promise<boolean>,
  limitMs = START_LIMIT_MS,
  pollMs = POLL_MS
): Promise<string | null> {
  return new Promise((resolve) => {
    let failure: string | null = null
    const finish = (result: string | null): void => {
      clearInterval(poll)
      clearTimeout(limit)
      resolve(result)
    }
    child.onExit((code, signal) =>
      finish(failure ?? t('orchestrator.update.install.quit', { detail: code ?? signal ?? '' }))
    )
    child.onError((error) =>
      finish(t('orchestrator.update.install.couldNotStart', { reason: messageOf(error) }))
    )
    const poll = setInterval(() => {
      started().then(
        (yes) => {
          if (!yes || failure) return
          child.unref()
          finish(null)
        },
        (error: unknown) => {
          clearInterval(poll)
          failure = t('orchestrator.update.install.couldNotStart', { reason: messageOf(error) })
          child.kill()
        }
      )
    }, pollMs)
    const limit = setTimeout(() => {
      clearInterval(poll)
      failure = t('orchestrator.update.install.noWindow', { seconds: limitMs / 1000 })
      child.kill()
    }, limitMs)
  })
}

export async function readJournal(work: string): Promise<Journal | null> {
  const file = journalFile(work)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null
    throw new Error(t('orchestrator.update.install.unreadable', { path: file }), { cause: error })
  }
  try {
    return journalSchema.parse(JSON.parse(text))
  } catch (error) {
    throw new Error(t('orchestrator.update.install.unreadable', { path: file }), { cause: error })
  }
}

// A pid alone is not enough: after a restart another process may have it. The helper is told by
// its command line, which names the work folder.
export async function helperRunning(pid: number, work: string): Promise<boolean> {
  if (!isAlive(pid)) return false
  try {
    const { stdout } = await runFile('ps', ['-o', 'command=', '-p', String(pid)])
    return stdout.includes(work)
  } catch (error) {
    // ps exits with 1 when the process is gone by now.
    if (error instanceof Error && 'code' in error && error.code === 1) return false
    throw error
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !hasCode(error, 'ESRCH')
  }
}
