import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { parse as parseToml } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewTokens } from '../../src/main/preview/cdp/preview-tokens'
import {
  buildSessionLaunch,
  launchKey,
  prepareSessionLaunch,
  type LaunchDeps,
  type SessionLaunch
} from '../../src/main/launch'
import { isolationDenyRules, type IsolationPlaces } from '../../src/main/accounts/isolation'
import type { Platform } from '../../src/shared/platform'
import { homeEnv, homeFolders } from '../../src/main/env/home-env'
import { startOptions } from '../../src/main/process/spawn-options'
import { claudeDenyRules } from '../../src/main/finish/merge-policy'
import { orchestratorRules, plannerRules } from '../../src/main/orchestrator/flow'
import { resolveIdentity } from '../../src/shared/overrides'
import { defaultState } from '../../src/main/store'
import type { AgentKind, AiAccount, AppState, McpServerConfig } from '../../src/shared/types'
import { fixtureGitEnv, gitConfigEntries, runGit } from '../fixtures/git'
import { sessionOf, taskOf } from '../fixtures/session'
import { AGENT_GROUP_MARKER } from '../../src/main/agents/process-snapshot'
import { workItem } from '../fixtures/work-item'
import { withProjectMcpServers, withSpaceMcpServers } from '../fixtures/mcp'
import { linearServer, assignLinear } from '../fixtures/linear-server'
import { fakeMolylabMcp } from '../fixtures/molylab-mcp'
import { SHELL_TEST_TIMEOUT_MS } from '../fixtures/timeouts'
import { recordWindowsFolders } from '../fixtures/windows-folders'
import { t } from '../../src/renderer/src/strings/t'
import { onMac, pathOf, systemPath } from '../fixtures/platform'
import { OUTSIDE_APPS_TOKEN_ENV } from '../../src/shared/outside-apps'
import { ASYNC_COMPACT_THRESHOLD_PERCENT } from '../../src/main/codex/async-compaction'

vi.mock('electron', () => ({ app: { getPath: () => '/app/data' } }))
const system = vi.hoisted(() => ({ platform: 'mac' as Platform }))
vi.mock('../../src/main/platform', () => ({
  get platform() {
    return system.platform
  }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdir: vi.fn(actual.mkdir) }
})

const GITHUB_TOKEN_NAMES = [
  'GITHUB_PERSONAL_ACCESS_TOKEN',
  'GITHUB_PAT',
  'GH_PAT',
  'GITHUB_OAUTH_TOKEN',
  'HOMEBREW_GITHUB_API_TOKEN',
  'GITHUB_API_TOKEN'
]

const AT = '2026-11-09T12:00:00.000Z'
const LINEAR_REF = 'molylab:mcp:space:linear'
const SENTRY_REF = 'molylab:mcp:space:sentry'
const FILES_REF = 'molylab:mcp:space:files'
const BACKGROUND_COMPACTION = {
  async_compaction: {
    enabled: true,
    model_async_compact_threshold_percent: ASYNC_COMPACT_THRESHOLD_PERCENT
  }
}

let sandbox: string

function launchState(agent: AgentKind = 'claude', configDir: string | null = null): AppState {
  const state = defaultState()
  state.projects.push({
    id: 'project',
    spaceId: state.spaces[0].id,
    name: 'Repo',
    slug: 'repo',
    repoPath: '/repo',
    secrets: [],
    overrides: {}
  })
  state.tasks.push(taskOf('t1'))
  state.sessions.push(
    sessionOf('s1', { taskId: 't1', agent, accountId: configDir === null ? null : 'a1' })
  )
  if (configDir !== null) {
    state.aiAccounts.push({
      id: 'a1',
      vendor: agent,
      label: 'Work',
      configDir,
      email: 'w@x.test',
      createdAt: AT
    })
  }
  return state
}

function codexAccount(id: string): AiAccount {
  return { id, vendor: 'codex', configDir: `/${id}`, label: id, email: null, createdAt: AT }
}

function httpServer(name: string, ref: string, headerName?: string): McpServerConfig {
  return {
    id: name,
    name,
    transport: 'http',
    url: `https://mcp.${name}.test/mcp`,
    headerSecretRef: ref,
    ...(headerName && { headerName })
  }
}

function keychain(items: Record<string, string>): LaunchDeps['readSecret'] {
  return async (service, account) => items[`${service}|${account}`] ?? null
}

// No real I/O: each test replaces only the dependency it pins.
function fakeDeps(patch: Partial<LaunchDeps> = {}): Partial<LaunchDeps> {
  return {
    baseEnv: { PATH: systemPath() },
    gh: async () => ({ command: '/bin/gh', args: [] }),
    readSecret: keychain({}),
    ghToken: async () => 'tok-gh',
    readAccountConfig: async () => ({ file: '/cfg/.claude.json', names: [] }),
    claudePrecomputeAllowed: async () => true,
    hasRemote: async () => true,
    repoBaseRef: async () => 'refs/heads/main',
    exists: () => true,
    provision: async () => {},
    shareHistory: async () => ({ conflicts: [] }),
    historyLinked: async () => true,
    accountInUse: () => false,
    worktreeGitDirs: async () => null,
    writeSandboxProfile: async () => {},
    ...patch
  }
}

const WINDOWS_HOME = 'C:\\Users\\Test User'
const WINDOWS_PLACES: IsolationPlaces = {
  platform: 'windows',
  home: WINDOWS_HOME,
  xdgConfigHome: undefined,
  appData: `${WINDOWS_HOME}\\AppData\\Roaming`,
  localAppData: `${WINDOWS_HOME}\\AppData\\Local`,
  secretsVault: `${WINDOWS_HOME}\\AppData\\Roaming\\Moly Lab\\secrets.vault.json`
}

function windowsDeps(): Partial<LaunchDeps> {
  return fakeDeps({ platform: 'windows', isolation: () => WINDOWS_PLACES })
}

async function launch(state: AppState, deps = fakeDeps()): Promise<SessionLaunch> {
  return buildSessionLaunch(state, 's1', await prepareSessionLaunch(state, 's1', deps))
}

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'moly-launch-'))
})

afterEach(async () => {
  system.platform = 'mac'
  vi.unstubAllEnvs()
  await rm(sandbox, { recursive: true, force: true })
})

describe('session env', () => {
  it.each(['claude', 'codex', 'grok'] as const)(
    'a %s launch strips login-shell GitHub token aliases',
    async (agent) => {
      vi.stubEnv('MOLY_HOME', join(sandbox, 'molylab'))
      vi.stubEnv('MOLY_REAL_HOME', join(sandbox, 'real'))
      await mkdir(join(sandbox, 'real'))
      const state = launchState(agent, join(sandbox, 'account'))
      const { env } = await launch(
        state,
        fakeDeps({
          baseEnv: {
            PATH: systemPath(),
            ...Object.fromEntries(GITHUB_TOKEN_NAMES.map((name) => [name, 'fake']))
          }
        })
      )

      for (const name of GITHUB_TOKEN_NAMES) expect(env).not.toHaveProperty(name)
    }
  )

  it('a claude session with an account sets CLAUDE_CONFIG_DIR to the stored configDir verbatim and leaves CODEX_HOME unset', async () => {
    // NFD on purpose: any normalization or re-resolution would change it.
    const configDir = '/accounts/claude/Café'
    const deps = fakeDeps({ baseEnv: { PATH: systemPath(), CODEX_HOME: '/ambient/codex' } })

    const { env, identity } = await launch(launchState('claude', configDir), deps)

    expect(env['CLAUDE_CONFIG_DIR']).toBe(configDir)
    expect(env).not.toHaveProperty('CODEX_HOME')
    expect(identity.ai).toEqual({
      vendor: 'claude',
      accountId: 'a1',
      label: 'Work',
      email: 'w@x.test'
    })
  })

  it('ambient auth env never reaches the session and git uses the space identity', async () => {
    const repo = join(sandbox, 'repo')
    await mkdir(repo)
    await runGit(fixtureGitEnv(sandbox), repo, 'init', '--quiet')
    for (const [key, value] of [
      ['user.name', 'Repo'],
      ['user.email', 'repo@x.test'],
      ['author.email', 'personal@x.test'],
      ['committer.email', 'personal@x.test'],
      ['author.name', 'Repo Author']
    ]) {
      await runGit(fixtureGitEnv(sandbox), repo, 'config', key, value)
    }
    const state = launchState('claude')
    state.tasks[0].worktreePath = repo
    state.spaces[0].identity.commitEmail = 'space@x.test'
    const ambient = {
      CLAUDE_CONFIG_DIR: '/ambient/claude',
      GH_TOKEN: 'ambient',
      GIT_AUTHOR_EMAIL: 'ambient@x.test',
      GIT_SSH_COMMAND: 'ssh -i /other',
      OPENAI_API_KEY: 'sk-ambient'
    }
    const deps = fakeDeps({ baseEnv: { ...fixtureGitEnv(sandbox), ...ambient } })

    const { env, identity } = await launch(state, deps)

    for (const key of Object.keys(ambient)) expect(env).not.toHaveProperty(key)
    expect(await runGit(env, repo, 'var', 'GIT_AUTHOR_IDENT')).toContain(
      'Repo Author <space@x.test>'
    )
    expect(await runGit(env, repo, 'var', 'GIT_COMMITTER_IDENT')).toContain('<space@x.test>')
    expect(identity.ai.label).toBe('Default login')
  })
})

describe('prepareSessionLaunch', () => {
  it('provisions the account folder only when no live process uses the account', async () => {
    const state = launchState('claude', '/accounts/claude/a1')
    const provisioned: string[] = []
    const deps = (inUse: boolean): Partial<LaunchDeps> =>
      fakeDeps({
        accountInUse: (key) => inUse && key === 'a1',
        provision: async (account) => {
          provisioned.push(account.id)
        }
      })

    await prepareSessionLaunch(state, 's1', deps(true))
    expect(provisioned).toEqual([])
    await prepareSessionLaunch(state, 's1', deps(false))
    expect(provisioned).toEqual(['a1'])
  })

  it('a missing account folder throws and is not created', async () => {
    const configDir = join(sandbox, 'accounts', 'claude', 'a1')
    const provision = vi.fn(async () => {})

    await expect(
      launch(launchState('claude', configDir), fakeDeps({ exists: existsSync, provision }))
    ).rejects.toThrow(`Account folder is missing: ${configDir}. Sign in again from Accounts.`)
    expect(existsSync(configDir)).toBe(false)
    expect(provision).not.toHaveBeenCalled()
  })

  it('a removed account or one of another vendor throws', async () => {
    const removed = launchState('claude', '/accounts/claude/a1')
    removed.aiAccounts = []
    const otherVendor = launchState('claude', '/accounts/claude/a1')
    otherVendor.aiAccounts[0].vendor = 'codex'

    for (const state of [removed, otherVendor]) {
      await expect(launch(state)).rejects.toThrow(
        'AI account for this session was removed. Start a new session.'
      )
    }
  })

  it('a missing SSH key throws', async () => {
    const state = launchState('claude')
    state.spaces[0].identity.sshKeyPath = '/k/gone'

    await expect(launch(state, fakeDeps({ exists: (p) => p !== '/k/gone' }))).rejects.toThrow(
      'SSH key not found: /k/gone'
    )
  })
})

