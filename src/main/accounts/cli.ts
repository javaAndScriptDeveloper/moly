import { runFile } from '../process/spawn'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { t } from '../../renderer/src/strings/t'
import { cliArgv, type CliCommand } from '../agents/cli-command'
import { cleanAmbientEnv } from '../env-hygiene'
import { unlessCode } from '../errno'
import { isRecord } from '../../shared/record'
import type { Platform } from '../../shared/platform'
import { codexAuthStoreArgs } from '../codex/auth-store'

const CLI_TIMEOUT_MS = 15_000
const GITHUB_HOST = 'github.com'

interface CliRun {
  code: number
  stdout: string
}

// A non-zero exit is a result: the status commands report "signed out" through it. A CLI that did
// not start or did not finish is an error.
async function runCli(
  bin: 'claude' | 'codex' | 'gh',
  cli: CliCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<CliRun> {
  try {
    const { stdout } = await runFile(...cliArgv(cli, args), {
      env,
      timeout: CLI_TIMEOUT_MS,
      signal
    })
    return { code: 0, stdout }
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'number') {
      return { code: error.code, stdout: 'stdout' in error ? String(error.stdout) : '' }
    }
    const timedOut = error instanceof Error && 'killed' in error && error.killed === true
    const message = t(timedOut ? 'errors.cliTimedOut' : 'errors.cliRunFailed', { bin })
    throw new Error(message, { cause: error })
  }
}

function parseStatus(bin: string, stdout: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stdout)
    if (isRecord(parsed)) return parsed
  } catch {
    // Reported below with the other unreadable shapes.
  }
  throw new Error(t('errors.cliStatusUnreadable', { bin }))
}

function cliEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  folder: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  return { ...cleanAmbientEnv(baseEnv ?? process.env), ...folder }
}

function ghEnv(ghConfigDir: string, baseEnv: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  return cliEnv(baseEnv, { GH_CONFIG_DIR: ghConfigDir, GH_PROMPT_DISABLED: '1' })
}

// configDir null is the default login: the CLI runs with no CLAUDE_CONFIG_DIR at all.
function claudeEnv(
  configDir: string | null,
  baseEnv: NodeJS.ProcessEnv | undefined
): NodeJS.ProcessEnv {
  return cliEnv(baseEnv, configDir === null ? {} : { CLAUDE_CONFIG_DIR: configDir })
}

export async function claudeStatus(
  cli: CliCommand,
  configDir: string | null,
  baseEnv?: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<{ loggedIn: boolean; email: string | null }> {
  const env = claudeEnv(configDir, baseEnv)
  const status = parseStatus(
    'claude',
    (await runCli('claude', cli, ['auth', 'status', '--json'], env, signal)).stdout
  )
  if (typeof status['loggedIn'] !== 'boolean') {
    throw new Error(t('errors.cliStatusUnreadable', { bin: 'claude' }))
  }
  const email = status['email']
  return { loggedIn: status['loggedIn'], email: typeof email === 'string' ? email : null }
}

// The CLI answers `/usage` itself, with no model call, and on the way renews an expired access token
// and writes the renewed sign-in back to where Moly reads it. `auth status` renews nothing.
export async function renewClaudeSignIn(
  cli: CliCommand,
  configDir: string | null,
  baseEnv?: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<void> {
  const args = ['-p', '/usage', '--setting-sources', '', '--no-session-persistence']
  const { code } = await runCli('claude', cli, args, claudeEnv(configDir, baseEnv), signal)
  if (code !== 0) throw new Error(t('errors.cliRunFailed', { bin: 'claude' }))
}

export async function codexStatus(
  cli: CliCommand,
  codexHome: string | null,
  platform: Platform,
  baseEnv?: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<{ loggedIn: boolean }> {
  const env = cliEnv(baseEnv, codexHome === null ? {} : { CODEX_HOME: codexHome })
  const args = [...codexAuthStoreArgs(platform), 'login', 'status']
  return { loggedIn: (await runCli('codex', cli, args, env, signal)).code === 0 }
}

// stat only: auth.json holds the login and Moly Lab never reads it.
export async function grokStatus(grokHome: string): Promise<{ loggedIn: boolean }> {
  const stats = await unlessCode('ENOENT', null, stat(join(grokHome, 'auth.json')))
  return { loggedIn: stats !== null && stats.isFile() && stats.size > 0 }
}

export async function ghStatus(
  cli: CliCommand,
  ghConfigDir: string,
  baseEnv?: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<{ login: string; ok: boolean; error: string | null } | null> {
  const { stdout } = await runCli(
    'gh',
    cli,
    ['auth', 'status', '--json', 'hosts'],
    ghEnv(ghConfigDir, baseEnv),
    signal
  )
  const hosts = parseStatus('gh', stdout)['hosts']
  const entries = isRecord(hosts) ? hosts[GITHUB_HOST] : undefined
  const active = Array.isArray(entries)
    ? entries.find((entry) => isRecord(entry) && entry['active'] === true)
    : undefined
  if (!isRecord(active) || typeof active['login'] !== 'string') return null
  const error = active['error']
  return {
    login: active['login'],
    ok: active['state'] === 'success',
    error: typeof error === 'string' ? error : null
  }
}

export async function ghAuthToken(
  cli: CliCommand,
  ghConfigDir: string,
  login: string,
  baseEnv?: NodeJS.ProcessEnv
): Promise<string | null> {
  const args = ['auth', 'token', '--user', login, '--hostname', GITHUB_HOST]
  const { code, stdout } = await runCli('gh', cli, args, ghEnv(ghConfigDir, baseEnv))
  const token = stdout.trim()
  return code === 0 && token ? token : null
}

const starArgs = (method: 'GET' | 'PUT', repo: string): string[] => [
  'api',
  '--include',
  '--hostname',
  GITHUB_HOST,
  '--method',
  method,
  `user/starred/${repo}`
]

// GitHub answers 204 for a starred repository and 404 for one that is not; null is any other answer.
export async function ghHasStarred(
  cli: CliCommand,
  ghConfigDir: string,
  repo: string,
  baseEnv?: NodeJS.ProcessEnv
): Promise<boolean | null> {
  const { stdout } = await runCli('gh', cli, starArgs('GET', repo), ghEnv(ghConfigDir, baseEnv))
  const status = /^HTTP\/\S+ (\d{3})/.exec(stdout)?.[1]
  if (status === '204') return true
  return status === '404' ? false : null
}

export async function ghStar(
  cli: CliCommand,
  ghConfigDir: string,
  repo: string,
  baseEnv?: NodeJS.ProcessEnv
): Promise<boolean> {
  return (await runCli('gh', cli, starArgs('PUT', repo), ghEnv(ghConfigDir, baseEnv))).code === 0
}
