import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requireGh } from '../../src/main/agents/adapters'
import type { CliCommand } from '../../src/main/agents/cli-command'
import {
  claudeStatus,
  codexStatus,
  ghAuthToken,
  ghStatus,
  renewClaudeSignIn
} from '../../src/main/accounts/cli'
import { startSignIn, type SignInRun } from '../../src/main/accounts/login'
import { cliName } from '../../src/main/accounts/sign-in'
import { groupAnswers, waitForProcessGone } from '../fixtures/process-state'
import { PROCESS_STATE_TIMEOUT_MS } from '../fixtures/timeouts'
import { FIXTURE_BIN, fakeCommand } from '../fixtures/fake-cli'
import { pathOf } from '../fixtures/platform'

const cliAt = (path: string): CliCommand => ({ command: path, args: [] })
const BIN = {
  claude: fakeCommand(FIXTURE_BIN, 'claude'),
  codex: fakeCommand(FIXTURE_BIN, 'codex'),
  grok: fakeCommand(FIXTURE_BIN, 'grok'),
  gh: fakeCommand(FIXTURE_BIN, 'gh')
}

interface LoggedCall {
  argv: string[]
  GROK_HOME?: string
  HOME?: string
  CLAUDE_CONFIG_DIR?: string
  CODEX_HOME?: string
  GH_CONFIG_DIR?: string
  GH_TOKEN?: string
}

let sandbox: string
let stubLog: string
let runs: SignInRun[] = []

async function calls(): Promise<LoggedCall[]> {
  const lines = (await readFile(stubLog, 'utf8')).trim().split('\n')
  return lines.map((line) => JSON.parse(line) as LoggedCall)
}

// The stubs are node scripts: PATH has to reach node.
function baseEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, PATH: pathOf(FIXTURE_BIN, process.env['PATH'] ?? ''), ...extra }
}

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'moly-login-'))
  stubLog = join(sandbox, 'stub.log')
  vi.stubEnv('STUB_LOG', stubLog)
})

afterEach(async () => {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(4000)
  vi.useRealTimers()
  await Promise.all(
    runs.map(async (run) => {
      await run.stop()
      await run.exit
    })
  )
  runs = []
  vi.unstubAllEnvs()
  vi.useRealTimers()
  await rm(sandbox, { recursive: true, force: true })
})