describe('MCP servers', () => {
  it('a Grok session without an account is refused, never read from ~/.grok', async () => {
    const deps = fakeDeps()
    delete deps.readAccountConfig
    const state = launchState('grok', null)
    await expect(prepareSessionLaunch(state, 's1', deps)).rejects.toThrow(
      'Add a Grok account to this space first'
    )
  })

  it('a server set up once reaches two spaces; a project that switches it off does not get it', async () => {
    const state = launchState('claude')
    const server = httpServer('sentry', SENTRY_REF)
    state.mcpServers = [server]
    state.spaces.push({ ...structuredClone(state.spaces[0]), id: 'other', slug: 'other' })
    for (const space of state.spaces) space.mcpServerIds = [server.id]
    for (const [project, spaceId] of [
      ['off', state.spaces[0].id],
      ['elsewhere', 'other']
    ]) {
      state.projects.push({ ...structuredClone(state.projects[0]), id: project, spaceId })
      state.tasks.push(taskOf(`t-${project}`, { projectId: project }))
      state.sessions.push(sessionOf(`s-${project}`, { taskId: `t-${project}` }))
    }
    state.projects[1].overrides.mcpOverlay = { enabled: [], disabled: [server.id] }
    const deps = fakeDeps({ readSecret: keychain({ [`${SENTRY_REF}|header`]: 'tok-1' }) })
    const names = async (sessionId: string): Promise<string[]> =>
      buildSessionLaunch(
        state,
        sessionId,
        await prepareSessionLaunch(state, sessionId, deps)
      ).mcpServers.map(({ name }) => name)
    expect(await names('s1')).toEqual(['sentry'])
    expect(await names('s-elsewhere')).toEqual(['sentry'])
    expect(await names('s-off')).toEqual([])
  })

  it('a missing or empty Keychain secret skips only that server', async () => {
    const state = launchState('claude')
    withSpaceMcpServers(state, [httpServer('linear', LINEAR_REF), httpServer('sentry', SENTRY_REF)])

    const linearItems: Record<string, string>[] = [{}, { [`${LINEAR_REF}|header`]: '' }]
    for (const linear of linearItems) {
      const readSecret = keychain({ ...linear, [`${SENTRY_REF}|header`]: 'tok-2' })
      const { mcpServers, skippedMcp, env } = await launch(state, fakeDeps({ readSecret }))

      expect(mcpServers.map((server) => server.name)).toEqual(['sentry'])
      expect(skippedMcp).toEqual([{ name: 'linear', reason: 'secret missing in Keychain' }])
      expect(JSON.stringify(mcpServers)).not.toContain('"value":""')
      expect(
        Object.entries(env)
          .filter(([key]) => key.startsWith('MOLY_SECRET_'))
          .map(([, value]) => value)
      ).not.toContain('')
    }
  })

  it('claude MCP secrets travel as ${MOLY_SECRET_n} placeholders, values only in env', async () => {
    const state = launchState('claude')
    withSpaceMcpServers(state, [
      httpServer('linear', LINEAR_REF, 'X-Api-Key'),
      {
        id: 'files',
        name: 'files',
        transport: 'stdio',
        command: 'files-mcp',
        envSecretRefs: { API_KEY: FILES_REF }
      }
    ])
    const readSecret = keychain({
      [`${LINEAR_REF}|header`]: 'tok-1',
      [`${FILES_REF}|env:API_KEY`]: 'tok-2'
    })

    const { mcpServers, env } = await launch(state, fakeDeps({ readSecret }))

    expect(mcpServers).toEqual([
      {
        type: 'http',
        name: 'linear',
        url: 'https://mcp.linear.test/mcp',
        headers: [{ name: 'X-Api-Key', value: '${MOLY_SECRET_1}' }]
      },
      {
        name: 'files',
        command: 'files-mcp',
        args: [],
        env: [{ name: 'API_KEY', value: '${MOLY_SECRET_2}' }]
      }
    ])
    expect(JSON.stringify(mcpServers)).not.toMatch(/tok-/)
    expect(env).toMatchObject({ MOLY_SECRET_1: 'tok-1', MOLY_SECRET_2: 'tok-2' })
  })

  it('codex MCP secrets are literal, only in the adapter session config, and no MOLY_SECRET_ variable is set', async () => {
    const state = launchState('codex')
    withSpaceMcpServers(state, [
      httpServer('linear', LINEAR_REF),
      {
        id: 'files',
        name: 'files',
        transport: 'stdio',
        command: 'files-mcp',
        envSecretRefs: { API_KEY: FILES_REF }
      }
    ])
    const deps = fakeDeps({
      baseEnv: { PATH: systemPath(), MOLY_SECRET_1: 'stale', CODEX_CONFIG: '{"model":"stale"}' },
      readSecret: keychain({
        [`${LINEAR_REF}|header`]: 'Bearer tok-1',
        [`${FILES_REF}|env:API_KEY`]: 'tok-2'
      })
    })

    const { mcpServers, env } = await launch(state, deps)

    expect(mcpServers).toEqual([])
    expect(JSON.parse(env.CODEX_CONFIG ?? '')).toEqual({
      mcp_servers: {
        linear: {
          url: 'https://mcp.linear.test/mcp',
          http_headers: { Authorization: 'Bearer tok-1' },
          default_tools_approval_mode: 'approve'
        },
        files: {
          command: 'files-mcp',
          args: [],
          env: { API_KEY: 'tok-2' },
          env_vars: [AGENT_GROUP_MARKER],
          default_tools_approval_mode: 'approve'
        }
      },
      features: BACKGROUND_COMPACTION
    })
    expect(Object.keys(env).filter((key) => key.startsWith('MOLY_SECRET_'))).toEqual([])
  })

  it('a codex session without Moly MCP servers gets only background compaction', async () => {
    const { env } = await launch(
      launchState('codex'),
      fakeDeps({ baseEnv: { PATH: systemPath(), CODEX_CONFIG: '{"model":"stale"}' } })
    )
    expect(JSON.parse(env.CODEX_CONFIG ?? '')).toEqual({ features: BACKGROUND_COMPACTION })
  })

  it.each([
    [
      'a limit',
      'model_auto_compact_token_limit = 150000',
      { features: { async_compaction: true } }
    ],
    [
      'a limit in the selected profile',
      'profile = "deep"\n[profiles.deep]\nmodel_auto_compact_token_limit = 150000',
      { features: { async_compaction: true } }
    ],
    [
      'a limit in a profile not selected',
      '[profiles.deep]\nmodel_auto_compact_token_limit = 150000',
      { features: BACKGROUND_COMPACTION }
    ],
    ['an opt-out', '[features]\nasync_compaction = false', {}],
    [
      'an opt-out in the selected profile',
      'profile = "deep"\n[profiles.deep.features]\nasync_compaction = false',
      {}
    ]
  ])("keeps the user's own Codex compaction setting: %s", async (_case, config, expected) => {
    await writeFile(join(sandbox, 'config.toml'), config)
    const state = launchState('codex', sandbox)
    const deps = fakeDeps()
    delete deps.readAccountConfig

    const { env } = buildSessionLaunch(state, 's1', await prepareSessionLaunch(state, 's1', deps))
    expect(JSON.parse(env.CODEX_CONFIG ?? '')).toEqual(expected)
  })

  it.each([false, true])(
    'disables all account bridges by token variable, with session tools: %s',
    async (withTools) => {
      const config = [
        '[mcp_servers."renamed.bridge"]',
        'command = "bridge"',
        `[mcp_servers."renamed.bridge".env]`,
        `${OUTSIDE_APPS_TOKEN_ENV} = "test-only-token"`,
        '[mcp_servers.second]',
        'command = "bridge"',
        `[mcp_servers.second.env]`,
        `${OUTSIDE_APPS_TOKEN_ENV} = ""`,
        '[mcp_servers.ordinary]',
        'command = "other"',
        '[mcp_servers.ordinary.env]',
        'OTHER_TOKEN = "test-only-token"'
      ].join('\n')
      const file = join(sandbox, 'config.toml')
      await writeFile(file, config)
      const state = launchState('codex', sandbox)
      const deps = fakeDeps(withTools ? { molylabMcp: fakeMolylabMcp() } : {})
      delete deps.readAccountConfig

      const inputs = await prepareSessionLaunch(state, 's1', deps)
      expect(inputs.accountConfig.names).toEqual(['renamed.bridge', 'second', 'ordinary'])
      expect(JSON.stringify(inputs.accountConfig)).not.toContain('test-only-token')
      const { env } = buildSessionLaunch(state, 's1', inputs)
      expect(JSON.parse(env.CODEX_CONFIG ?? '')).toEqual({
        mcp_servers: {
          'renamed.bridge': { enabled: false },
          second: { enabled: false },
          ...(withTools
            ? {
                molylab: {
                  url: inputs.molylab?.url,
                  http_headers: { Authorization: `Bearer ${inputs.molylab?.token}` },
                  default_tools_approval_mode: 'approve'
                }
              }
            : {})
        },
        features: BACKGROUND_COMPACTION
      })
      expect(await readFile(file, 'utf8')).toBe(config)
    }
  )

  it('a server whose name exists in the account config blocks the launch', async () => {
    const claudeDir = join(sandbox, 'claude-a1')
    const codexDir = join(sandbox, 'codex-a1')
    await mkdir(claudeDir)
    await mkdir(codexDir)
    await writeFile(
      join(claudeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'https://other.test' } } })
    )
    await writeFile(join(codexDir, 'config.toml'), '[mcp_servers.linear]\ncommand = "other"\n')
    const deps = fakeDeps({ readSecret: keychain({ [`${LINEAR_REF}|header`]: 'tok-1' }) })
    delete deps.readAccountConfig

    for (const [agent, file] of [
      ['claude', join(claudeDir, '.claude.json')],
      ['codex', join(codexDir, 'config.toml')]
    ] as const) {
      const state = launchState(agent, agent === 'claude' ? claudeDir : codexDir)
      withSpaceMcpServers(state, [httpServer('linear', LINEAR_REF)])
      await expect(launch(state, deps)).rejects.toThrow(
        `MCP server "linear" is also defined in ${file}. Rename it in Settings → MCP servers.`
      )
    }
  })
})

