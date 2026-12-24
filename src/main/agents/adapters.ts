import type { PermissionOption, SessionUpdate } from '@agentclientprotocol/sdk'
import { runFile } from '../process/spawn'
import { createRequire } from 'node:module'
import { type AgentKind, type PermissionPolicy } from '../../shared/types'
import { t } from '../../renderer/src/strings/t'
import type { Platform } from '../../shared/platform'
import { cleanAmbientEnv } from '../env-hygiene'
import { normaliseEnvNames } from '../env/env-names'
import { platform } from '../platform'
import { paths } from '../paths'
import { cliArgv, type CliCommand } from './cli-command'
import { codexCredentialDeny } from './codex-deny'
import { compareVersions } from '../../shared/cli-versions'
import { windowsCredentialPlaces } from '../accounts/windows-credentials'
import { cliSearchFolders, diskFiles, findCli, type FindCliDeps } from './find-cli'
import { findGitBash, type GitBash } from '../git-bash'
import { resolveShellEnv } from './shell-path'

export const MODE_FOR_POLICY: Record<AgentKind, Record<PermissionPolicy, string> | null> = {
  claude: {
    ask: 'default',
    'accept-edits': 'acceptEdits',
    'approve-for-me': 'auto',
    full: 'bypassPermissions'
  },
  codex: {
    ask: 'read-only',
    'accept-edits': 'workspace-write',
    'approve-for-me': 'agent',
    // Defined by src/main/guards/codex-flags.ts: Codex's own Full access has no sandbox.
    full: 'permission-profile:moly-full-access'
  },
  grok: null
}

export const ADAPTER_BIN = {
  claude: '@agentclientprotocol/claude-agent-acp/dist/index.js',
  codex: '@agentclientprotocol/codex-acp/dist/index.js'
}

// Claude and Codex speak ACP through an adapter package that is handed the CLI; Grok's CLI is
// itself the ACP agent.
type AgentStart =
  | {
      via: 'adapter'
      bin: string
      executableEnv: (cli: CliCommand) => Record<string, string>
      env?: () => Record<string, string>
    }
  | { via: 'cli'; args: string[] }

interface Adapter {
  minimumVersion: string
  start: AgentStart
}

const ADAPTERS: Record<AgentKind, Adapter> = {
  claude: {
    minimumVersion: '2.1.319',
    start: {
      via: 'adapter',
      bin: ADAPTER_BIN.claude,
      // The adapter starts a .js path with its own Node, so an npm install hands over the script.
      executableEnv: (cli) => ({ CLAUDE_CODE_EXECUTABLE: cli.args[0] ?? cli.command })
    }
  },
  codex: {
    minimumVersion: '0.165.0',
    start: {
      via: 'adapter',
      bin: ADAPTER_BIN.codex,
      // The Codex wrapper launcher runs the real codex named by MOLY_CODEX_EXECUTABLE, after the JSON
      // argument list in MOLY_CODEX_EXECUTABLE_ARGS when there is one (only on Windows).
      executableEnv: (cli) => ({
        MOLY_CODEX_EXECUTABLE: cli.command,
        ...(cli.args.length > 0 ? { MOLY_CODEX_EXECUTABLE_ARGS: JSON.stringify(cli.args) } : {})
      }),
      env: () => ({
        CODEX_PATH: paths.codexWrapper(),
        // The real home's, as a strict space moves HOME but not the user's keychains.
        MOLY_CODEX_CREDENTIAL_DENY: codexCredentialDeny(
          platform === 'windows'
            ? {
                platform: 'windows',
                ...windowsCredentialPlaces(
                  normaliseEnvNames(process.env, platform),
                  paths.secretsVault()
                )
              }
            : { platform: 'mac', realHome: paths.realHome() }
        )
      })
    }
  },
  grok: { minimumVersion: '1.0.77', start: { via: 'cli', args: ['agent', 'stdio'] } }
}

export function minimumVersion(kind: AgentKind): string {
  return ADAPTERS[kind].minimumVersion
}

const VERSION_TIMEOUT_MS = 10_000
// `gh auth token --user` arrived in 2.40.0.
const GH_MINIMUM_VERSION = '2.40.0'
// Electron runs the adapter as Node only while ELECTRON_RUN_AS_NODE is set, but the adapter hands
// its env to the CLI and every tool command, where the variable would turn any Electron app the
// agent starts into plain Node. The adapter drops it before its own code loads.
const DROP_RUN_AS_NODE = '--import=data:text/javascript,delete process.env.ELECTRON_RUN_AS_NODE'

const require = createRequire(__filename)

export interface AdapterCommand {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export function resolvePackageBin(pkg: string): string {
  return require.resolve(pkg)
}

/** The test override that swaps in the fake agent: a JSON array, program first. Null when unset or blank.
 *  Anything else throws rather than start the wrong program. */
export function agentCommandOverride(
  raw: string | undefined
): { command: string; args: string[] } | null {
  if (!raw?.trim()) return null
  const invalid = new Error(t('errors.agentCommandOverride'))
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw invalid
  }
  if (!Array.isArray(parsed) || !parsed.every((part): part is string => typeof part === 'string'))
    throw invalid
  const [command, ...args] = parsed
  if (!command) throw invalid
  return { command, args }
}

