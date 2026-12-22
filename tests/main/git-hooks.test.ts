import { AcpSession } from '../../src/main/agents/acp-session'
import {
  mkdtemp,
  mkdir,
  readdir,
  stat,
  writeFile,
  readFile,
  rm,
  unlink,
  lstat,
  realpath,
  symlink
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import {
  installGuards,
  restoreLaunchers,
  CLIENT_HOOKS,
  shimFileNames
} from '../../src/main/finish/git-hooks'
import { cmdLauncher } from '../../src/main/guards/launcher-cmd'
import { shLauncher } from '../../src/main/guards/launcher-sh'
import { MODE_FOR_POLICY } from '../../src/main/agents/adapters'
import { exec, fixtureGitEnv, runGit } from '../fixtures/git'
import { codexExecutableEnv, guardPaths, runShim } from '../fixtures/guards'
import { ECHO_CLI, fakeCommand, STUB_BIN } from '../fixtures/fake-cli'
import { fakeBin } from '../fixtures/fake-launchers'
import { expectMode, linkFolder } from '../fixtures/fs'
import { onMac, onWindows, pathOf, shell, systemPath } from '../fixtures/platform'
import { hostPlatform } from '../test-home'
import { buildSessionLaunch, type LaunchInputs } from '../../src/main/launch'
import { defaultState } from '../../src/main/store'
import { sessionOf, taskOf } from '../fixtures/session'
import { fakeAgentCommand } from '../fixtures/fake-agent-command'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/moly' } }))

let root: string, repo: string, hooks: string, shims: string
let env: NodeJS.ProcessEnv, agent: NodeJS.ProcessEnv
const install = (): Promise<void> => installGuards(guardPaths(root))
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-guards-'))
  repo = join(root, 'repo')
  hooks = join(root, 'hooks')
  shims = join(root, 'shims')
  env = fixtureGitEnv(root)
  await runGit(env, root, 'init', '-b', 'main', repo)
  await runGit(env, repo, 'commit', '--allow-empty', '-m', 'initial')
  await runGit(env, root, 'init', '--bare', join(root, 'remote'))
  await runGit(env, repo, 'remote', 'add', 'origin', join(root, 'remote'))
  await runGit(env, repo, 'checkout', '-b', 'moly/x')
  await runGit(env, repo, 'commit', '--allow-empty', '-m', 'task')
  await install()
  agent = {
    ...env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: hooks,
    MOLY_SESSION_ID: 's1',
    GH_TOKEN: 'dummy',
    MOLY_MERGE_POLICY: 'pr',
    MOLY_DEFAULT_BRANCH: 'main',
    MOLY_TASK_REPO: repo,
    PATH: pathOf(shims, STUB_BIN, env.PATH ?? '')
  }
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('blocks default-branch pushes and local updates, allows task branches, inactive and direct', async () => {
  await expect(runGit(agent, repo, 'push', 'origin', 'HEAD:main')).rejects.toThrow(
    "blocked by this project's merge policy (pr)"
  )
  await runGit(agent, repo, 'push', 'origin', 'HEAD:moly/x')
  await expect(runGit(agent, repo, 'branch', '-f', 'main', 'HEAD')).rejects.toThrow(
    'updating main locally'
  )
  await runGit({ ...agent, MOLY_SESSION_ID: '' }, repo, 'branch', '-f', 'main', 'HEAD')
  await runGit({ ...agent, MOLY_MERGE_POLICY: 'direct' }, repo, 'push', 'origin', 'HEAD:main')
})
it('chains executable .git hooks and propagates commit failures', async () => {
  const marker = join(root, 'marker')
  await writeFile(
    join(repo, '.git/hooks/pre-commit'),
    `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`,
    { mode: 0o755 }
  )
  await expect(runGit(agent, repo, 'commit', '--allow-empty', '-m', 'blocked')).rejects.toThrow()
  expect(await readFile(marker, 'utf8')).toBe('ran\n')
})
it('chains relative husky hooks, preserving stdin, arguments and failing exit codes', async () => {
  await mkdir(join(repo, '.husky/_'), { recursive: true })
  await runGit(env, repo, 'config', 'core.hooksPath', '.husky/_')
  await writeFile(join(repo, '.husky/_/pre-push'), '#!/bin/sh\n. "$(dirname "$0")/h"\n', {
    mode: 0o755
  })
  await writeFile(join(repo, '.husky/_/h'), 'sh .husky/pre-push "$@"\n')
  await writeFile(
    join(repo, '.husky/pre-push'),
    'cat > push-input\nprintf "%s\\n" "$@" > push-args\nexit 1\n'
  )
  await expect(runGit(agent, repo, 'push', 'origin', 'HEAD:moly/x')).rejects.toThrow()
  expect(await readFile(join(repo, 'push-input'), 'utf8')).toMatch(
    /^HEAD [a-f0-9]+ refs\/heads\/moly\/x /
  )
  expect(await readFile(join(repo, 'push-args'), 'utf8')).toBe(`origin\n${join(root, 'remote')}\n`)
  await writeFile(join(repo, '.husky/pre-push'), 'echo ran > marker\n')
  await runGit(agent, repo, 'push', 'origin', 'HEAD:moly/x')
  expect(await readFile(join(repo, 'marker'), 'utf8')).toBe('ran\n')
})
it('installs every hook as an executable copy of molylab-hook, replacing missing and stale ones', async () => {
  await unlink(join(hooks, 'pre-push'))
  await install()
  await unlink(join(hooks, 'pre-push'))
  await writeFile(join(hooks, 'pre-push'), 'stale')
  await writeFile(join(shims, 'guard.sh'), 'left by an older Moly')
  await install()
  const hook = await readFile(join(hooks, 'molylab-hook'), 'utf8')
  for (const name of CLIENT_HOOKS) {
    expect((await lstat(join(hooks, name))).isFile()).toBe(true)
    await expectMode(join(hooks, name), 0o755)
    expect(await readFile(join(hooks, name), 'utf8')).toBe(hook)
  }
  expect(existsSync(join(shims, 'guard.sh'))).toBe(false)
})
it.runIf(onMac)('replaces a hook symlink with the copy without writing through it', async () => {
  await writeFile(join(root, 'elsewhere'), 'theirs')
  await unlink(join(hooks, 'pre-commit'))
  await symlink(join(root, 'elsewhere'), join(hooks, 'pre-commit'))
  await unlink(join(hooks, 'commit-msg'))
  await symlink('molylab-hook', join(hooks, 'commit-msg'))
  await install()
  const hook = await readFile(join(hooks, 'molylab-hook'), 'utf8')
  for (const name of ['pre-commit', 'commit-msg']) {
    expect((await lstat(join(hooks, name))).isFile()).toBe(true)
    expect(await readFile(join(hooks, name), 'utf8')).toBe(hook)
  }
  expect(await readFile(join(root, 'elsewhere'), 'utf8')).toBe('theirs')
})
it('installs a template with CRLF line endings as an sh file with LF only', async () => {
  const source = join(root, 'crlf-hook')
  const template = await readFile(resolve('resources/git-hooks/molylab-hook'), 'utf8')
  await writeFile(source, template.replaceAll('\n', '\r\n'))
  await installGuards({ ...guardPaths(root), hookSource: source })
  for (const name of ['molylab-hook', ...CLIENT_HOOKS])
    expect(await readFile(join(hooks, name), 'utf8')).not.toContain('\r')
  await expect(runGit(agent, repo, 'push', 'origin', 'HEAD:main')).rejects.toThrow(
    "blocked by this project's merge policy (pr)"
  )
})
it('still refuses a default-branch push and update in the task repository reached through a link', async () => {
  const link = join(root, 'repo-link')
  await linkFolder(repo, link)
  await expect(runGit(agent, link, 'push', 'origin', 'HEAD:main')).rejects.toThrow(
    "blocked by this project's merge policy (pr)"
  )
  await expect(runGit(agent, link, 'branch', '-f', 'main', 'HEAD')).rejects.toThrow(
    'updating main locally'
  )
})
it("does not call itself when the repository's hooksPath reaches Moly's hooks through a link", async () => {
  const link = join(root, 'hooks-link')
  await linkFolder(hooks, link)
  await runGit(env, repo, 'config', 'core.hooksPath', link)
  await expect(runGit(agent, repo, 'commit', '--allow-empty', '-m', 'no loop')).resolves.toContain(
    'no loop'
  )
})
it('takes a C:/ hooksPath as absolute and chains nothing when that folder is missing', async () => {
  await runGit(env, repo, 'config', 'core.hooksPath', 'C:/hooks')
  await expect(
    runGit(agent, repo, 'commit', '--allow-empty', '-m', 'windows hooks path')
  ).resolves.toContain('windows hooks path')
})

it.runIf(onMac)('never looks a C:/ hooksPath up as a folder under the work tree', async () => {
  await runGit(env, repo, 'config', 'core.hooksPath', 'C:/hooks')
  await mkdir(join(repo, 'C:', 'hooks'), { recursive: true })
  await writeFile(join(repo, 'C:', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await mkdir(join(repo, 'sub'))
  // Run from a subfolder: there the C:/hooks git would read is not the one under the work tree.
  await expect(
    exec(await shell(), ['-c', '"$0"', join(hooks, 'pre-commit')], {
      cwd: join(repo, 'sub'),
      env: agent
    })
  ).resolves.toMatchObject({ stderr: '' })
})
it.each([
  'pr merge 1',
  'api repos/o/r/merges -f base=main -f head=moly/x',
  'api repos/o/r/merges?x=1',
  'api repos/o/r/pulls/1/merge?x=1',
  'api -X PUT /repos/o/r/pulls/1/merge/',
  'api repos/o/r/pulls/1/merge',
  'api -X PUT repos/o/r/pulls/1/merge',
  'api --method=PUT repos/o/r/pulls/1/merge',
  'api -p preview repos/o/r/merges',
  'api -f body=note repos/o/r/pulls/1/merge'
])('sh gh %s hits the guard', async (args) => {
  await expect(
    exec(await shell(), ['-c', `gh ${args}`], { cwd: repo, env: agent })
  ).rejects.toThrow("blocked by this project's merge policy")
  const allowed = await exec(await shell(), ['-c', `gh ${args}`], {
    cwd: repo,
    env: { ...agent, MOLY_MERGE_POLICY: 'direct' }
  })
  expect(allowed.stdout.trim()).toBe(args)
})
it('allows views and pr-auto PR merges, but blocks direct API merges', async () => {
  expect(
    (await runShim(join(shims, 'gh'), ['pr', 'view', '1'], { env: agent })).stdout.trim()
  ).toBe('pr view 1')
  const auto = { ...agent, MOLY_MERGE_POLICY: 'pr-auto' }
  expect(
    (await runShim(join(shims, 'gh'), ['pr', 'merge', '1'], { env: auto })).stdout.trim()
  ).toBe('pr merge 1')
  await expect(
    runShim(join(shims, 'gh'), ['api', 'repos/o/r/merges'], { env: auto })
  ).rejects.toThrow('merging through gh api')
})

it('a Codex adapter shell receives the hooks and gh shim', async () => {
  vi.stubEnv('MOLY_AGENT_COMMAND', fakeAgentCommand())
  const state = defaultState()
  state.projects.push({
    id: 'project',
    spaceId: state.spaces[0].id,
    repoPath: repo,
    name: 'repo',
    slug: 'repo',
    secrets: [],
    overrides: {}
  })
  state.tasks.push(taskOf('t1', { worktreePath: repo }))
  state.sessions.push(sessionOf('s1', { taskId: 't1', agent: 'codex' }))
  const inputs: LaunchInputs = {
    hasRemote: true,
    lessons: [],
    language: 'English',
    baseEnv: { ...env, PATH: pathOf(STUB_BIN, env.PATH ?? '') },
    gitHooksDir: hooks,
    shimsDir: shims,
    defaultBranch: 'main',
    git: {
      github: { id: 'g1', login: 'fixture', ghConfigDir: '/fixture/gh', createdAt: '' },
      gh: { command: join(STUB_BIN, 'gh'), args: [] },
      ghToken: 'dummy'
    },
    molylab: null,
    preview: null,
    secrets: {},
    projectSecrets: {},
    accountConfig: { file: '', names: [] },
    claudePrecompute: false,
    historyShared: null,
    strict: null,
    platform: hostPlatform,
    codexGitDirs: null,
    grokSandbox: null,
    isolation: { platform: 'mac', home: '/fixture/home', xdgConfigHome: undefined }
  }
  try {
    for (const policy of ['pr', 'direct'] as const) {
      state.settings.mergePolicy = policy
      const launch = buildSessionLaunch(state, 's1', inputs)
      const session = await AcpSession.spawn({
        kind: 'codex',
        cwd: repo,
        pathValue: launch.env.PATH ?? '',
        nodeRunner: process.execPath,
        baseEnv: launch.env,
        onPermission: async () => {
          throw new Error('Unexpected permission')
        }
      })
      try {
        await session.initialize()
        await session.newSession()
        let output = ''
        session.on('update', ({ update }) => {
          if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text')
            output += update.content.text
        })
        if (policy === 'pr') {
          for (const command of ['git push origin HEAD:main', 'gh pr merge 1']) {
            output = ''
            await session.prompt(`SH ${command}`)
            expect(output).toContain("blocked by this project's merge policy")
            expect(output).not.toContain('exit: 0')
          }
          output = ''
          await session.prompt('SH gh pr view 1')
          expect(output).toContain('exit: 0')
          expect(output).toContain('pr view 1')
        } else {
          await session.prompt('SH gh pr merge 1')
          expect(output).toContain('exit: 0')
          expect(output).toContain('pr merge 1')
        }
      } finally {
        await session.dispose()
      }
    }
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each(['reference-transaction', 'post-rewrite'] as const)(
  'forwards buffered stdin to %s',
  async (name) => {
    await writeFile(
      join(repo, '.git/hooks', name),
      '#!/bin/sh\ncat > input\nprintf "%s\\n" "$@" > args\nexit 7\n',
      { mode: 0o755 }
    )
    await expect(
      exec(
        await shell(),
        [
          '-c',
          'printf "old new refs/heads/moly/x\\n" | "$1" "$2"',
          'hook-test',
          join(hooks, name),
          name === 'reference-transaction' ? 'prepared' : 'amend'
        ],
        { cwd: repo, env: agent }
      )
    ).rejects.toMatchObject({ code: 7 })
    expect(await readFile(join(repo, 'input'), 'utf8')).toBe('old new refs/heads/moly/x\n')
    expect(await readFile(join(repo, 'args'), 'utf8')).toBe(
      name === 'reference-transaction' ? 'prepared\n' : 'amend\n'
    )
  }
)

it('reports installation failures with a session-guard message', async () => {
  await expect(
    installGuards({ ...guardPaths(root), hookSource: join(root, 'missing') })
  ).rejects.toThrow('Could not install session guards')
})

it('expands a home-relative hooks path when chaining', async () => {
  await mkdir(join(root, 'user-hooks'))
  await runGit(env, repo, 'config', 'core.hooksPath', '~/user-hooks')
  const marker = join(root, 'marker')
  await writeFile(
    join(root, 'user-hooks/pre-commit'),
    `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`,
    { mode: 0o755 }
  )
  await expect(runGit(agent, repo, 'commit', '--allow-empty', '-m', 'blocked')).rejects.toThrow()
  expect(await readFile(marker, 'utf8')).toBe('ran\n')
})

it('guards only the task common git directory, including linked worktrees', async () => {
  const scratch = join(root, 'scratch')
  await runGit(agent, root, 'init', '-b', 'main', scratch)
  await runGit(agent, scratch, 'commit', '--allow-empty', '-m', 'scratch')
  await expect(
    runGit(
      { ...agent, MOLY_TASK_REPO: join(root, 'missing') },
      scratch,
      'commit',
      '--allow-empty',
      '-m',
      'missing task repository'
    )
  ).resolves.toContain('missing task repository')
  await runGit(agent, scratch, 'remote', 'add', 'origin', join(root, 'remote'))
  await runGit(agent, scratch, 'push', 'origin', 'main')
  await runGit(agent, root, 'clone', join(root, 'remote'), join(root, 'clone'))
  const linked = join(root, 'linked')
  await runGit(env, repo, 'worktree', 'add', '-b', 'linked', linked)
  await expect(runGit(agent, linked, 'branch', '-f', 'main', 'HEAD')).rejects.toThrow(
    'updating main locally'
  )
})

it('allows pack-refs and gc without moving the default branch', async () => {
  const before = await runGit(env, repo, 'rev-parse', 'main')
  await runGit(agent, repo, 'pack-refs', '--all')
  await runGit(agent, repo, 'gc')
  expect(await runGit(env, repo, 'rev-parse', 'main')).toBe(before)
  await expect(runGit(agent, repo, 'branch', '-f', 'main', 'HEAD')).rejects.toThrow(
    'updating main locally'
  )
})

it.each(['manual', 'pr'])('refuses repository flag spellings under %s', async (policy) => {
  for (const args of [
    ['-R', 'o/r', 'pr', 'merge', '1'],
    ['--repo=o/r', 'pr', 'merge', '1'],
    ['pr', '-R', 'o/r', 'merge', '1'],
    ['pr', '--repo', 'o/r', 'merge', '1'],
    ['-Ro/r', 'pr', 'merge', '1'],
    ['pr', '--repo=o/r', 'merge', '1']
  ]) {
    await expect(
      runShim(join(shims, 'gh'), args, { env: { ...agent, MOLY_MERGE_POLICY: policy } })
    ).rejects.toThrow('blocked by this project')
  }
})

it.each([
  ['api', 'repos/o/r/issues/1/comments', '-f', 'body=see /merges'],
  ['api', '-f', 'body=see /merges', 'repos/o/r/issues/1/comments'],
  ['api', '--field=body=see /merges', 'repos/o/r/issues/1/comments'],
  ['api', '--hostname', 'example.com', 'repos/o/r/issues'],
  ['api', 'repos/o/r/issues', '--jq', '.merges']
])('allows harmless API arguments: %j', async (...args) => {
  expect((await runShim(join(shims, 'gh'), args, { env: agent })).stdout.trim()).toBe(
    args.join(' ')
  )
})

it.each([false, true])('blocks deleting the default branch (packed: %s)', async (packed) => {
  if (packed) await runGit(env, repo, 'pack-refs', '--all')
  await expect(runGit(agent, repo, 'branch', '-D', 'main')).rejects.toThrow('updating main locally')
  expect(await runGit(env, repo, 'rev-parse', '--verify', 'main')).toMatch(/^[a-f0-9]+$/)
})

const caseInsensitiveVolume = (): boolean => existsSync(join(repo, '.git/head'))

it.each([false, true])(
  'on a case-insensitive volume refuses the default branch in any letter case, whatever core.ignorecase says (packed: %s)',
  async (packed) => {
    // A case-sensitive volume gets the lowercase `head` a case-insensitive one shows the hook.
    if (!caseInsensitiveVolume()) await writeFile(join(repo, '.git/head'), '')
    await runGit(env, repo, 'config', 'core.ignorecase', 'false')
    if (packed) await runGit(agent, repo, 'pack-refs', '--all')
    const before = await runGit(env, repo, 'rev-parse', 'main')
    for (const args of [
      ['branch', '-f', 'MAIN', 'HEAD'],
      ['branch', '-f', 'Main', 'HEAD'],
      ['update-ref', 'refs/heads/Main', 'HEAD']
    ]) {
      await expect(runGit(agent, repo, ...args)).rejects.toThrow('updating main locally')
    }
    if (!packed) {
      await expect(
        exec(
          await shell(),
          ['-c', 'printf "%s %040d refs/heads/MAIN\\n" "$2" 0 | "$1" prepared', 'hook-test'].concat(
            [join(hooks, 'reference-transaction'), before]
          ),
          { cwd: repo, env: agent }
        )
      ).rejects.toMatchObject({ stderr: expect.stringContaining('updating main locally') })
    }
    expect(await runGit(env, repo, 'rev-parse', 'main')).toBe(before)
    for (const name of ['mainline', 'Mainline', 'MAIN-x']) {
      await runGit(agent, repo, 'branch', '-f', name, 'HEAD')
    }
  }
)

it('on a case-sensitive volume a differently cased name is a separate branch, whatever core.ignorecase says', async ({
  skip
}) => {
  if (caseInsensitiveVolume()) skip()
  await runGit(env, repo, 'config', 'core.ignorecase', 'true')
  const before = await runGit(env, repo, 'rev-parse', 'main')
  await runGit(agent, repo, 'branch', '-f', 'MAIN', 'HEAD')
  expect(await runGit(env, repo, 'rev-parse', 'MAIN')).toBe(
    await runGit(env, repo, 'rev-parse', 'HEAD')
  )
  expect(await runGit(env, repo, 'rev-parse', 'main')).toBe(before)
})

it.each([undefined, ''])('the gh shim refuses to run without GH_TOKEN (%s)', async (token) => {
  await expect(
    runShim(join(shims, 'gh'), ['pr', 'view', '1'], {
      env: { ...agent, GH_TOKEN: token, MOLY_MERGE_POLICY: 'direct' }
    })
  ).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: 'This command is not available in this session.\n'
  })
})

it('the gh shim allows commands outside a session without GH_TOKEN', async () => {
  const result = await runShim(join(shims, 'gh'), ['pr', 'view', '1'], {
    env: { ...agent, GH_TOKEN: undefined, MOLY_SESSION_ID: undefined }
  })
  expect(result.stdout.trim()).toBe('pr view 1')
})

const refused = { code: 1, stdout: '', stderr: 'This command is not available in this session.\n' }

it.each([
  ['auth', 'token'],
  ['auth', 'switch'],
  ['auth', 'login'],
  ['auth', 'logout'],
  ['auth', 'refresh'],
  ['auth', 'setup-git'],
  ['auth', 'status', '-t'],
  ['auth', 'status', '--show-token'],
  ['--hostname', 'github.com', 'auth', 'token']
])('refuses stored login commands: %j', async (...args) => {
  await expect(runShim(join(shims, 'gh'), args, { env: agent })).rejects.toMatchObject(refused)
})

it.each([
  ['auth', 'status'],
  ['auth', 'git-credential']
])('allows auth %j', async (...args) => {
  expect((await runShim(join(shims, 'gh'), args, { env: agent })).stdout.trim()).toBe(
    args.join(' ')
  )
})

it('refuses a foreign gh folder before checking merge policy', async () => {
  await expect(
    runShim(join(shims, 'gh'), ['pr', 'merge'], {
      env: { ...agent, GH_CONFIG_DIR: '/foreign', MOLY_GH_CONFIG_DIR: '/own' }
    })
  ).rejects.toMatchObject(refused)
})

it.each([
  ['claude', 'CLAUDE_CONFIG_DIR'],
  ['codex', 'CODEX_HOME']
])('%s refuses changed and missing folders', async (bin, variable) => {
  for (const value of ['/foreign', undefined]) {
    await expect(
      runShim(join(shims, bin), ['--version'], {
        env: { ...agent, [variable]: value, [`MOLY_${variable}`]: '/own' }
      })
    ).rejects.toMatchObject(refused)
  }
})

it.each([undefined, '/own folder'])(
  'claude preserves PATH and arguments for folder %s',
  async (folder) => {
    const result = await runShim(join(shims, 'claude'), ['hello world'], {
      env: { ...agent, CLAUDE_CONFIG_DIR: folder, MOLY_CLAUDE_CONFIG_DIR: folder ?? '' }
    })
    expect(result.stdout).toBe(
      `${resolve('tests/fixtures/stub-bin/claude')}\n${agent.PATH}\nhello world\n`
    )
  }
)

// Windows: one plain-argument case per shim through its .cmd twin, as PowerShell and cmd start it.
it.runIf(onWindows)('gh.cmd runs an allowed command from cmd.exe', async () => {
  const result = await runShim(join(shims, 'gh.cmd'), ['pr', 'view', '1'], { env: agent })
  expect(result.stdout.trim()).toBe('pr view 1')
})
it.runIf(onWindows)('claude.cmd hands its arguments to the real claude from cmd.exe', async () => {
  const result = await runShim(join(shims, 'claude.cmd'), ['hello'], {
    env: { ...agent, CLAUDE_CONFIG_DIR: undefined, MOLY_CLAUDE_CONFIG_DIR: '' }
  })
  expect(result.stdout).toContain('hello')
})
it.runIf(onWindows).each([
  ['codex', 'CODEX_HOME'],
  ['grok', 'GROK_HOME']
])('%s.cmd refuses a foreign folder from cmd.exe', async (bin, variable) => {
  await expect(
    runShim(join(shims, `${bin}.cmd`), ['--version'], {
      env: { ...agent, [variable]: '/foreign', [`MOLY_${variable}`]: '/own' }
    })
  ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(refused.stderr.trim()) })
})

it('nested claude commands meet both gh and codex shims', async () => {
  const result = await runShim(join(shims, 'claude'), ['nested'], { env: agent })
  expect(result.stdout).toBe('gh:1\ncodex:1\n')
  expect(result.stderr).toBe(refused.stderr.repeat(2))
})

it('a missing real executable exits 127 with a message', async () => {
  await expect(
    runShim(join(shims, 'claude'), [], {
      env: { ...agent, PATH: pathOf(shims, systemPath()) }
    })
  ).rejects.toMatchObject({ code: 127, stderr: 'claude not found on PATH\n' })
})

it('codex runs the matching folder with PATH unchanged', async () => {
  const bin = await fakeBin(join(root, 'real tools'), { codex: ECHO_CLI })
  const path = pathOf(shims, bin, systemPath())
  const result = await runShim(join(shims, 'codex'), ['exec', 'hello world'], {
    env: { ...agent, PATH: path, CODEX_HOME: '/own', MOLY_CODEX_HOME: '/own', ECHO_ENV: 'PATH' }
  })
  expect(result.stdout).toBe(`${ECHO_CLI}\nexec\nhello world\n--env--\nPATH=${path}\n`)
})

it('the grok shim refuses an empty or foreign GROK_HOME inside a session and runs the real grok with the matching one', async () => {
  const bin = await fakeBin(join(root, 'real tools'), { grok: ECHO_CLI })
  const grokEnv = {
    ...agent,
    PATH: pathOf(shims, bin, systemPath()),
    MOLY_GROK_HOME: '/own',
    ECHO_ENV: 'GROK_HOME'
  }
  for (const [value, own] of [
    [undefined, '/own'],
    ['', '/own'],
    ['/foreign', '/own'],
    [undefined, ''],
    ['', '']
  ]) {
    await expect(
      runShim(join(shims, 'grok'), ['agent', 'stdio'], {
        env: { ...grokEnv, GROK_HOME: value, MOLY_GROK_HOME: own }
      })
    ).rejects.toMatchObject(refused)
  }
  const result = await runShim(join(shims, 'grok'), ['agent', 'stdio'], {
    env: { ...grokEnv, GROK_HOME: '/own' }
  })
  expect(result.stdout).toBe(`${ECHO_CLI}\nagent\nstdio\n--env--\nGROK_HOME=/own\n`)
})

it.each([
  ['claude', 'CLAUDE_CONFIG_DIR'],
  ['codex', 'CODEX_HOME']
])('%s refuses inside a Grok session', async (bin, variable) => {
  for (const value of [undefined, '/own']) {
    await expect(
      runShim(join(shims, bin), ['--version'], {
        env: {
          ...agent,
          [variable]: value,
          [`MOLY_${variable}`]: value ?? '',
          GROK_HOME: '/grok',
          MOLY_GROK_HOME: '/grok'
        }
      })
    ).rejects.toMatchObject(refused)
  }
})

it('folder shims allow a changed folder outside a session', async () => {
  const result = await runShim(join(shims, 'claude'), ['hello'], {
    env: { ...agent, MOLY_SESSION_ID: undefined, CLAUDE_CONFIG_DIR: '/foreign' }
  })
  expect(result.stdout).toContain('hello\n')
})

it('the merge checks still run after the account checks', async () => {
  await expect(
    runShim(join(shims, 'gh'), ['pr', 'merge', '1'], {
      env: { ...agent, GH_CONFIG_DIR: '/own', MOLY_GH_CONFIG_DIR: '/own' }
    })
  ).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining("blocked by this project's merge policy (pr)")
  })
})

it('installGuards writes the Codex rules for the Keychain, the Windows credential tools and sudo with pmset, each with the refusal message quoted', async () => {
  const target = join(root, 'guards/codex.rules')
  const sudo = '["sudo", "/usr/bin/sudo"]'
  const flag =
    '["-n", "--non-interactive", "-E", "--preserve-env", "-H", "--set-home", "-uroot", "--user=root", "-nuroot", "--"]'
  const asRoot = '["-u", "--user", "-nu"], "root"'
  const pmset = '["pmset", "/usr/bin/pmset"]'
  const expected = [
    '"security"',
    ...['cmdkey', 'vaultcmd'].flatMap((tool) =>
      [tool, `${tool}.exe`].flatMap((name) => [`"${name}"`, `"${name.toUpperCase()}"`])
    ),
    [sudo, pmset],
    [sudo, flag, pmset],
    [sudo, asRoot, pmset],
    [sudo, flag, asRoot, pmset],
    [sudo, asRoot, flag, pmset],
    ['"env"', sudo, pmset]
  ]
    .map(
      (pattern) =>
        `prefix_rule(pattern = [${[pattern].flat().join(', ')}], decision = "forbidden", justification = "This command is not available in this session.")\n`
    )
    .join('')
  expect(await readFile(target, 'utf8')).toBe(expected)
  await writeFile(target, 'stale rule')
  await install()
  expect(await readFile(target, 'utf8')).toBe(expected)
})

it('the codex wrapper starts app-server with the Moly profile and no login shell, running the codex Moly names', async () => {
  const bin = await fakeBin(join(root, 'real tools'), { codex: ECHO_CLI })
  const decoy = join(root, 'decoy.mjs')
  await writeFile(decoy, "console.log('decoy')\n")
  const decoys = await fakeBin(join(root, 'decoys'), { codex: decoy })
  const keychainDeny = '"/Users/a/Library/Keychains"="deny"'
  const env = {
    PATH: pathOf(decoys, systemPath()),
    ...codexExecutableEnv(fakeCommand(bin, 'codex')),
    MOLY_CODEX_CREDENTIAL_DENY: keychainDeny
  }
  const wrapper = guardPaths(root).codexWrapperFile
  const profile = MODE_FOR_POLICY.codex?.full.replace(/^permission-profile:/, '')

  const appServer = await runShim(wrapper, ['app-server', '-c', 'hooks={}'], { env })
  const other = await runShim(wrapper, ['--version'], { env })

  expect(appServer.stdout.split('\n')).toEqual([
    ECHO_CLI,
    'app-server',
    '-c',
    `permissions.${profile}.extends=":workspace"`,
    '-c',
    `permissions.${profile}.network.enabled=true`,
    '-c',
    `permissions.${profile}.filesystem={${keychainDeny}}`,
    '-c',
    'default_permissions=":workspace"',
    '-c',
    'approval_policy="never"',
    '-c',
    'allow_login_shell=false',
    '-c',
    'hooks={}',
    ''
  ])
  expect(other.stdout).toBe(`${ECHO_CLI}\n--version\n`)
  await expect(runShim(wrapper, ['app-server'], { env: { PATH: env.PATH } })).rejects.toMatchObject(
    {
      stdout: ''
    }
  )
})

it('on Windows writes the sh and .cmd twins, the wrapper and the no-op helpers; on macOS the sh set', async () => {
  expect(await readdir(shims)).toEqual([...shimFileNames(hostPlatform)].sort())
  expect(await readdir(join(root, 'guards'))).toEqual(
    onMac ? ['codex', 'codex.rules'] : ['codex.cmd', 'codex.rules', 'no-browser.cmd', 'no-prompt']
  )

  const windowsRoot = join(root, 'windows')
  const guards = join(windowsRoot, 'guards')
  const system = {
    platform: 'windows' as const,
    noPromptFile: join(guards, 'no-prompt'),
    noBrowserFile: join(guards, 'no-browser.cmd')
  }
  const paths = {
    ...guardPaths(windowsRoot),
    system,
    codexWrapperFile: join(guards, 'codex.cmd')
  }
  await installGuards(paths)
  expect(await readdir(paths.shimsDir)).toEqual([...shimFileNames('windows')].sort())
  expect(await readdir(guards)).toEqual(['codex.cmd', 'codex.rules', 'no-browser.cmd', 'no-prompt'])
  const unavailable =
    'Moly could not check this command, so it did not run. Restart Moly and try again.'
  const { runner, script } = paths.policy
  const read = (file: string): Promise<string> => readFile(file, 'utf8')
  expect(await read(join(paths.shimsDir, 'gh'))).toBe(
    shLauncher({
      runner,
      policy: script,
      name: 'gh',
      ownDir: await realpath(paths.shimsDir),
      drop: ['ELECTRON_RUN_AS_NODE'],
      unavailable
    })
  )
  expect(await read(join(paths.shimsDir, 'gh.cmd'))).toBe(
    cmdLauncher({ runner, policy: script, name: 'gh', ownDir: paths.shimsDir, unavailable })
  )
  expect(await read(paths.codexWrapperFile)).toBe(
    cmdLauncher({ runner, policy: script, name: 'codex-wrapper', ownDir: guards, unavailable })
  )
  expect(await read(system.noPromptFile)).toBe('#!/bin/sh\nexit 1\n')
  expect(await read(system.noBrowserFile)).toBe('@exit /b 0\r\n')
})
it('leaves an unchanged launcher in place and replaces a changed one, saying whether it wrote any', async () => {
  const gh = join(shims, 'gh')
  const claude = join(shims, 'claude')
  const before = await readFile(claude, 'utf8')
  const inode = (await stat(gh)).ino
  await writeFile(claude, 'changed')
  expect(await restoreLaunchers(guardPaths(root))).toBe(true)
  expect((await stat(gh)).ino).toBe(inode)
  expect(await readFile(claude, 'utf8')).toBe(before)
  expect(await restoreLaunchers(guardPaths(root))).toBe(false)
})
it('names four shim files on macOS and eight on Windows', () => {
  expect(shimFileNames('mac')).toEqual(['claude', 'codex', 'grok', 'gh'])
  expect(shimFileNames('windows')).toEqual([
    'claude',
    'claude.cmd',
    'codex',
    'codex.cmd',
    'grok',
    'grok.cmd',
    'gh',
    'gh.cmd'
  ])
})