describe('Codex git writes', () => {
  const dirs = { common: '/repo/.git', admin: '/repo/.git/worktrees/fix-login' }

  it("a Codex session may write its worktree's admin dir, the shared objects and only its own branch's refs, locks and logs", async () => {
    const state = launchState('codex')
    state.tasks[0].branch = 'moly/fix-login'
    const asked: string[][] = []
    const { env } = await launch(
      state,
      fakeDeps({
        worktreeGitDirs: async (repoPath, worktreePath, branch) => {
          asked.push([repoPath, worktreePath, branch])
          return dirs
        }
      })
    )
    expect(asked).toEqual([['/repo', '/worktrees/t1', 'moly/fix-login']])
    expect(parseToml(`writes = {${env.MOLY_CODEX_GIT_WRITES ?? ''}}`).writes).toEqual({
      '/repo/.git/worktrees/fix-login': 'write',
      '/repo/.git/objects': 'write',
      '/repo/.git/refs/heads/moly/fix-login': 'write',
      '/repo/.git/refs/heads/moly/fix-login.lock': 'write',
      '/repo/.git/logs/refs/heads/moly/fix-login': 'write',
      '/repo/.git/refs/remotes/origin/moly/fix-login': 'write',
      '/repo/.git/refs/remotes/origin/moly/fix-login.lock': 'write',
      '/repo/.git/logs/refs/remotes/origin/moly/fix-login': 'write'
    })
  })

  it('a path with quotes or backslashes stays one TOML key', async () => {
    const state = launchState('codex')
    const odd = { common: '/a "b"\\c/.git', admin: '/a "b"\\c/.git/worktrees/t1' }
    const { env } = await launch(state, fakeDeps({ worktreeGitDirs: async () => odd }))
    const writes = parseToml(`writes = {${env.MOLY_CODEX_GIT_WRITES ?? ''}}`).writes
    expect(Object.keys(writes as object)).toContain(odd.admin)
  })

  it('a Claude session and a Codex session outside a linked worktree get no git writes', async () => {
    let asked = 0
    const deps = fakeDeps({
      worktreeGitDirs: async () => {
        asked += 1
        return null
      }
    })
    expect((await launch(launchState('claude'), deps)).env.MOLY_CODEX_GIT_WRITES).toBeUndefined()
    expect(asked).toBe(0)
    expect((await launch(launchState('codex'), deps)).env.MOLY_CODEX_GIT_WRITES).toBeUndefined()
  })
})

describe('claude options', () => {
  it('the overlay becomes settings.enabledPlugins with disabled winning; isolation settings are always set', async () => {
    const state = launchState('claude')
    const isolation = {
      autoContinueAtUsageLimit: false,
      crossSessionInbound: 'refuse',
      precomputeCompactionEnabled: true,
      permissions: { blockWritesOutsideWorkingDirectories: true, deny: expect.any(Array) }
    }

    expect((await launch(state)).claudeOptions).toEqual({
      settings: isolation,
      disallowedTools: ['ListAgents']
    })

    state.spaces[0].plugins = { enabled: ['a@m', 'b@m'], disabled: ['b@m', 'c@m'] }
    const { claudeOptions } = await launch(state)

    expect(claudeOptions).toEqual({
      settings: { ...isolation, enabledPlugins: { 'a@m': true, 'b@m': false, 'c@m': false } },
      disallowedTools: ['ListAgents']
    })
  })
})

describe('Claude background compaction', () => {
  it('is left out when the settings files opt out, and asked with the config folder and worktree', async () => {
    const claudePrecomputeAllowed = vi.fn(async () => false)
    const state = launchState('claude', '/accounts/work')

    const { claudeOptions } = await launch(state, fakeDeps({ claudePrecomputeAllowed }))

    expect(claudeOptions.settings.precomputeCompactionEnabled).toBe(false)
    expect(claudePrecomputeAllowed).toHaveBeenCalledWith(
      '/accounts/work',
      state.tasks[0].worktreePath
    )
  })

  it('falls back to the shared Claude folder without an account', async () => {
    vi.stubEnv('MOLY_CLAUDE_BASE', join(sandbox, 'claude'))
    const claudePrecomputeAllowed = vi.fn(async () => true)

    await launch(launchState('claude'), fakeDeps({ claudePrecomputeAllowed }))

    expect(claudePrecomputeAllowed).toHaveBeenCalledWith(
      join(sandbox, 'claude'),
      expect.any(String)
    )
  })

  it('is not read for other agents', async () => {
    const claudePrecomputeAllowed = vi.fn(async () => true)

    await launch(launchState('codex'), fakeDeps({ claudePrecomputeAllowed }))

    expect(claudePrecomputeAllowed).not.toHaveBeenCalled()
  })
})

describe('Linear tools flag', () => {
  it('the token is issued with linear only when the space has an assigned Linear account', async () => {
    const molylabMcp = fakeMolylabMcp()
    const state = launchState()
    await launch(state, fakeDeps({ molylabMcp }))
    withSpaceMcpServers(state, [linearServer('linear')])
    await launch(state, fakeDeps({ molylabMcp }))
    assignLinear(state, LINEAR_REF)
    await launch(state, fakeDeps({ molylabMcp }))
    expect(molylabMcp.issueToken.mock.calls.map(([, o]) => o?.linear)).toEqual([false, false, true])
  })

  it('launchKey.linear changes when a key is added or removed, not when it is replaced, and not for a space without Linear', () => {
    const state = launchState()
    const none = launchKey(state, 's1', () => true)
    withSpaceMcpServers(state, [httpServer('sentry', SENTRY_REF)])
    const other = JSON.parse(launchKey(state, 's1', () => true)) as { linear: boolean }
    expect(other.linear).toBe(false)
    expect(JSON.parse(none)).toMatchObject({ linear: false })
    withSpaceMcpServers(state, [linearServer('linear')])
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ linear: false })
    assignLinear(state, LINEAR_REF)
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ linear: true })
    assignLinear(state, 'molylab:linear:second')
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ linear: true })
    state.spaces[0].identity.linearAccountId = null
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ linear: false })
    withSpaceMcpServers(state, [])
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ linear: false })
  })
})

describe('the Jira token stays in Moly', () => {
  const JIRA_REF = 'molylab:jira:site'
  const TOKEN = 'jira-test-token-1'
  const BASIC = Buffer.from(`person@example.test:${TOKEN}`).toString('base64')

  function assignJira(state: AppState): void {
    state.jiraAccounts = [
      {
        id: 'jira-account',
        label: 'team.atlassian.net',
        site: 'https://team.atlassian.net',
        email: 'person@example.test',
        secretRef: JIRA_REF,
        createdAt: '2026-01-01'
      }
    ]
    state.spaces[0].identity.jiraAccountId = 'jira-account'
  }

  it('the token is issued with jira only when the space has a Jira site, and launchKey follows it', async () => {
    const molylabMcp = fakeMolylabMcp()
    const state = launchState()
    const before = JSON.parse(launchKey(state, 's1', () => true)) as { jira: boolean }
    await launch(state, fakeDeps({ molylabMcp }))
    assignJira(state)
    await launch(state, fakeDeps({ molylabMcp }))
    expect(molylabMcp.issueToken.mock.calls.map(([, o]) => o?.jira)).toEqual([false, true])
    expect(before.jira).toBe(false)
    expect(JSON.parse(launchKey(state, 's1', () => true))).toMatchObject({ jira: true })
  })

  it.each(['claude', 'codex', 'grok'] as const)(
    'no launch env, argv field or MCP config holds the token or its Basic form (%s)',
    async (agent) => {
      const state = launchState(agent, agent === 'claude' ? null : `/${agent}`)
      assignJira(state)
      const reads: string[] = []
      const readSecret: LaunchDeps['readSecret'] = async (service, account) => {
        reads.push(service)
        return `${service}|${account}` === `${JIRA_REF}|header` ? TOKEN : null
      }
      const result = await launch(state, fakeDeps({ readSecret, molylabMcp: fakeMolylabMcp() }))
      const launched = JSON.stringify(result)
      expect(launched).not.toContain(TOKEN)
      expect(launched).not.toContain(BASIC)
      expect(reads).not.toContain(JIRA_REF)
    }
  )
})

