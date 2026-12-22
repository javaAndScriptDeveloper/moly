import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { normaliseEnvNames } from '../src/main/env/env-names'
import { homeEnv } from '../src/main/env/home-env'
import type { GuardSystem } from '../src/main/finish/git-hooks'
import type { Platform } from '../src/shared/platform'
import { fakeLaunchers } from '../tests/fixtures/fake-launchers'
import { fakeLidEnv } from '../tests/fixtures/fake-lid'
import { hostPlatform } from '../tests/test-home'
import { APP_ROOT, EXECUTABLE } from '../scripts/windows-bundle.mjs'
import { windowsPackagedRoot } from '../scripts/suite-plan.mjs'

// The one file in e2e/ that spells what differs between macOS and Windows; e2e-portability.test.ts
// keeps the rest of the folder free of it.

const systemRoot = (env: NodeJS.ProcessEnv): string =>
  normaliseEnvNames(env, 'windows')['SYSTEMROOT'] ?? 'C:\\Windows'

/** The system folders a launched program finds tools in, beside the ones a test adds. */
export function systemDirs(platform: Platform, env: NodeJS.ProcessEnv, gitDir: string): string[] {
  if (platform === 'mac') return ['/usr/bin', '/bin']
  const root = systemRoot(env)
  return [gitDir, win32.join(root, 'System32'), root]
}

const delimiter = (platform: Platform): string =>
  platform === 'mac' ? posix.delimiter : win32.delimiter

export function joinPath(platform: Platform, dirs: string[]): string {
  return dirs.join(delimiter(platform))
}

/** The folder on `env`'s PATH that holds git; the git a fixture PATH keeps. */
export function gitDirOnPath(platform: Platform, env: NodeJS.ProcessEnv): string {
  const git = platform === 'mac' ? 'git' : 'git.exe'
  const path = normaliseEnvNames(env, platform)['PATH'] ?? ''
  const dirs = path.split(delimiter(platform))
  const found = dirs.find((dir) => dir !== '' && existsSync(join(dir, git)))
  if (found === undefined) throw new Error(`No ${git} on PATH; the e2e suite needs git installed.`)
  return found
}

/** A PATH of `extra`, this Node's folder and the system folders, with nothing else of the developer's. */
export function fixturePath(extra: string[] = []): string {
  const system = systemDirs(hostPlatform, process.env, gitDirOnPath(hostPlatform, process.env))
  return joinPath(hostPlatform, [...extra, dirname(process.execPath), ...system])
}

const FIXTURE_FAKES = ['claude', 'codex', 'gh', 'grok']

let windowsBin: string | undefined

/**
 * tests/fixtures/bin as PATH finds it on this system. Windows finds a program only by an extension, so
 * there the fakes get launchers, written on first use into a folder of this worker's own and removed
 * when it exits.
 */
export function fixtureBin(): string {
  const source = resolve('tests/fixtures/bin')
  if (hostPlatform === 'mac') return source
  if (windowsBin !== undefined) return windowsBin
  const bin = mkdtempSync(join(tmpdir(), 'moly-e2e-bin-'))
  process.on('exit', () => rmSync(bin, { recursive: true, force: true, maxRetries: 3 }))
  for (const name of FIXTURE_FAKES)
    for (const file of fakeLaunchers(name, process.execPath, join(source, name), 'windows'))
      writeFileSync(join(bin, file.name), file.text, { mode: file.mode })
  windowsBin = bin
  return bin
}

export interface HiddenState {
  hidden: boolean | null
  dockVisible: boolean | null
  focused: boolean
  windows: { visible: boolean; opacity: number }[]
}

/** How a test-hidden start looks; Windows has neither an app-wide hidden state nor a Dock. */
export function expectedHidden(platform: Platform): HiddenState {
  const windows = [{ visible: true, opacity: 0 }]
  return platform === 'mac'
    ? { hidden: false, dockVisible: false, focused: false, windows }
    : { hidden: null, dockVisible: null, focused: false, windows }
}