export async function adapterCommand(
  kind: AgentKind,
  pathValue: string,
  nodeRunner: string,
  baseEnv?: NodeJS.ProcessEnv
): Promise<AdapterCommand> {
  const env = agentEnv(baseEnv ?? cleanAmbientEnv(await resolveShellEnv()), pathValue)

  const override = agentCommandOverride(process.env['MOLY_AGENT_COMMAND'])
  if (override) return { ...override, env }

  const { minimumVersion: minimum, start } = ADAPTERS[kind]
  const cli = await requireCli(kind, pathValue)
  assertMinimumVersion(kind, await readCliVersion(kind, cli, env), minimum)
  if (start.via === 'cli') {
    const [command, args] = cliArgv(cli, start.args)
    return { command, args, env }
  }
  return {
    command: nodeRunner,
    args: [DROP_RUN_AS_NODE, resolvePackageBin(start.bin)],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1', ...start.executableEnv(cli), ...start.env?.() }
  }
}

/** How Moly looks a CLI up in the app: its own env and home, never its shims folder. */
function appFindCliDeps(): FindCliDeps {
  return {
    platform,
    env: normaliseEnvNames(process.env, platform),
    realHome: paths.realHome(),
    skipFolder: paths.shimsDir(),
    ...diskFiles
  }
}

export function findGitBashOnPath(pathValue: string): Promise<GitBash | null> {
  return findGitBash(pathValue, appFindCliDeps())
}

export function findCliOnPath(bin: string, pathValue: string): Promise<CliCommand | null> {
  return findCli(bin, pathValue, appFindCliDeps())
}

/** Every folder Moly looks for a CLI in, in its order. */
export function cliFolders(pathValue: string): string[] {
  return cliSearchFolders(pathValue, appFindCliDeps())
}

export async function requireCli(bin: string, pathValue: string): Promise<CliCommand> {
  const cli = await findCliOnPath(bin, pathValue)
  if (cli !== null) return cli
  const folders = cliFolders(pathValue)
  throw new Error(
    folders.length
      ? t('errors.notFoundInFolders', { bin, folders: folders.join('; ') })
      : t('errors.notFoundOnPath', { bin })
  )
}

// A stray key, token or endpoint would override the subscription login the CLIs are signed in with.
// PATH replaces baseEnv's: a caller that needs more entries puts them in pathValue.
export function agentEnv(
  baseEnv: NodeJS.ProcessEnv,
  pathValue: string,
  on: Platform = platform
): NodeJS.ProcessEnv {
  const kept = Object.entries(normaliseEnvNames(baseEnv, on)).filter(
    ([name]) => !name.startsWith('ANTHROPIC_') && name !== 'CLAUDE_CODE_OAUTH_TOKEN'
  )
  return { ...Object.fromEntries(kept), DISABLE_AUTOUPDATER: '1', PATH: pathValue }
}

function assertMinimumVersion(bin: string, version: string, minimum: string): void {
  if (compareVersions(version, minimum) < 0) {
    throw new Error(t('errors.cliTooOld', { bin, minimum }))
  }
}

export async function requireGh(pathValue: string): Promise<CliCommand> {
  const gh = await requireCli('gh', pathValue)
  const env = cleanAmbientEnv({ ...process.env, PATH: pathValue })
  assertMinimumVersion('gh', await readCliVersion('gh', gh, env), GH_MINIMUM_VERSION)
  return gh
}

/** Every CLI Moly looks up on PATH and reads a version from. */
export type CliName = AgentKind | 'gh' | 'git'

// The one reader of an installed CLI's version, for the minimum check and the pin.
export async function readCliVersion(
  bin: CliName,
  cli: CliCommand,
  env: NodeJS.ProcessEnv
): Promise<string> {
  const unreadable = t('errors.cliVersionFailed', { bin })
  try {
    const { stdout } = await runFile(...cliArgv(cli, ['--version']), {
      env,
      timeout: VERSION_TIMEOUT_MS
    })
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0]
    if (version) return version
  } catch (error) {
    throw new Error(unreadable, { cause: error })
  }
  throw new Error(unreadable)
}

export const POLICY_FALLBACK: Partial<Record<PermissionPolicy, PermissionPolicy>> = {
  'approve-for-me': 'accept-edits'
}
export const CLAUDE_PLAN_MODE = 'plan'
export const CLAUDE_AUTO_FALLBACK_LINE =
  '**Auto mode unavailable:** the selected model does not support Auto mode; using Accept edits instead.'

export function fallbackOf(
  agent: AgentKind,
  policy: PermissionPolicy
): PermissionPolicy | undefined {
  return agent === 'claude' || agent === 'grok' ? POLICY_FALLBACK[policy] : undefined
}

export function confirmPolicy(
  agent: AgentKind,
  chosen: PermissionPolicy,
  requested: PermissionPolicy,
  reported: string | null
): PermissionPolicy | null {
  if (reported === MODE_FOR_POLICY[agent]?.[requested]) return requested
  const fallback = fallbackOf(agent, chosen)
  if (requested === chosen && fallback && reported === MODE_FOR_POLICY[agent]?.[fallback])
    return fallback
  return null
}

export function isAutoFallbackLine(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === 'agent_message_chunk' &&
    update.content.type === 'text' &&
    update.content.text === CLAUDE_AUTO_FALLBACK_LINE
  )
}

export const CLAUDE_PLAN_EXIT_ALLOW = 'exit-plan-default'

export function narrowPlanExit(options: PermissionOption[]): PermissionOption[] {
  if (!options.some(({ optionId }) => optionId.startsWith('exit-plan-'))) return options
  return options.filter(
    ({ optionId }) => optionId === CLAUDE_PLAN_EXIT_ALLOW || optionId === 'reject'
  )
}