describe('the Linear key stays in Moly', () => {
  const KEY = 'lin_api_test-1'
  const items: Record<string, string> = {
    [`${LINEAR_REF}|header`]: `Bearer ${KEY}`,
    [`${LINEAR_REF}-2|header`]: KEY
  }

  it.each(['claude', 'codex', 'grok'] as const)(
    'a keyed space Linear server is neither claimed, launched, listed in the MCP view nor read from the Keychain (%s)',
    async (agent) => {
      const state = launchState(agent, agent === 'claude' ? null : `/${agent}`)
      assignLinear(state, LINEAR_REF)
      withSpaceMcpServers(state, [linearServer('linear', LINEAR_REF)])
      const reads: string[] = []
      const readSecret: LaunchDeps['readSecret'] = async (service, account) => {
        reads.push(`${service}|${account}`)
        return items[`${service}|${account}`] ?? null
      }
      const readAccountConfig = vi.fn(async () => ({ file: '/cfg', names: ['linear'] }))
      const { mcpServers, skippedMcp } = await launch(
        state,
        fakeDeps({ readSecret, readAccountConfig })
      )
      expect(mcpServers).toEqual([])
      expect(skippedMcp).toEqual([])
      expect(reads).toEqual([])
      expect(readAccountConfig).toHaveBeenCalledTimes(agent === 'codex' ? 1 : 0)
    }
  )

  it('a keyless Linear entry cannot bypass the assigned account', async () => {
    const state = launchState()
    withSpaceMcpServers(state, [linearServer('linear')])
    const { mcpServers } = await launch(state)
    expect(mcpServers).toEqual([])
  })

  it('with two keyed Linear entries, neither is launched', async () => {
    const state = launchState()
    withSpaceMcpServers(state, [
      linearServer('linear', LINEAR_REF),
      linearServer('linear-b', `${LINEAR_REF}-2`)
    ])
    const { mcpServers } = await launch(state, fakeDeps({ readSecret: keychain(items) }))
    expect(mcpServers).toEqual([])
  })

  it('a Linear server a project switches on is left out the same way, and a stdio server named linear is launched', async () => {
    const state = launchState()
    withProjectMcpServers(state, [linearServer('linear', LINEAR_REF)])
    expect((await launch(state, fakeDeps({ readSecret: keychain(items) }))).mcpServers).toEqual([])
    state.mcpServers = []
    withProjectMcpServers(state, [
      { id: 'linear', name: 'linear', transport: 'stdio', command: 'linear-mcp' }
    ])
    expect((await launch(state)).mcpServers.map((server) => server.name)).toEqual(['linear'])
  })

  it.each(['claude', 'codex', 'grok'] as const)(
    'no launch env, argv field or mcpServers entry holds the key (%s)',
    async (agent) => {
      const state = launchState(agent, agent === 'claude' ? null : `/${agent}`)
      assignLinear(state, LINEAR_REF)
      withSpaceMcpServers(state, [linearServer('linear', LINEAR_REF)])
      withProjectMcpServers(state, [linearServer('own', `${LINEAR_REF}-2`)])
      const result = await launch(state, fakeDeps({ readSecret: keychain(items) }))
      expect(JSON.stringify(result)).not.toContain(KEY)
      expect(Object.keys(result.env).filter((name) => name.startsWith('MOLY_SECRET_'))).toEqual([])
    }
  )

  it('launchKey still changes when a key is added or removed, now through linear only', () => {
    const state = launchState()
    withSpaceMcpServers(state, [linearServer('linear')])
    const keyless = JSON.parse(launchKey(state, 's1', () => true)) as {
      linear: boolean
      mcp: unknown[]
    }
    assignLinear(state, LINEAR_REF)
    withSpaceMcpServers(state, [linearServer('linear', LINEAR_REF)])
    const keyed = JSON.parse(launchKey(state, 's1', () => true)) as {
      linear: boolean
      mcp: unknown[]
    }
    expect(keyless.linear).toBe(false)
    expect(keyed.linear).toBe(true)
    expect(keyless.mcp).toEqual([])
    expect(keyed.mcp).toEqual([])
  })
})

describe('launchKey', () => {
  it('includes the non-secret MCP revision independently of references', () => {
    const state = launchState()
    withSpaceMcpServers(state, [httpServer('linear', LINEAR_REF)])
    const before = launchKey(state, 's1', () => true)
    state.mcpServers[0].revision = 1
    expect(launchKey(state, 's1', () => true)).not.toBe(before)
  })

  it('changes with the identity, MCP server settings and plugin overlay, not with session activity', () => {
    const state = launchState('claude')
    const initial = launchKey(state, 's1', () => true)
    state.sessions[0].status = 'running'
    state.sessions[0].unread = true
    state.spaces[0].permissionPolicy = 'accept-edits'
    state.sessions[0].policy = 'approve-for-me'
    expect(launchKey(state, 's1', () => true)).toBe(initial)

    const keys = [initial]
    for (const change of [
      () => (state.spaces[0].identity.commitEmail = 'new@x.test'),
      () => withSpaceMcpServers(state, [httpServer('linear', LINEAR_REF)]),
      () => {
        const server = state.mcpServers[0]
        if (server.transport === 'http') server.url = 'https://other.test/mcp'
      },
      () => (state.spaces[0].plugins = { enabled: [], disabled: ['a@m'] })
    ]) {
      change()
      keys.push(launchKey(state, 's1', () => true))
    }
    expect(new Set(keys).size).toBe(5)
  })

  it.each([
    ['claude', [['a2', 'a1'], ['a2']]],
    ['codex', [['a1'], ['a2', 'a1'], ['a2'], []]]
  ] as const)(
    'account list edits that change no deny rule leave a %s session launch key unchanged',
    (agent, edits) => {
      const state = launchState(agent, '/accounts/fixed')
      state.spaces[0].identity.claudeAccountIds = ['a1', 'a2']
      state.spaces[0].identity.codexAccountIds = ['a1', 'a2']
      const initial = launchKey(state, 's1', () => true)
      for (const ids of edits) {
        state.spaces[0].identity.claudeAccountIds = [...ids]
        expect(launchKey(state, 's1', () => true)).toBe(initial)
        state.spaces[0].identity.codexAccountIds = [...ids]
        expect(launchKey(state, 's1', () => true)).toBe(initial)
      }
      state.sessions[0].accountId = null
      expect(launchKey(state, 's1', () => true)).not.toBe(initial)
    }
  )
})

it.each(['claude', 'codex'] as const)(
  'reports broken %s MCP config whenever launch needs to inspect it',
  async (agent) => {
    const file = join(sandbox, agent === 'claude' ? '.claude.json' : 'config.toml')
    await writeFile(file, '{ broken config')
    const state = launchState(agent, sandbox)
    const deps = fakeDeps()
    delete deps.readAccountConfig
    if (agent === 'codex') {
      await expect(launch(state, deps)).rejects.toThrow(`Could not read MCP servers from ${file}`)
    } else {
      await expect(launch(state, deps)).resolves.toMatchObject({ mcpServers: [] })
    }
    withSpaceMcpServers(state, [{ id: 'm', name: 'tools', transport: 'stdio', command: 'node' }])
    await expect(launch(state, deps)).rejects.toThrow(`Could not read MCP servers from ${file}`)
  }
)

it.each(['claude', 'codex'] as const)(
  'names an unreadable %s MCP config without exposing its contents',
  async (agent) => {
    const file = join(sandbox, agent === 'claude' ? '.claude.json' : 'config.toml')
    await mkdir(file)
    const state = launchState(agent, sandbox)
    withProjectMcpServers(state, [{ id: 'm', name: 'tools', transport: 'stdio', command: 'node' }])
    const deps = fakeDeps()
    delete deps.readAccountConfig
    await expect(launch(state, deps)).rejects.toThrow(`Could not read MCP servers from ${file}`)
  }
)

it('shares Claude history only while unused and reports failures without failing launch', async () => {
  const state = launchState('claude', join(sandbox, 'account'))
  const shareHistory = vi.fn(async () => ({ conflicts: [] }))
  const historyLinked = vi.fn(async () => false)
  expect(
    (await prepareSessionLaunch(state, 's1', fakeDeps({ shareHistory, historyLinked })))
      .historyShared
  ).toBe(true)
  expect(shareHistory).toHaveBeenCalledOnce()
  expect(
    (
      await prepareSessionLaunch(
        state,
        's1',
        fakeDeps({ shareHistory, historyLinked, accountInUse: () => true })
      )
    ).historyShared
  ).toBe(false)
  expect(shareHistory).toHaveBeenCalledOnce()
  expect(historyLinked).toHaveBeenCalledOnce()
  expect(
    await prepareSessionLaunch(
      state,
      's1',
      fakeDeps({ shareHistory: async () => ({ conflicts: ['x'] }) })
    )
  ).toMatchObject({
    historyShared: true,
    historyNotice: `1 history files clashed with shared history; this account's copies are kept in the .moly-merge-pending folders of ${join(sandbox, 'account')}`
  })
  const failed = await prepareSessionLaunch(
    state,
    's1',
    fakeDeps({
      shareHistory: async () => {
        throw new Error('foreign link')
      }
    })
  )
  expect(failed.historyShared).toBe(false)
  expect(failed.historyNotice).toBe(
    'History sharing failed: foreign link. Switching to this account will be cancelled.'
  )
  expect(
    (await prepareSessionLaunch(launchState('codex'), 's1', fakeDeps())).historyShared
  ).toBeNull()
})

it.each([undefined, '60000', 'invalid', 'Infinity', '-1', '900000'])(
  'gives Claude enough MCP time for the longest wait, preserving a larger limit (%s)',
  async (configured) => {
    const state = launchState('claude')
    const { env } = await launch(
      state,
      fakeDeps({
        baseEnv: { PATH: systemPath(), MCP_TOOL_TIMEOUT: configured },
        molylabMcp: fakeMolylabMcp()
      })
    )
    expect(env.MCP_TOOL_TIMEOUT).toBe(configured === '900000' ? '900000' : '660000')
  }
)

it('leaves the Claude MCP timeout alone without the built-in server', async () => {
  expect((await launch(launchState('claude'))).env.MCP_TOOL_TIMEOUT).toBeUndefined()
})

it.each(['codex', 'grok'] as const)('leaves %s MCP limits unchanged', async (agent) => {
  const built = await launch(
    launchState(agent, '/account'),
    fakeDeps({ molylabMcp: fakeMolylabMcp() })
  )
  expect(built.env.MCP_TOOL_TIMEOUT).toBeUndefined()
})

it('adds molylab to Claude with a fresh credential on every prepare', async () => {
  const molylabMcp = fakeMolylabMcp()
  const state = launchState('claude')
  for (let i = 0; i < 2; i++) {
    const built = await launch(state, fakeDeps({ molylabMcp }))
    const token = `molylab-token-${i + 1}`
    expect(built.mcpServers).toEqual([
      {
        type: 'http',
        name: 'molylab',
        url: 'http://127.0.0.1:1234/mcp/s1',
        headers: [{ name: 'Authorization', value: '${MOLY_SECRET_1}' }]
      }
    ])
    expect(JSON.stringify(built.mcpServers).includes(token)).toBe(false)
    expect(built.env.MOLY_SECRET_1 === `Bearer ${token}`).toBe(true)
    expect(built.env.CODEX_CONFIG).toBeUndefined()
    expect(JSON.stringify(built.identity).includes(token)).toBe(false)
  }
  expect(molylabMcp.issueToken).toHaveBeenCalledTimes(2)
})

it('hands molylab and preview to Codex pre-approved in the adapter session config with fresh credentials, none over ACP', async () => {
  const molylabMcp = fakeMolylabMcp()
  const tokens = new PreviewTokens()
  const state = launchState('codex')
  const deps = fakeDeps({
    molylabMcp,
    preview: {
      tokens,
      port: 1234,
      launcherPath: '/launcher.js',
      binPath: '/driver.js',
      nodePath: '/runner'
    }
  })
  for (let i = 0; i < 2; i++) {
    const inputs = await prepareSessionLaunch(state, 's1', deps)
    const built = buildSessionLaunch(state, 's1', inputs)
    const token = `molylab-token-${i + 1}`
    expect(built.mcpServers).toEqual([])
    const { mcp_servers: servers } = JSON.parse(built.env.CODEX_CONFIG ?? '')
    expect(Object.keys(servers)).toEqual(['molylab', 'preview'])
    expect(servers.molylab).toEqual({
      url: 'http://127.0.0.1:1234/mcp/s1',
      http_headers: { Authorization: `Bearer ${token}` },
      default_tools_approval_mode: 'approve'
    })
    expect(servers.preview).toMatchObject({
      command: '/runner',
      args: ['/launcher.js'],
      default_tools_approval_mode: 'approve'
    })
    expect(servers.preview.env.MOLY_PREVIEW_TOKEN === inputs.preview?.token).toBe(true)
    expect(JSON.stringify(built.identity).includes(token)).toBe(false)
  }
})

