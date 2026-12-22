import { ChildProcess } from 'node:child_process'
import { expect, it, vi, type Mock } from 'vitest'
import { codexAppServerFlags } from '../../../src/main/guards/codex-flags'
import type { GuardName } from '../../../src/main/guards/decide'
import { childEnv, runGuarded, type SpawnFn } from '../../../src/main/guards/run-real'

const SHIMS = 'C:\\Users\\A\\molylab\\shims'
// What a .cmd launcher passes as its own folder: "%MOLY_GUARD_DIR%."
const OWN_DIR = `${SHIMS}\\.`
const GH = 'C:\\tools\\gh.exe'

type FakeSpawn = Mock<SpawnFn>

function fakeSpawn(
  end: { code: number } | { signal: NodeJS.Signals } | { error: Error } = { code: 0 }
): FakeSpawn {
  return vi.fn<SpawnFn>(() => {
    const child = new ChildProcess()
    queueMicrotask(() => {
      if ('error' in end) child.emit('error', end.error)
      else if ('signal' in end) child.emit('exit', null, end.signal)
      else child.emit('exit', end.code, null)
    })
    return child
  })
}

async function run(
  name: GuardName,
  args: string[],
  env: NodeJS.ProcessEnv,
  o: { spawn?: FakeSpawn; files?: Record<string, string> } = {}
): Promise<{ code: number; reports: string[]; spawn: FakeSpawn }> {
  const spawn = o.spawn ?? fakeSpawn()
  const files = o.files ?? { [`${SHIMS}\\gh.cmd`]: '@echo off', [GH]: '' }
  const reports: string[] = []
  const code = await runGuarded(name, OWN_DIR, args, {
    platform: 'windows',
    realHome: 'C:\\Users\\A',
    files: {
      isFile: async (path) => path in files,
      readText: async (path) => files[path] ?? ''
    },
    env: { PATH: `${SHIMS};C:\\tools`, ...env },
    spawn,
    report: (message) => reports.push(message)
  })
  return { code, reports, spawn }
}

const session = { MOLY_SESSION_ID: 's1', GH_TOKEN: 'token', MOLY_MERGE_POLICY: 'pr' }

it('a refusal never starts the program', async () => {
  const { code, reports, spawn } = await run('gh', ['pr', 'merge', '1'], session)
  expect(code).toBe(1)
  expect(reports).toEqual([
    "Moly: gh pr merge is blocked by this project's merge policy (pr). A human merges."
  ])
  expect(spawn).not.toHaveBeenCalled()
})

it('passes hostile arguments to the real program untouched, skipping the launchers folder', async () => {
  const hostile = ['pr', 'view', 'a b', '"q"', 'a&b', 'a|b', 'a^b', '100%', '%PATH%', '<x>']
  const { spawn } = await run('gh', hostile, session)
  expect(spawn).toHaveBeenCalledWith(GH, hostile, expect.objectContaining({ stdio: 'inherit' }))
})

it('runs an npm codex as node.exe + script, the added flags after app-server', async () => {
  const env = {
    MOLY_CODEX_EXECUTABLE: 'C:\\n\\node.exe',
    MOLY_CODEX_EXECUTABLE_ARGS: '["C:\\\\n\\\\codex.js"]',
    MOLY_CODEX_CREDENTIAL_DENY: '"C:/k"="deny"',
    CODEX_CONFIG: '{}',
    MOLY_CODEX_GIT_WRITES: '"C:/g"="write"'
  }
  const { spawn } = await run('codex-wrapper', ['app-server', 'x'], env)
  const flags = codexAppServerFlags(env, 'windows')
  expect(spawn).toHaveBeenCalledWith(
    'C:\\n\\node.exe',
    ['C:\\n\\codex.js', 'app-server', ...(Array.isArray(flags) ? flags : []), 'x'],
    expect.anything()
  )
  const childVariables = Object.keys(spawn.mock.calls[0]?.[2].env ?? {})
  for (const name of [
    'CODEX_CONFIG',
    'MOLY_CODEX_CREDENTIAL_DENY',
    'MOLY_CODEX_GIT_WRITES',
    'MOLY_CODEX_EXECUTABLE_ARGS'
  ])
    expect(childVariables).not.toContain(name)
})

it('childEnv restores the parked NODE_OPTIONS, drops the launcher variables and keeps session markers', () => {
  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '',
    MOLY_GUARD_DIR: 'C:\\Users\\A\\molylab\\shims\\',
    MOLY_GUARD_NODE_OPTIONS: '--max-old-space-size=64',
    MOLY_SESSION_ID: 's1',
    MOLY_MERGE_POLICY: 'pr',
    CODEX_CONFIG: '{}'
  }
  expect(childEnv(env, ['CODEX_CONFIG'])).toEqual({
    NODE_OPTIONS: '--max-old-space-size=64',
    MOLY_SESSION_ID: 's1',
    MOLY_MERGE_POLICY: 'pr'
  })
  expect(childEnv({ ...env, MOLY_GUARD_NODE_OPTIONS: undefined }, [])).not.toHaveProperty(
    'NODE_OPTIONS'
  )
})

it('a mixed-case session marker still counts as a session', async () => {
  const { code } = await run('claude', [], {
    Moly_Session_Id: 's1',
    CLAUDE_CONFIG_DIR: 'C:\\a',
    MOLY_CLAUDE_CONFIG_DIR: 'C:\\b'
  })
  expect(code).toBe(1)
})

it('compares the gh folder as Windows names it, and refuses another folder', async () => {
  const folders = { GH_CONFIG_DIR: 'C:\\Users\\A\\gh', MOLY_GH_CONFIG_DIR: 'c:/users/a/gh/' }
  expect((await run('gh', ['pr', 'view'], { ...session, ...folders })).code).toBe(0)
  const other = { ...folders, GH_CONFIG_DIR: 'C:\\Users\\A\\gh2' }
  expect((await run('gh', ['pr', 'view'], { ...session, ...other })).code).toBe(1)
})

it("returns the program's exit code and stops ignoring Ctrl-C afterwards", async () => {
  const listeners = process.listenerCount('SIGINT')
  expect((await run('gh', ['pr', 'view'], {}, { spawn: fakeSpawn({ code: 7 }) })).code).toBe(7)
  expect(process.listenerCount('SIGINT')).toBe(listeners)
})

it('a program that cannot start exits 1 and says why', async () => {
  const end = { error: new Error('spawn C:\\tools\\gh.exe EACCES') }
  const { code, reports } = await run('gh', [], {}, { spawn: fakeSpawn(end) })
  expect(code).toBe(1)
  expect(reports).toEqual(['Moly did not run this command: spawn C:\\tools\\gh.exe EACCES'])
})

it('a program a signal ended exits 128 + the signal number, as a shell reports it', async () => {
  const { code, reports } = await run('gh', [], {}, { spawn: fakeSpawn({ signal: 'SIGTERM' }) })
  expect(code).toBe(143)
  expect(reports).toEqual([])
})

it('refuses with 127 a real program that is a .cmd it will not run, or none at all', async () => {
  const cmd = await run('gh', [], {}, { files: { 'C:\\tools\\gh.cmd': '@echo off\r\ngh-real %*' } })
  expect(cmd.code).toBe(127)
  expect(cmd.reports[0]).toContain('C:\\tools\\gh.cmd is a script launcher Moly cannot run')
  const none = await run('gh', [], {}, { files: {} })
  expect(none).toMatchObject({ code: 127, reports: ['gh not found on PATH'] })
})