/** Where freed items land under `home`; null on Windows, whose Recycle Bin is no folder to look in. */
export function trashFolder(platform: Platform, home: string): string | null {
  return platform === 'mac' ? join(home, '.Trash') : null
}

/** The packages of the vendors' own CLI binaries, which the macOS bundle must leave out. */
export const MAC_VENDOR_BINARIES = [
  '@anthropic-ai/claude-agent-sdk-darwin-arm64',
  '@openai/codex-darwin-arm64'
]

export interface PackagedLayout {
  executable: string
  appRoot: string
  cwd: string
}

/** Where the packaged app is and the folder a launch from Finder or the Start menu starts it in. */
export function packagedLayout(
  platform: Platform,
  repo: string,
  env: NodeJS.ProcessEnv
): PackagedLayout {
  if (platform === 'mac') {
    const bundle = join(repo, 'dist/mac-arm64/Moly.app')
    return {
      executable: join(bundle, 'Contents/MacOS/Moly'),
      appRoot: join(bundle, 'Contents/Resources/app'),
      cwd: '/'
    }
  }
  const root = windowsPackagedRoot(repo, env)
  return {
    executable: win32.join(root, EXECUTABLE),
    appRoot: win32.join(root, APP_ROOT),
    cwd: systemRoot(env)
  }
}

/**
 * The env a launch from Finder or the Start menu gives, with the home, user data and worktrees under
 * `dir`. Windows has no SHELL; its Path holds the system folders only.
 */
export function minimalLaunchEnv(
  platform: Platform,
  dir: string,
  base: NodeJS.ProcessEnv,
  gitDir: string
): Record<string, string> {
  const home = join(dir, 'home')
  const moly = {
    MOLY_USER_DATA: join(dir, 'user-data'),
    MOLY_WORKTREE_ROOT: join(dir, 'worktrees'),
    MOLY_TEST_HIDDEN: '1',
    MOLY_TEST_LID: fakeLidEnv(join(dir, 'lid'))
  }
  if (platform === 'mac')
    return {
      HOME: home,
      USER: base['USER'] ?? 'test',
      SHELL: '/bin/zsh',
      LOGNAME: base['LOGNAME'] ?? base['USER'] ?? 'test',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: tmpdir(),
      ...moly
    }
  const env = normaliseEnvNames(base, 'windows')
  // HOME is for Git for Windows in a child; the Start menu sets none.
  const profile = Object.entries(homeEnv(home, 'windows')).filter(([name]) => name !== 'HOME')
  return {
    ...Object.fromEntries(profile),
    SystemRoot: systemRoot(env),
    ComSpec: env['COMSPEC'] ?? win32.join(systemRoot(env), 'System32', 'cmd.exe'),
    PATHEXT: env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD',
    Path: joinPath('windows', systemDirs('windows', env, gitDir)),
    ...moly
  }
}

/** The guard files a packaged check writes under `guards`, for this system. */
export function guardFiles(
  platform: Platform,
  guards: string
): { system: GuardSystem; codexWrapperFile: string } {
  return platform === 'mac'
    ? { system: { platform }, codexWrapperFile: join(guards, 'codex') }
    : {
        system: {
          platform,
          noPromptFile: join(guards, 'no-prompt'),
          noBrowserFile: join(guards, 'no-browser.cmd')
        },
        codexWrapperFile: join(guards, 'codex.cmd')
      }
}

/** How a terminal starts the shim `name`: the file itself on macOS, its .cmd through cmd.exe on Windows. */
export function shimCommand(
  platform: Platform,
  shimsDir: string,
  name: string,
  args: string[]
): { file: string; args: string[] } {
  if (platform === 'mac') return { file: join(shimsDir, name), args }
  return { file: 'cmd.exe', args: ['/d', '/c', join(shimsDir, `${name}.cmd`), ...args] }
}