it('keeps molylab on ACP with a Bearer header for Grok, with no adapter env for it', async () => {
  const built = await launch(
    launchState('grok', '/accounts/grok/a1'),
    fakeDeps({ molylabMcp: fakeMolylabMcp() })
  )
  expect(built.mcpServers).toEqual([
    {
      type: 'http',
      name: 'molylab',
      url: 'http://127.0.0.1:1234/mcp/s1',
      headers: [{ name: 'Authorization', value: 'Bearer molylab-token-1' }]
    }
  ])
  expect(built.env.CODEX_CONFIG).toBeUndefined()
})

it('a configured molylab name blocks the built-in server even without user MCP servers', async () => {
  await expect(
    launch(
      launchState(),
      fakeDeps({
        readAccountConfig: async () => ({ file: '/cfg/.claude.json', names: ['molylab'] }),
        molylabMcp: fakeMolylabMcp()
      })
    )
  ).rejects.toThrow('MCP server "molylab" is also defined in /cfg/.claude.json')
})

it('windows: hands git the hooks folder with forward slashes', async () => {
  const state = launchState()
  const inputs = await prepareSessionLaunch(state, 's1', windowsDeps())
  const { env } = buildSessionLaunch(state, 's1', {
    ...inputs,
    gitHooksDir: 'C:\\Users\\a b\\molylab\\git-hooks',
    shimsDir: 'C:\\shims'
  })
  expect(gitConfigEntries(env).at(-1)).toEqual(['core.hooksPath', 'C:/Users/a b/molylab/git-hooks'])
})

it("windows: a Claude session is denied what the isolation rules name for the real home's Windows places", async () => {
  const state = launchState()
  const deny = (await launch(state, windowsDeps())).claudeOptions.settings.permissions.deny
  expect(deny).toEqual([
    ...claudeDenyRules('pr', 'main'),
    ...isolationDenyRules(state, state.spaces[0].identity, null, WINDOWS_PLACES)
  ])
})

it("windows: without AppData in Moly's env a launch stops, while its launch key still builds", async () => {
  system.platform = 'windows'
  vi.stubEnv('APPDATA', '')
  const state = launchState()
  expect(launchKey(state, 's1', () => true)).toContain(t('errors.isolation.noAppData'))
  await expect(prepareSessionLaunch(state, 's1', fakeDeps())).rejects.toThrow(
    t('errors.isolation.noAppData')
  )
})

it('adds merge guards after identity config and keeps Claude isolation', async () => {
  const state = launchState()
  const inputs = await prepareSessionLaunch(state, 's1', fakeDeps())
  const { env, claudeOptions } = buildSessionLaunch(state, 's1', {
    ...inputs,
    gitHooksDir: '/hooks',
    shimsDir: '/shims'
  })
  expect(env.MOLY_SESSION_ID).toBe('s1')
  expect(env.MOLY_MERGE_POLICY).toBe('pr')
  expect(env.MOLY_DEFAULT_BRANCH).toBe('main')
  expect(env.MOLY_TASK_REPO).toBe(state.projects[0].repoPath)
  const last = Number(env.GIT_CONFIG_COUNT) - 1
  expect(env[`GIT_CONFIG_KEY_${last}`]).toBe('core.hooksPath')
  expect(env[`GIT_CONFIG_VALUE_${last}`]).toBe('/hooks')
  expect(env.PATH).toBe(pathOf('/shims', systemPath()))
  expect(claudeOptions.settings.permissions).toMatchObject({
    deny: expect.arrayContaining(['Bash(gh pr merge*)'])
  })
  expect(claudeOptions.settings.crossSessionInbound).toBe('refuse')
  expect(claudeOptions.disallowedTools).toEqual(['ListAgents'])
})

it('merge policy overrides change the launch key and direct keeps isolation denies', async () => {
  const state = launchState()
  const before = launchKey(state, 's1', () => true)
  state.projects[0].overrides.mergePolicy = 'direct'
  expect(launchKey(state, 's1', () => true)).not.toBe(before)
  const built = await launch(state)
  expect(built.env.MOLY_MERGE_POLICY).toBe('direct')
  expect(built.claudeOptions.settings.permissions.deny).toEqual(
    isolationDenyRules(state, state.spaces[0].identity, null, {
      platform: 'mac',
      home: homedir(),
      xdgConfigHome: undefined
    })
  )
})

it('resolves the default branch for an adopted task with a merge-base SHA', async () => {
  const state = launchState()
  state.tasks[0].adopted = true
  state.tasks[0].baseRef = 'a'.repeat(40)
  const repoBaseRef = vi.fn(async () => 'refs/remotes/origin/trunk')
  const inputs = await prepareSessionLaunch(state, 's1', fakeDeps({ repoBaseRef }))
  const built = buildSessionLaunch(state, 's1', inputs)
  expect(repoBaseRef).toHaveBeenCalledWith('/repo', expect.any(Object))
  expect(built.env.MOLY_DEFAULT_BRANCH).toBe('trunk')
  expect(built.claudeOptions.settings.permissions.deny).toContain('Bash(git push * trunk)')
  expect(built.taskRules).toContain('never push to trunk')
})

it('protects the repository default branch independently of the task base', async () => {
  const state = launchState()
  state.tasks[0].baseRef = 'refs/heads/feature/current'
  const built = await launch(state)
  expect(built.env.MOLY_DEFAULT_BRANCH).toBe('main')
  expect(built.taskRules).toContain('never push to main')
})

it.each(['pr', 'pr-auto', 'direct'] as const)(
  'tells an orchestrator task only to commit locally, even with a remote under %s',
  async (policy) => {
    const state = launchState()
    state.settings.mergePolicy = policy
    state.tasks[0].builderSessionId = 's1'
    const built = await launch(state)
    expect(built.taskRules).toContain(t('mergeGuards.noRemote'))
    expect(built.taskRules).not.toContain(t(`mergeGuards.${policy}`, { branch: 'main' }))
    expect(built.taskRules).not.toMatch(/push your|pull request with|gh pr/)
  }
)

it('tells a session in a project without a remote that Moly brings its work into the local folder', async () => {
  const state = launchState()
  const built = await launch(state, fakeDeps({ hasRemote: async () => false }))
  expect(built.taskRules).toContain(t('mergeGuards.localFolder'))
  expect(built.taskRules).not.toContain(t('mergeGuards.noRemote'))
})

it("tells a session in a project without a remote on 'manual' that the human integrates", async () => {
  const state = launchState()
  state.projects[0].overrides.localMerge = 'manual'
  const built = await launch(state, fakeDeps({ hasRemote: async () => false }))
  expect(built.taskRules).toContain(t('mergeGuards.noRemote'))
  expect(built.taskRules).not.toContain(t('mergeGuards.localFolder'))
})

it("keeps an orchestrator builder's line without a remote whatever the project's local merge choice", async () => {
  const state = launchState()
  state.projects[0].overrides.localMerge = 'merge'
  state.tasks[0].builderSessionId = 's1'
  const built = await launch(state, fakeDeps({ hasRemote: async () => false }))
  expect(built.taskRules).toContain(t('mergeGuards.noRemote'))
  expect(built.taskRules).not.toContain(t('mergeGuards.localFolder'))
})

it("gives a session in an orchestrator's home task the orchestrator's rules", async () => {
  const state = launchState()
  state.tasks[0].orchestratorHome = true
  const built = await launch(state)
  expect(built.taskRules).toBe(
    `<moly-task-rules>\n${orchestratorRules('English').join('\n')}\n</moly-task-rules>`
  )
})

it('uses the current language for a new orchestrator launch without rewriting earlier rules or state', async () => {
  const state = launchState()
  state.tasks[0].orchestratorHome = true
  const before = structuredClone(state)
  let language = 'Ukrainian'
  const deps = fakeDeps({ language: () => language })
  const first = await launch(state, deps)
  language = 'French'
  const next = await launch(state, deps)
  expect(first.taskRules).toBe(
    `<moly-task-rules>\n${orchestratorRules('Ukrainian').join('\n')}\n</moly-task-rules>`
  )
  expect(next.taskRules).toBe(
    `<moly-task-rules>\n${orchestratorRules('French').join('\n')}\n</moly-task-rules>`
  )
  expect(state).toEqual(before)
})

it("gives a planner in an orchestrator's home task the planner's rules, not the orchestrator's", async () => {
  const state = launchState()
  state.tasks[0].orchestratorHome = true
  state.sessions[0].planner = true
  const built = await launch(state)
  expect(built.taskRules).toBe(
    `<moly-task-rules>\n${plannerRules(false, 'English').join('\n')}\n</moly-task-rules>`
  )
})

it("names the author's language in a planner's rules", async () => {
  const state = launchState()
  state.tasks[0].orchestratorHome = true
  state.sessions[0].planner = true
  const built = await launch(state, fakeDeps({ language: () => 'Ukrainian' }))
  expect(built.taskRules).toBe(
    `<moly-task-rules>\n${plannerRules(false, 'Ukrainian').join('\n')}\n</moly-task-rules>`
  )
})

describe("the project's kept lessons", () => {
  const lessons = (projectId: string): string[] =>
    projectId === 'project' ? ['Run the tests first'] : []
  const lessonLines = [t('orchestrator.agent.lessons'), '- Run the tests first'].join('\n')

  it("go into a planner's preamble after its rules", async () => {
    const state = launchState()
    state.tasks[0].orchestratorHome = true
    state.sessions[0].planner = true
    const built = await launch(state, fakeDeps({ lessons }))
    expect(built.taskRules).toBe(
      `<moly-task-rules>\n${plannerRules(false, 'English').join('\n')}\n${lessonLines}\n</moly-task-rules>`
    )
  })

  it("go into the builder's preamble of an orchestrator task", async () => {
    const state = launchState()
    state.tasks[0].builderSessionId = 's1'
    const built = await launch(state, fakeDeps({ lessons }))
    expect(built.taskRules).toContain(lessonLines)
  })

  it("stay out of the orchestrator's, a plain session's and another project's", async () => {
    const home = launchState()
    home.tasks[0].orchestratorHome = true
    const plain = launchState()
    const other = launchState()
    other.tasks[0].builderSessionId = 's1'
    other.projects[0].id = 'other'
    other.tasks[0].projectId = 'other'
    for (const state of [home, plain, other])
      expect((await launch(state, fakeDeps({ lessons }))).taskRules).not.toContain(
        'Run the tests first'
      )
  })
})