describe('account CLIs', () => {
  it('claudeStatus parses {"loggedIn":false} on exit 1', async () => {
    const dir = join(sandbox, 'claude-a')
    await mkdir(dir)

    expect(await claudeStatus(BIN.claude, dir, baseEnv())).toEqual({ loggedIn: false, email: null })
  })

  it('claudeStatus reads the email of a signed-in folder', async () => {
    const dir = join(sandbox, 'claude-a')
    await mkdir(dir)
    await writeFile(join(dir, '.stub-status.json'), '{"loggedIn":true,"email":"a@x.test"}')

    expect(await claudeStatus(BIN.claude, dir, baseEnv())).toEqual({
      loggedIn: true,
      email: 'a@x.test'
    })
  })

  it('claudeStatus runs without an inherited CLAUDE_CONFIG_DIR when configDir is null', async () => {
    const env = baseEnv({ CLAUDE_CONFIG_DIR: '/ambient', ANTHROPIC_API_KEY: 'tok-1' })

    await claudeStatus(BIN.claude, null, env)
    await claudeStatus(BIN.claude, '/accounts/claude/c1', env)

    const [withoutDir, withDir] = await calls()
    expect(withoutDir.argv).toEqual(['auth', 'status', '--json'])
    expect(withoutDir).not.toHaveProperty('CLAUDE_CONFIG_DIR')
    expect(withDir.CLAUDE_CONFIG_DIR).toBe('/accounts/claude/c1')
  })

  it('renewClaudeSignIn runs the local usage command in the account folder', async () => {
    await renewClaudeSignIn(BIN.claude, '/accounts/claude/c1', baseEnv())

    const [call] = await calls()
    expect(call.argv).toEqual(['-p', '/usage', '--setting-sources', '', '--no-session-persistence'])
    expect(call.CLAUDE_CONFIG_DIR).toBe('/accounts/claude/c1')
  })

  it('renewClaudeSignIn fails when the CLI exits with an error', async () => {
    await expect(
      renewClaudeSignIn(BIN.claude, null, baseEnv({ STUB_USAGE_EXIT: '1' }))
    ).rejects.toThrow('claude could not be run')
  })

  it('claudeStatus fails on a status it cannot read', async () => {
    const dir = join(sandbox, 'claude-a')
    await mkdir(dir)
    await writeFile(join(dir, '.stub-status.json'), 'not json')

    await expect(claudeStatus(BIN.claude, dir, baseEnv())).rejects.toThrow(
      'claude printed a status that could not be read'
    )
  })

  it('codexStatus is signed in only while the folder is', async () => {
    const dir = join(sandbox, 'codex-a')
    await mkdir(dir)
    expect(await codexStatus(BIN.codex, dir, 'mac', baseEnv())).toEqual({ loggedIn: false })

    await writeFile(join(dir, '.stub-logged-in'), '')

    expect(await codexStatus(BIN.codex, dir, 'mac', baseEnv())).toEqual({ loggedIn: true })
    expect((await calls()).every((call) => call.CODEX_HOME === dir)).toBe(true)
  })

  it('codexStatus on Windows reads the file store, macOS keeps its argv', async () => {
    await codexStatus(BIN.codex, '/accounts/c', 'mac', baseEnv())
    await codexStatus(BIN.codex, '/accounts/c', 'windows', baseEnv())
    expect((await calls()).map((call) => call.argv)).toEqual([
      ['login', 'status'],
      ['-c', 'cli_auth_credentials_store="file"', 'login', 'status']
    ])
  })

  it('ghStatus maps state "error" to ok false with gh\'s error text', async () => {
    const dir = join(sandbox, 'gh-a')
    await mkdir(dir)
    const hosts = (state: string, extra: object = {}): string =>
      JSON.stringify({
        hosts: {
          'github.com': [
            { state: 'success', active: false, host: 'github.com', login: 'other' },
            { state, active: true, host: 'github.com', login: 'octo', ...extra }
          ]
        }
      })
    await writeFile(
      join(dir, '.stub-hosts.json'),
      hosts('error', { error: 'The token in keyring is invalid' })
    )
    expect(await ghStatus(BIN.gh, dir, baseEnv())).toEqual({
      login: 'octo',
      ok: false,
      error: 'The token in keyring is invalid'
    })

    await writeFile(join(dir, '.stub-hosts.json'), hosts('success'))
    expect(await ghStatus(BIN.gh, dir, baseEnv())).toEqual({ login: 'octo', ok: true, error: null })
  })

  it('ghStatus is null for a folder with no github.com login', async () => {
    const dir = join(sandbox, 'gh-a')
    await mkdir(dir)

    expect(await ghStatus(BIN.gh, dir, baseEnv())).toBeNull()
  })

  it('ghAuthToken passes --user octo --hostname github.com and strips an ambient GH_TOKEN', async () => {
    vi.stubEnv('DISABLE_AUTOUPDATER', undefined)
    const dir = join(sandbox, 'gh-a')
    await mkdir(dir)
    await writeFile(join(dir, '.stub-token'), 'tok-1')

    const token = await ghAuthToken(BIN.gh, dir, 'octo', baseEnv({ GH_TOKEN: 'ambient-token' }))

    expect(token).toBe('tok-1')
    expect(await calls()).toEqual([
      {
        argv: ['auth', 'token', '--user', 'octo', '--hostname', 'github.com'],
        GH_CONFIG_DIR: dir,
        GH_PROMPT_DISABLED: '1'
      }
    ])
  })

  it('ghAuthToken is null when gh has no token for the login', async () => {
    const dir = join(sandbox, 'gh-a')
    await mkdir(dir)

    expect(await ghAuthToken(BIN.gh, dir, 'octo', baseEnv())).toBeNull()
  })

  it.each([
    ['claude', (signal: AbortSignal) => claudeStatus(BIN.claude, '/accounts/c', baseEnv(), signal)],
    [
      'codex',
      (signal: AbortSignal) => codexStatus(BIN.codex, '/accounts/c', 'mac', baseEnv(), signal)
    ],
    ['gh', (signal: AbortSignal) => ghStatus(BIN.gh, '/accounts/c', baseEnv(), signal)]
  ])('%s status rejects when its signal is already aborted', async (_bin, status) => {
    const controller = new AbortController()
    controller.abort()

    await expect(status(controller.signal)).rejects.toThrow()
  })

  it('a CLI that cannot run is an error, not a signed-out account', async () => {
    await expect(
      codexStatus(cliAt(join(sandbox, 'missing')), null, 'mac', baseEnv())
    ).rejects.toThrow('codex could not be run')
  })
})

