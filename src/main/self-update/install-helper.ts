import { setTimeout as sleep } from 'node:timers/promises'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import { installOps, isAlive, readJournal } from './install-ops'
import { runOrAbandon } from './install-runner'

// Started detached by the app with the work folder and the app's pid. It waits for the app to
// exit, so the state folder is copied only once nothing writes to it, then runs the journal.
const POLL_MS = 200

async function main(): Promise<void> {
  const [work, appPid] = process.argv.slice(2)
  if (!work || !appPid) throw new Error(t('orchestrator.update.install.noArguments'))
  while (isAlive(Number(appPid))) await sleep(POLL_MS)
  const journal = await readJournal(work)
  if (!journal) return
  // The apps it starts must run as apps, not as Node.
  const env = { ...process.env }
  delete env['ELECTRON_RUN_AS_NODE']
  await runOrAbandon(journal, installOps(env))
}

// Anything left reaches only a terminal, as the app starts the helper with no pipes; a journal it
// could not read is reported by the app's next start.
main().catch((error: unknown) => {
  process.stderr.write(`${messageOf(error)}\n`)
  process.exit(1)
})