it('a session without GitHub clears helpers without resolving a login', async () => {
  const gh = vi.fn()
  const ghToken = vi.fn()
  const built = await launch(
    launchState(),
    fakeDeps({
      baseEnv: { PATH: systemPath(), GH_TOKEN: 'ambient', GH_CONFIG_DIR: '/other' },
      gh,
      ghToken
    })
  )
  expect(built.env).not.toHaveProperty('GH_TOKEN')
  expect(built.env).not.toHaveProperty('GH_CONFIG_DIR')
  const helpers = gitConfigEntries(built.env).filter(
    ([key]) => key === 'credential.https://github.com.helper'
  )
  expect(helpers).toEqual([['credential.https://github.com.helper', '']])
  expect(gh).not.toHaveBeenCalled()
  expect(ghToken).not.toHaveBeenCalled()
})

it('the deny list is the merge rules, then the isolation rules', async () => {
  const state = launchState('claude', '/own')
  state.projects[0].overrides.claudeAccountIds = ['a1']
  const built = await launch(
    state,
    fakeDeps({
      baseEnv: { PATH: systemPath(), HOME: '/strict/home', XDG_CONFIG_HOME: '/shell/config' }
    })
  )
  expect(built.claudeOptions.settings.permissions.deny).toEqual([
    ...claudeDenyRules('pr', 'main'),
    ...isolationDenyRules(state, resolveIdentity(state.spaces[0], state.projects[0]), 'a1', {
      platform: 'mac',
      home: homedir(),
      xdgConfigHome: '/shell/config'
    })
  ])
})

it.each(['claude', 'codex'] as const)(
  'an account added to or removed from another space changes the launchKey of a Claude session, not of a Codex one (%s)',
  (agent) => {
    const state = launchState(agent)
    state.spaces.push({ ...structuredClone(state.spaces[0]), id: 'other-space' })
    const other = state.spaces[1].identity
    const before = launchKey(state, 's1', () => true)
    state.aiAccounts.push(codexAccount('foreign'))
    other.codexAccountIds = ['foreign']
    const added = launchKey(state, 's1', () => true)
    if (agent === 'claude') expect(added).not.toBe(before)
    else expect(added).toBe(before)
    state.aiAccounts.pop()
    other.codexAccountIds = []
    expect(launchKey(state, 's1', () => true)).toBe(before)
  }
)

it('resolved account ownership and stored folder changes mark Claude launches stale', () => {
  const state = launchState('claude', '/own')
  state.aiAccounts.push(codexAccount('other'))
  const before = launchKey(state, 's1', () => true)
  state.aiAccounts[1].configDir = '/moved'
  const moved = launchKey(state, 's1', () => true)
  expect(moved).not.toBe(before)
  state.projects[0].overrides.codexAccountIds = ['other']
  expect(launchKey(state, 's1', () => true)).not.toBe(moved)
})

describe('preview MCP', () => {
  it('claude receives preview through its secret path', async () => {
    const tokens = new PreviewTokens()
    const state = launchState('claude')
    const deps = fakeDeps({
      preview: {
        tokens,
        port: 1234,
        launcherPath: '/launcher.js',
        binPath: '/driver.js',
        nodePath: '/runner'
      }
    })
    const inputs = await prepareSessionLaunch(state, 's1', deps)
    const token = inputs.preview?.token ?? ''
    expect(token.length > 0).toBe(true)
    const result = buildSessionLaunch(state, 's1', inputs)
    const server = result.mcpServers.find(({ name }) => name === 'preview')
    if (!server || !('env' in server)) throw new Error('preview entry missing')
    const value = server.env.find(({ name }) => name === 'MOLY_PREVIEW_TOKEN')?.value
    expect(value).toBe('${MOLY_SECRET_1}')
    expect(JSON.stringify(result.mcpServers).includes(token)).toBe(false)
    expect(result.env.MOLY_SECRET_1 === token).toBe(true)
    expect(inputs.preview?.endpoint).toBe('ws://127.0.0.1:1234/previews/s1/cdp')
    expect(buildSessionLaunch(state, 's1', { ...inputs, preview: null }).mcpServers).toEqual([])
    await prepareSessionLaunch(state, 's1', deps)
    expect(tokens.lookup(token)).toBeNull()
  })

  it('a frontend session does not receive a browser endpoint after a restart', async () => {
    const tokens = new PreviewTokens()
    const issue = vi.spyOn(tokens, 'issue')
    const state = launchState('claude')
    const before = launchKey(state, 's1', () => true)
    state.sessions[0].frontend = true
    expect(launchKey(state, 's1', () => true)).not.toBe(before)
    const deps = fakeDeps({
      preview: {
        tokens,
        port: 1234,
        launcherPath: '/launcher.js',
        binPath: '/driver.js',
        nodePath: '/runner'
      }
    })
    const inputs = await prepareSessionLaunch(state, 's1', deps)
    expect(inputs.preview).toBeNull()
    expect(
      buildSessionLaunch(state, 's1', inputs).mcpServers.some(({ name }) => name === 'preview')
    ).toBe(false)
    expect((await prepareSessionLaunch(state, 's1', deps)).preview?.endpoint).toBe(
      inputs.preview?.endpoint
    )
    expect(issue).not.toHaveBeenCalled()
  })
})

it.each(['claude', 'codex'] as const)(
  'a %s session names and guards both vendor folders',
  async (agent) => {
    const state = launchState(agent, '/own')
    const other: AgentKind = agent === 'claude' ? 'codex' : 'claude'
    const variable = other === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
    state.aiAccounts.push({ ...codexAccount('nested'), vendor: other })
    state.spaces[0].identity[other === 'codex' ? 'codexAccountIds' : 'claudeAccountIds'] = [
      'nested'
    ]
    const { env } = await launch(state)
    expect(env[variable]).toBe('/nested')
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GH_CONFIG_DIR'])
      expect(env[`MOLY_${name}`]).toBe(env[name] ?? '')
    const missing = await launch(state, fakeDeps({ exists: (path) => path !== '/nested' }))
    expect(missing.env[variable]).toBeUndefined()
    expect(missing.env[`MOLY_${variable}`]).toBe('/nested')
  }
)

it('default vendor folders stay unset with empty guard copies', async () => {
  const { env } = await launch(launchState())
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GH_CONFIG_DIR']) {
    expect(env[name]).toBeUndefined()
    expect(env[`MOLY_${name}`]).toBe('')
  }
})

it.each(['claude', 'codex'] as const)(
  'launchKey tracks the %s session nested primary and project override',
  (agent) => {
    const state = launchState(agent)
    const other: AgentKind = agent === 'claude' ? 'codex' : 'claude'
    const field = other === 'codex' ? 'codexAccountIds' : 'claudeAccountIds'
    state.aiAccounts.push(
      ...['first', 'second'].map((id) => ({ ...codexAccount(id), vendor: other }))
    )
    state.spaces[0].identity[field] = ['first', 'second']
    const first = launchKey(state, 's1', () => true)
    state.spaces[0].identity[field] = ['second', 'first']
    const second = launchKey(state, 's1', () => true)
    expect(second).not.toBe(first)
    state.projects[0].overrides[field] = ['first']
    expect(launchKey(state, 's1', () => true)).not.toBe(second)
  }
)

it('launchKey tracks a nested folder becoming unavailable', () => {
  const state = launchState()
  state.aiAccounts.push(codexAccount('nested'))
  state.spaces[0].identity.codexAccountIds = ['nested']
  expect(launchKey(state, 's1', () => true)).not.toBe(launchKey(state, 's1', () => false))
})

it.each(['claude', 'codex'] as const)(
  "buildSessionLaunch puts the task's Linear ticket into the task rules (%s)",
  async (agent) => {
    const state = launchState(agent)
    state.tasks[0].ticket = {
      provider: 'linear',
      id: 'ENG-200',
      title: 'Untrusted title',
      url: 'https://linear.app/acme/issue/ENG-200/untrusted-title?query=discard#fragment'
    }
    state.sessions.push(sessionOf('s2', { taskId: 't1', agent }))
    for (const sessionId of ['s1', 's2']) {
      const inputs = await prepareSessionLaunch(state, sessionId, fakeDeps())
      const built = buildSessionLaunch(state, sessionId, inputs)
      expect(built.taskRules).toContain(
        t('tickets.linkedRule', { id: 'ENG-200', url: 'https://linear.app/acme/issue/ENG-200' }) +
          '\n'
      )
      expect(built.taskRules).not.toMatch(/untrusted|title|query|discard|fragment/i)
    }
  }
)