describe('requireGh', () => {
  const pathValue = (): string => pathOf(FIXTURE_BIN, process.env['PATH'] ?? '')

  it('rejects a stub printing 2.30.0 with "gh 2.40.0 or newer is required"', async () => {
    vi.stubEnv('STUB_GH_VERSION', '2.30.0')

    await expect(requireGh(pathValue())).rejects.toThrow('gh 2.40.0 or newer is required')
  })

  it('returns the executable when gh is new enough', async () => {
    await expect(requireGh(pathValue())).resolves.toEqual(BIN.gh)
  })

  it('rejects naming the folders it looked in when there is no gh', async () => {
    await expect(requireGh(sandbox)).rejects.toThrow(`gh not found. Moly looked in: ${sandbox}`)
  })
})

function start(
  kind: 'github' | 'claude' | 'codex' | 'grok',
  extra: NodeJS.ProcessEnv = {},
  bin?: CliCommand
): SignInRun {
  const run = startSignIn(
    kind,
    bin ?? BIN[cliName(kind)],
    sandbox,
    baseEnv({ STUB_LOG: stubLog, ...extra })
  )
  runs.push(run)
  return run
}
describe('startSignIn', () => {
  it.each(['github', 'claude', 'codex'] as const)(
    'reads %s from its page stream, including split lines',
    async (kind) => {
      const run = start(kind, { STUB_LOGIN_INTERLEAVE: '1' })
      expect(await run.page).toMatchObject({
        code: kind === 'github' ? 'ABCD-1234' : null,
        url: expect.stringMatching(/^https:/)
      })
    }
  )
  it.each(['stdout', 'stderr'])('reads the Grok page from %s', async (stream) => {
    const run = start('grok', { STUB_LOGIN_STREAM: stream })
    expect(await run.page).toEqual({
      code: null,
      url: 'https://auth.x.ai/oauth2/authorize?state=fake&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Fcallback'
    })
    expect(await run.exit).toMatchObject({ code: 0 })
    expect(await calls()).toEqual([
      { argv: ['login', '--oauth'], GROK_HOME: sandbox, HOME: sandbox }
    ])
  })
  it('isolates gh config and removes ambient authentication without writing global config', async () => {
    const global = join(sandbox, '.gitconfig')
    await writeFile(global, 'untouched')
    const run = start('github', {
      GH_TOKEN: 'fake',
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'fake',
      CODEX_ACCESS_TOKEN: 'fake',
      GIT_CONFIG_GLOBAL: global
    })
    await run.page
    expect(await calls()).toEqual([
      expect.objectContaining({
        GH_CONFIG_DIR: sandbox,
        GIT_CONFIG_GLOBAL: join(sandbox, 'login.gitconfig'),
        GH_PROMPT_DISABLED: '1'
      })
    ])
    expect(JSON.stringify(await calls())).not.toContain('fake')
    expect(await readFile(global, 'utf8')).toBe('untouched')
    await expect(readFile(join(sandbox, 'login.gitconfig'))).rejects.toThrow()
  })
  it('writes Claude fallback to stdin and retains exit status and final output', async () => {
    const run = start('claude')
    await run.page
    await run.writeLine('ok#state\n')
    expect(await run.exit).toMatchObject({
      code: 0,
      signal: null,
      tails: { stdout: expect.stringContaining('Login successful.') }
    })
    expect(await readFile(join(sandbox, '.stub-status.json'), 'utf8')).toContain('"loggedIn":true')
  })
  it('rejects absent or closed stdin with a safe message', async () => {
    const run = start('github')
    await run.page
    await expect(run.writeLine('fake')).rejects.toThrow('Could not pass the code to gh')
    const claude = start('claude', { STUB_LOGIN_CLOSE_STDIN: '1' })
    await claude.page
    await expect(claude.writeLine('x'.repeat(1000000))).rejects.toThrow(
      'Could not pass the code to claude'
    )
  })
  it('ends without a page and keeps the last stderr line', async () => {
    const run = start('codex', { STUB_LOGIN_OUTPUT: 'unreadable', STUB_LOGIN_EXIT: '7' })
    expect(await run.page).toBeNull()
    expect(await run.exit).toMatchObject({
      code: 7,
      signal: null,
      tails: { stderr: expect.stringContaining('Last error line') }
    })
  })
  it('rejects launch failure and resolves exit', async () => {
    const run = start('github', {}, cliAt(join(sandbox, 'missing')))
    await expect(run.page).rejects.toThrow('Could not start gh')
    expect(await run.exit).toMatchObject({ code: expect.any(Number) })
  })
  it('fails an unreadable prompt after 30 seconds', async () => {
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    const run = start('codex', { STUB_LOGIN_OUTPUT: 'unreadable' })
    const rejected = expect(run.page).rejects.toThrow(
      'Moly could not read the sign-in from codex. Try again.'
    )
    await vi.advanceTimersByTimeAsync(30000)
    await rejected
  })
  it('rejects unexpected hosts and stops itself', async () => {
    const run = start('claude', {
      STUB_LOGIN_OUTPUT: "If the browser didn't open, visit: http://claude.com/a\n"
    })
    await expect(run.page).rejects.toThrow('Unexpected sign-in address')
    await run.exit
  })
})

