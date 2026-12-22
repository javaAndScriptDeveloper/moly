import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveShellPath } from '../src/main/agents/shell-path'
import { paths } from '../src/main/paths'
import { SELF_CHECKS } from '../src/main/selfcheck/checks'
import { runSelfCheck } from '../src/main/selfcheck/run'
import { defaultState, parseState } from '../src/main/store'
import type { AppState } from '../src/shared/types'

vi.mock('electron', async () => {
  const { userDataFolder } = await import('../src/main/user-data-folder')
  const { productName } = await import('../package.json')
  const { folder } = userDataFolder({
    env: process.env,
    appData: join(homedir(), 'Library', 'Application Support'),
    appName: productName,
    packaged: true,
    exists: existsSync
  })
  return { app: { isPackaged: true, getPath: () => folder } }
})

const SELF_CHECK_TIMEOUT_MS = 15 * 60_000

// Read-only: only the app's own run writes cliVerified, so state.json keeps one writer.
function readState(): AppState {
  const file = paths.stateFile()
  return (existsSync(file) && parseState(readFileSync(file, 'utf8'))) || defaultState()
}

describe.skipIf(!process.env['MOLY_SELFCHECK'])('self-check', () => {
  it(
    'passes every check on the installed CLIs',
    async () => {
      const { results } = await runSelfCheck({
        pathValue: await resolveShellPath(),
        nodeRunner: process.execPath,
        state: readState,
        // The moly command answers only through a running app's tool server.
        checks: SELF_CHECKS.filter(({ id }) => !id.startsWith('moly-answers-'))
      })
      for (const { id, ok, detail } of results) {
        process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}\n`)
      }
      expect(results.filter(({ ok }) => !ok)).toEqual([])
    },
    SELF_CHECK_TIMEOUT_MS
  )
})