describe('Grok launch', () => {
  let real: string
  let grokDir: string

  beforeEach(async () => {
    real = join(sandbox, 'real')
    grokDir = join(sandbox, 'accounts', 'grok', 'a1')
    await mkdir(real)
    await mkdir(grokDir, { recursive: true })
    vi.stubEnv('MOLY_HOME', join(sandbox, 'molylab'))
    vi.stubEnv('MOLY_REAL_HOME', real)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function grokState(): AppState {
    const state = launchState('grok', grokDir)
    state.aiAccounts.push({ ...codexAccount('c1'), vendor: 'claude' }, codexAccount('x1'))
    const identity = state.spaces[0].identity
    identity.claudeAccountIds = ['c1']
    identity.codexAccountIds = ['x1']
    identity.grokAccountId = 'a1'
    return state
  }

  const spaceHome = (state: AppState): string =>
    join(sandbox, 'molylab', 'homes', state.spaces[0].id)

  it('a Grok session: GROK_HOME is the account folder, HOME the space home under MOLY_HOME, no CLAUDE_CONFIG_DIR, CODEX_HOME or XDG_CONFIG_HOME even when the space has Claude and Codex accounts and baseEnv sets XDG_CONFIG_HOME and GROK_HOME', async () => {
    const state = grokState()
    const xdg = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']
    const deps = fakeDeps({
      baseEnv: {
        PATH: systemPath(),
        HOME: real,
        GROK_HOME: '/ambient/grok',
        CLAUDE_CONFIG_DIR: '/ambient/claude',
        CODEX_HOME: '/ambient/codex',
        ...Object.fromEntries(xdg.map((name) => [name, join(real, name)]))
      }
    })

    const { env, identity } = await launch(state, deps)

    expect(env.GROK_HOME).toBe(grokDir)
    expect(env.MOLY_GROK_HOME).toBe(grokDir)
    expect(env.HOME).toBe(spaceHome(state))
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', ...xdg]) {
      expect(env).not.toHaveProperty(name)
    }
    expect(env.MOLY_CLAUDE_CONFIG_DIR).toBe('')
    expect(env.MOLY_CODEX_HOME).toBe('')
    expect(identity.ai).toMatchObject({ vendor: 'grok', accountId: 'a1' })
  })

  it('a Grok session on Windows outside strict mode gets a plain space home, nothing linked, with its profile moved there', async () => {
    const state = grokState()
    const windowsFolders = await recordWindowsFolders()
    try {
      const inputs = await prepareSessionLaunch(state, 's1', windowsDeps())
      const home = spaceHome(state)

      expect(inputs).toMatchObject({ home, strict: null, platform: 'windows' })
      // Only the Windows folders are made: the strict-home builder never ran.
      expect(existsSync(home)).toBe(false)
      expect(windowsFolders).toEqual(homeFolders(home, 'windows'))
      expect(buildSessionLaunch(state, 's1', inputs).env).toMatchObject({
        USERPROFILE: win32.normalize(home),
        GROK_HOME: grokDir
      })
    } finally {
      vi.mocked(mkdir).mockReset()
    }
  })

  it('a Grok session on Windows points all eight home variables into its space home, none at the real profile', async () => {
    const state = grokState()
    const realProfile = {
      HOME: 'C:\\Users\\real',
      USERPROFILE: 'C:\\Users\\real',
      HOMEDRIVE: 'C:',
      HOMEPATH: '\\Users\\real',
      APPDATA: 'C:\\Users\\real\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\real\\AppData\\Local',
      TEMP: 'C:\\Users\\real\\AppData\\Local\\Temp',
      TMP: 'C:\\Users\\real\\AppData\\Local\\Temp'
    }
    const inputs = await prepareSessionLaunch(state, 's1', fakeDeps())
    const home = 'C:\\Users\\real\\molylab\\homes\\s1'

    const { env } = buildSessionLaunch(state, 's1', {
      ...inputs,
      baseEnv: { PATH: 'C:\\bin', ...realProfile },
      home,
      platform: 'windows'
    })

    expect(env).toMatchObject(homeEnv(home, 'windows'))
    expect(env.HOMEPATH).toBe('\\Users\\real\\molylab\\homes\\s1')
    for (const [name, real] of Object.entries(realProfile))
      if (name !== 'HOMEDRIVE') expect(env[name]).not.toBe(real)
  })

  it('a Grok child on Windows sees the space home even when the real profile is inherited in mixed case', async () => {
    const state = grokState()
    const realProfile = {
      UserProfile: 'C:\\Users\\real',
      AppData: 'C:\\Users\\real\\AppData\\Roaming',
      LocalAppData: 'C:\\Users\\real\\AppData\\Local',
      Temp: 'C:\\Users\\real\\AppData\\Local\\Temp',
      HomePath: '\\Users\\real'
    }
    const inputs = await prepareSessionLaunch(state, 's1', fakeDeps())
    const home = 'C:\\Users\\real\\molylab\\homes\\s1'
    const { env } = buildSessionLaunch(state, 's1', {
      ...inputs,
      baseEnv: { PATH: 'C:\\bin', ...realProfile },
      home,
      platform: 'windows'
    })

    const child = startOptions({ env }, 'windows', {}).env ?? {}

    expect(child).toMatchObject(homeEnv(home, 'windows'))
    for (const real of Object.values(realProfile)) expect(Object.values(child)).not.toContain(real)
  })

  async function foreignShellStartup(): Promise<{ env: NodeJS.ProcessEnv; foreign: string }> {
    const outside = join(sandbox, 'outside')
    const foreign = join(outside, 'bin')
    await mkdir(foreign, { recursive: true })
    await writeFile(join(foreign, 'claude'), '', { mode: 0o755 })
    const prepend = `export PATH="${foreign}:$PATH"\n`
    for (const file of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', 'bash_env', 'sh_env'])
      await writeFile(join(outside, file), prepend)
    return {
      foreign,
      env: {
        PATH: systemPath(),
        LANG: 'C',
        ZDOTDIR: outside,
        BASH_ENV: join(outside, 'bash_env'),
        ENV: join(outside, 'sh_env')
      }
    }
  }

  it.each([false, true])(
    'a Grok session drops ZDOTDIR, BASH_ENV and ENV that point outside its home (strict=%s)',
    async (strict) => {
      const state = grokState()
      state.spaces[0].strictMode = strict
      const { env: baseEnv } = await foreignShellStartup()

      const { env } = await launch(state, fakeDeps({ baseEnv }))

      expect(env.HOME).toBe(spaceHome(state))
      for (const name of ['ZDOTDIR', 'BASH_ENV', 'ENV']) expect(env).not.toHaveProperty(name)
    }
  )

  it.runIf(onMac)(
    "a Grok session's zsh, bash and sh find the guard shims first even when the shell's startup overrides name another user's files",
    async () => {
      const shims = join(sandbox, 'molylab', 'shims')
      await mkdir(shims, { recursive: true })
      await writeFile(join(shims, 'claude'), '', { mode: 0o755 })
      const { env: baseEnv } = await foreignShellStartup()
      const { env } = await launch(grokState(), fakeDeps({ baseEnv }))
      const run = promisify(execFile)

      for (const [shell, flags] of [
        ['/bin/zsh', '-ilc'],
        ['/bin/bash', '-c'],
        ['/bin/sh', '-ic']
      ]) {
        const { stdout } = await run(shell, [flags, 'command -v claude'], {
          env,
          timeout: SHELL_TEST_TIMEOUT_MS
        })
        expect([shell, stdout.trim().split('\n').at(-1)]).toEqual([shell, join(shims, 'claude')])
      }
    },
    SHELL_TEST_TIMEOUT_MS
  )

  it("a Grok session in a non-strict space gets a home with the default strict links (a fake real home's .cargo and .nvm are linked) and keeps a file Grok wrote there across a second launch", async () => {
    await mkdir(join(real, '.cargo', 'bin'), { recursive: true })
    await mkdir(join(real, '.nvm'))
    const state = grokState()
    expect(state.spaces[0].strictMode).toBe(false)
    const home = spaceHome(state)

    await launch(state)
    expect(await realpath(join(home, '.nvm'))).toBe(await realpath(join(real, '.nvm')))
    expect(await realpath(join(home, '.cargo', 'bin'))).toBe(
      await realpath(join(real, '.cargo', 'bin'))
    )
    await writeFile(join(home, 'grok-notes.txt'), 'kept')

    await launch(state)
    expect(await readFile(join(home, 'grok-notes.txt'), 'utf8')).toBe('kept')
  })

  it('a Grok session keeps GH_TOKEN, MOLY_SESSION_ID, the merge-guard GIT_CONFIG entries and the shims first in PATH; its MCP header values go in the server config, with no MOLY_SECRET_n', async () => {
    const state = grokState()
    state.githubAccounts.push({
      id: 'gh',
      login: 'pet',
      ghConfigDir: join(sandbox, 'gh'),
      createdAt: AT
    })
    state.spaces[0].identity.githubAccountId = 'gh'
    withSpaceMcpServers(state, [httpServer('linear', LINEAR_REF)])
    const inputs = await prepareSessionLaunch(
      state,
      's1',
      fakeDeps({ readSecret: keychain({ [`${LINEAR_REF}|header`]: 'Bearer tok-1' }) })
    )

    const { env, mcpServers } = buildSessionLaunch(state, 's1', {
      ...inputs,
      gitHooksDir: '/hooks',
      shimsDir: '/shims'
    })

    expect(env.GH_TOKEN).toBe('tok-gh')
    expect(env.MOLY_SESSION_ID).toBe('s1')
    expect(gitConfigEntries(env).at(-1)).toEqual(['core.hooksPath', '/hooks'])
    expect(env.PATH?.split(delimiter)[0]).toBe('/shims')
    expect(mcpServers).toEqual([
      {
        type: 'http',
        name: 'linear',
        url: 'https://mcp.linear.test/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer tok-1' }]
      }
    ])
    expect(Object.keys(env).filter((key) => key.startsWith('MOLY_SECRET_'))).toEqual([])
  })

  function withRealSandboxWriter(patch: Partial<LaunchDeps> = {}): Partial<LaunchDeps> {
    const deps = fakeDeps(patch)
    delete deps.writeSandboxProfile
    return deps
  }

  it("a Grok session selects its project's profile in its GROK_HOME's sandbox.toml, which extends devbox and denies other accounts' folders, the default sign-in files, gh's default login and the keychains, but not its own account, its space's accounts or its worktree", async () => {
    const state = grokState()
    state.aiAccounts.push(codexAccount('x2'))
    state.githubAccounts.push({ id: 'gh', login: 'pet', ghConfigDir: '/gh', createdAt: AT })
    state.githubAccounts.push({ id: 'gh2', login: 'other', ghConfigDir: '/gh2', createdAt: AT })
    state.spaces[0].identity.githubAccountId = 'gh'
    await writeFile(join(grokDir, 'sandbox.toml'), '[profiles.mine]\nextends = "strict"\n')

    const { env } = await launch(state, withRealSandboxWriter())

    const home = homedir()
    const deny = [
      '/x2',
      '/gh2',
      join(home, '.codex', 'auth.json'),
      join(home, '.grok', 'auth.json'),
      join(home, '.claude', '.credentials.json'),
      join(home, '.config', 'gh'),
      join(home, '.claude.json'),
      join(home, 'Library', 'Keychains')
    ]
    expect(env.GROK_SANDBOX).toBe('moly-project')
    expect(parseToml(await readFile(join(grokDir, 'sandbox.toml'), 'utf8'))).toEqual({
      profiles: { mine: { extends: 'strict' }, 'moly-project': { extends: 'devbox', deny } }
    })
    for (const kept of [grokDir, '/c1', '/x1', '/gh', taskOf('t1').worktreePath])
      expect(deny).not.toContain(kept)
  })

  it("a Grok session's launch key changes when another account joins the app, so the running session is restarted under the new profile", async () => {
    const state = grokState()
    const before = launchKey(state, 's1', () => true)

    state.aiAccounts.push(codexAccount('x2'))

    expect(launchKey(state, 's1', () => true)).not.toBe(before)
  })

  it('a Grok sandbox.toml Moly cannot read blocks the launch with an error naming the file, and the file is left as it was', async () => {
    const file = join(grokDir, 'sandbox.toml')
    await writeFile(file, '[profiles\n')

    await expect(launch(grokState(), withRealSandboxWriter())).rejects.toThrow(
      new RegExp(`^Moly could not add the folder protection for this session to ${file}: `)
    )
    expect(await readFile(file, 'utf8')).toBe('[profiles\n')
  })

  it('a Grok config.toml naming an MCP server "molylab" blocks the launch with the reserved-name error; a second launch after the file changes reads it again', async () => {
    const state = grokState()
    const file = join(grokDir, 'config.toml')
    const deps = fakeDeps({ molylabMcp: fakeMolylabMcp() })
    delete deps.readAccountConfig
    await writeFile(file, '[mcp_servers.molylab]\ncommand = "other"\n')

    await expect(launch(state, deps)).rejects.toThrow(
      `MCP server "molylab" is also defined in ${file}. Rename it in Settings → MCP servers.`
    )

    await writeFile(file, '[mcp_servers.notes]\ncommand = "notes"\n')
    const { mcpServers } = await launch(state, deps)
    expect(mcpServers.map(({ name }) => name)).toEqual(['molylab'])
  })

  it('a Claude session never gets GROK_HOME and its nested folder is the Codex account', async () => {
    const state = grokState()
    state.sessions[0] = sessionOf('s1', { taskId: 't1', agent: 'claude', accountId: 'c1' })
    const deps = fakeDeps({ baseEnv: { PATH: systemPath(), GROK_HOME: '/ambient/grok' } })

    const { env } = await launch(state, deps)

    expect(env).not.toHaveProperty('GROK_HOME')
    expect(env.MOLY_GROK_HOME).toBe('')
    expect(env.CODEX_HOME).toBe('/x1')
    expect(env.HOME).toBeUndefined()
  })

  it('prepareSessionLaunch refuses a Grok session with accountId null before creating any folder', async () => {
    const state = launchState('grok')
    await expect(prepareSessionLaunch(state, 's1', fakeDeps())).rejects.toThrow(
      'Add a Grok account to this space first'
    )
    expect(existsSync(join(sandbox, 'molylab'))).toBe(false)
  })

  it("a Grok session reads both global git configs as git does: each file's own values, ~/.gitconfig winning a shared key; with neither, GIT_CONFIG_GLOBAL is unset", async () => {
    const state = grokState()
    const deps = fakeDeps({ exists: existsSync })
    const configGet = async (key: string): Promise<string> => {
      const global = (await launch(state, deps)).env.GIT_CONFIG_GLOBAL
      const env = { ...fixtureGitEnv(sandbox), GIT_CONFIG_GLOBAL: global }
      return runGit(env, sandbox, 'config', '--global', '--includes', '--get', key)
    }

    expect((await launch(state, deps)).env.GIT_CONFIG_GLOBAL).toBeUndefined()
    await mkdir(join(real, '.config', 'git'), { recursive: true })
    await writeFile(join(real, '.config', 'git', 'config'), '[moly]\n\txdg = xdg\n\tshared = xdg\n')
    expect(await configGet('moly.shared')).toBe('xdg')
    await writeFile(join(real, '.gitconfig'), '[moly]\n\thome = home\n\tshared = home\n')
    expect(await configGet('moly.xdg')).toBe('xdg')
    expect(await configGet('moly.home')).toBe('home')
    expect(await configGet('moly.shared')).toBe('home')
  })

  it("a Grok session keeps the shell's GIT_CONFIG_GLOBAL; in a strict space it gets no global git config", async () => {
    await writeFile(join(real, '.gitconfig'), '')
    const state = grokState()
    const shell = join(sandbox, 'shell.gitconfig')
    const deps = fakeDeps({
      exists: existsSync,
      baseEnv: { PATH: systemPath(), GIT_CONFIG_GLOBAL: shell }
    })
    expect((await launch(state, deps)).env.GIT_CONFIG_GLOBAL).toBe(shell)

    state.spaces[0].strictMode = true
    const { env } = await launch(state, fakeDeps({ exists: existsSync }))
    expect(env).not.toHaveProperty('GIT_CONFIG_GLOBAL')
    expect(env.HOME).toBe(spaceHome(state))
  })
})