it('stops the entire process group when members ignore SIGTERM', async () => {
  const run = start('codex', { STUB_LOGIN_IGNORE_TERM: '1', STUB_LOGIN_CHILD: '1' })
  await run.page
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  expect(run.pid).toBeDefined()
  const stopped = run.stop()
  let groupAtStop: boolean | undefined
  void stopped.then(() => {
    groupAtStop = groupAnswers(Number(run.pid))
  })
  await vi.advanceTimersByTimeAsync(2000)
  const ended = await run.exit
  await vi.waitFor(() => expect(groupAtStop).toBeDefined(), { timeout: PROCESS_STATE_TIMEOUT_MS })
  expect(groupAtStop).toBe(false)
  await stopped
  const pid = /child:(\d+)/.exec(ended.tails.stdout)?.[1]
  expect(pid).toBeDefined()
  await waitForProcessGone(Number(pid))
  expect(vi.getTimerCount()).toBe(0)
})
it('reaps a descendant holding the pipes after the CLI exits naturally', async () => {
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  const run = start('codex', { STUB_LOGIN_CHILD: '1', STUB_LOGIN_EXIT: '0' })
  await run.page
  // Wait for the leader's exit notification before advancing the group's grace period.
  await new Promise<void>((resolve) => {
    const original = process.kill.bind(process)
    const spy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      const result = original(pid, signal)
      if (signal === 'SIGTERM') {
        spy.mockRestore()
        resolve()
      }
      return result
    })
  })
  await vi.advanceTimersByTimeAsync(2000)
  const ended = await run.exit
  expect(run.pid).toBeDefined()
  const stopped = run.stop()
  let groupAtStop: boolean | undefined
  void stopped.then(() => {
    groupAtStop = groupAnswers(Number(run.pid))
  })
  await vi.waitFor(() => expect(groupAtStop).toBeDefined(), { timeout: PROCESS_STATE_TIMEOUT_MS })
  expect(groupAtStop).toBe(false)
  await stopped
  expect(ended.code).toBe(0)
  expect(ended.tails.stderr).toContain('Last error line')
  const pid = /child:(\d+)/.exec(ended.tails.stdout)?.[1]
  expect(pid).toBeDefined()
  await waitForProcessGone(Number(pid))
})

it('bounds each output tail to 64 KiB even for multibyte text', async () => {
  const run = start('claude', { STUB_LOGIN_OUTPUT: 'é'.repeat(35000), STUB_LOGIN_EXIT: '1' })
  await run.page
  const ended = await run.exit
  expect(Buffer.byteLength(ended.tails.stdout)).toBeLessThanOrEqual(64 * 1024)
  expect(ended.tails.stdout).not.toContain('\ufffd')
})