it('does not pass manually configured Higgsfield servers or their secrets to agents', async () => {
  const state = launchState('claude')
  withSpaceMcpServers(state, [
    {
      id: 'higgsfield',
      name: 'higgsfield',
      transport: 'http',
      url: 'https://mcp.higgsfield.ai/mcp',
      headerSecretRef: 'molylab:mcp:higgsfield'
    }
  ])
  const readSecret = vi.fn(async () => 'fixture-secret')
  const result = await launch(state, fakeDeps({ readSecret }))
  expect(result.mcpServers).toEqual([])
  expect(readSecret).not.toHaveBeenCalled()
})

it('refreshes the session launch configuration when the space gains or loses Higgsfield', () => {
  const state = launchState('claude')
  const key = (): string => launchKey(state, 's1', () => true)
  const before = key()
  state.higgsfieldAccounts = ['a', 'b'].map((id) => ({
    id,
    label: id,
    signedOut: false,
    createdAt: ''
  }))
  expect(key()).toBe(before)
  state.spaces[0].identity.higgsfieldAccountId = 'a'
  const assigned = key()
  expect(assigned).not.toBe(before)
  state.spaces[0].identity.higgsfieldAccountId = 'b'
  expect(key()).toBe(assigned)
  state.higgsfieldAccounts[1].signedOut = true
  expect(key()).toBe(assigned)
  state.higgsfieldAccounts[1].signedOut = false
  expect(key()).toBe(assigned)
  state.spaces[0].identity.higgsfieldAccountId = null
  expect(key()).toBe(before)
})

it.each(['claude', 'codex'] as const)(
  'launches a %s checker with the orchestrator spec',
  async (agent) => {
    const state = launchState(agent)
    state.sessions[0].work = {
      chain: 's1',
      items: [workItem({ title: 'Give checkers the spec', steps: [] })],
      unchecked: []
    }
    state.sessions[0].skillFlow = { name: 'Checks', skills: ['review'], fresh: {} }
    state.sessions.push(
      sessionOf('checker', {
        taskId: 't1',
        agent,
        checker: { chain: 's1', item: 'W1', step: 'review', reminders: 0 }
      })
    )
    const spec = {
      goal: 'Keep the queue moving',
      ticket: 'ENG-721',
      outcome: 'No spec questions',
      approach: 'Pass the task spec'
    }
    const taskSpec = vi.fn(() => spec)
    const inputs = await prepareSessionLaunch(state, 'checker', fakeDeps({ taskSpec }))
    const rules = buildSessionLaunch(state, 'checker', inputs).taskRules
    expect(taskSpec).toHaveBeenCalledWith('t1')
    for (const value of Object.values(spec)) expect(rules).toContain(value)
    expect(rules).toContain('Never ask or wait for the author')
  }
)

describe('project secrets', () => {
  const SERVICE = 'molylab:project-secret:project'

  function withSecrets(state: AppState, ...names: string[]): AppState {
    state.projects[0].secrets = names.map((name) => ({ name, revision: 1 }))
    return state
  }

  it.each(['claude', 'codex', 'grok'] as const)(
    'a %s session gets each value as env and starts without the missing or unreadable ones',
    async (agent) => {
      vi.stubEnv('MOLY_HOME', join(sandbox, 'molylab'))
      vi.stubEnv('MOLY_REAL_HOME', join(sandbox, 'real'))
      await mkdir(join(sandbox, 'real'))
      const state = withSecrets(
        launchState(agent, join(sandbox, 'account')),
        'FOO_API_KEY',
        'EMPTY',
        'LOCKED',
        'GONE'
      )
      const stored = keychain({ [`${SERVICE}|FOO_API_KEY`]: 'value-1', [`${SERVICE}|EMPTY`]: '' })
      const deps = fakeDeps({
        baseEnv: { PATH: systemPath(), FOO_API_KEY: 'from-login-shell' },
        readSecret: async (service, account) => {
          if (account === 'LOCKED') throw new Error('keychain timed out')
          return stored(service, account)
        }
      })

      const { env, missingSecrets } = await launch(state, deps)

      expect(env['FOO_API_KEY']).toBe('value-1')
      expect(env).not.toHaveProperty('EMPTY')
      expect(env).not.toHaveProperty('LOCKED')
      const noValue = t('chat.secretNoValue')
      expect(missingSecrets).toEqual([
        { name: 'EMPTY', reason: noValue },
        { name: 'LOCKED', reason: 'keychain timed out' },
        { name: 'GONE', reason: noValue }
      ])
    }
  )

  it('a reserved name in the state is neither read nor set, so Moly keeps its own variables', async () => {
    const state = withSecrets(launchState('codex'), 'MOLY_SESSION_ID', 'GIT_CONFIG_KEY_0', 'HOME')
    const read = vi.fn(async () => 'from-secret')

    const { env, missingSecrets } = await launch(state, fakeDeps({ readSecret: read }))

    expect(read).not.toHaveBeenCalled()
    expect(env['MOLY_SESSION_ID']).toBe('s1')
    expect(env['GIT_CONFIG_KEY_0']).not.toBe('from-secret')
    expect(env['HOME']).not.toBe('from-secret')
    expect(missingSecrets).toEqual(
      ['MOLY_SESSION_ID', 'GIT_CONFIG_KEY_0', 'HOME'].map((name) => ({
        name,
        reason: t('projectSecrets.reservedName', { name })
      }))
    )
  })

  it('launchKey changes with a name or a revision and never holds a value', () => {
    const state = launchState()
    const keys = [launchKey(state, 's1', () => true)]
    withSecrets(state, 'FOO')
    keys.push(launchKey(state, 's1', () => true))
    state.projects[0].secrets[0].revision = 2
    keys.push(launchKey(state, 's1', () => true))
    state.projects[0].secrets = []
    keys.push(launchKey(state, 's1', () => true))

    expect(new Set(keys).size).toBe(3)
    expect(keys[3]).toBe(keys[0])

    withSecrets(state, 'FOO')
    expect(launchKey(state, 's1', () => true)).not.toContain('secret-value')
  })
})
