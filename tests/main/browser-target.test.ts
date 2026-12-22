import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { browserTargetRefusal, readBundleFacts } from '../../src/main/browser-target'

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }))
afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

const MOLY_EXEC = '/Applications/Moly Lab.app/Contents/MacOS/Moly Lab'
const DEV_FOLDERS = ['/Users/a/molylab/worktrees', '/Users/a/code/app']
const browser = { id: 'com.example.browser', urlSchemes: ['http', 'https', 'file'] }

it('allows a real browser', () => {
  expect(
    browserTargetRefusal('mac', '/Applications/Browser.app', browser, MOLY_EXEC, DEV_FOLDERS)
  ).toBeNull()
})

it.each([
  ['a path that is not an app', '/usr/local/bin/browser', browser, 'not-an-app'],
  ['an unreadable bundle', '/Applications/Broken.app', null, 'unreadable'],
  ['Moly by its path', '/Applications/Moly Lab.app', browser, 'moly'],
  [
    'a dev Electron under node_modules',
    '/Users/a/orca/projects/x/node_modules/electron/dist/Electron.app',
    browser,
    'dev-build'
  ],
  ['an app in a worktree', '/Users/a/molylab/worktrees/t/dist/mac/A.app', browser, 'dev-build'],
  ['an app in a project folder', '/Users/a/code/app/out/A.app', browser, 'dev-build'],
  [
    'an app without web links',
    '/Applications/Notes.app',
    { id: 'com.example.notes', urlSchemes: ['notes', 'file'] },
    'no-web-links'
  ]
] as const)('refuses %s', (_, target, bundle, reason) => {
  expect(browserTargetRefusal('mac', target, bundle, MOLY_EXEC, DEV_FOLDERS)).toBe(reason)
})

it("knows Moly's bundle id from the build config", () => {
  const appId = (JSON.parse(readFileSync('package.json', 'utf8')) as { build: { appId: string } })
    .build.appId
  const bundle = { id: appId, urlSchemes: ['https'] }
  expect(browserTargetRefusal('mac', '/Volumes/X/Copy.app', bundle, MOLY_EXEC, [])).toBe('moly')
})

it('ignores case in the folder rules on macOS', () => {
  expect(
    browserTargetRefusal('mac', '/users/A/Code/APP/out/A.app', browser, MOLY_EXEC, DEV_FOLDERS)
  ).toBe('dev-build')
})

it('applies only the path rules on Windows, ignoring case', () => {
  const moly = 'C:\\Users\\a\\AppData\\Local\\Programs\\Moly Lab\\Moly Lab.exe'
  const folders = ['C:\\Users\\a\\molylab\\worktrees']
  const refusal = (target: string): string | null =>
    browserTargetRefusal('windows', target, null, moly, folders)
  expect(refusal('C:\\Program Files\\B\\b.exe')).toBeNull()
  expect(refusal('C:\\Program Files\\B\\b.cmd')).toBe('not-an-app')
  expect(refusal(moly.toUpperCase())).toBe('moly')
  expect(refusal('C:\\code\\x\\Node_Modules\\electron\\dist\\electron.exe')).toBe('dev-build')
  expect(refusal('c:\\users\\a\\molylab\\worktrees\\t\\a.exe')).toBe('dev-build')
})

function plutilAnswers(answers: Record<string, string | Error>): void {
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, output?: { stdout: string; stderr: string }) => void
  ) => {
    const answer =
      answers[args[1] ?? ''] ??
      Object.assign(new Error('Command failed'), {
        stderr: 'Info.plist: Could not extract value, error: No value at that key path'
      })
    if (answer instanceof Error) callback(answer)
    else callback(null, { stdout: answer, stderr: '' })
  }) as never)
}

it('reads the bundle id and URL schemes through plutil with a timeout', async () => {
  plutilAnswers({
    CFBundleIdentifier: 'com.example.browser\n',
    CFBundleURLTypes: JSON.stringify([
      { CFBundleURLSchemes: ['http', 'https'] },
      { CFBundleURLName: 'no schemes' },
      { CFBundleURLSchemes: ['file', 7] }
    ])
  })
  await expect(readBundleFacts('/Applications/B.app')).resolves.toEqual({
    id: 'com.example.browser',
    urlSchemes: ['http', 'https', 'file']
  })
  expect(execFile).toHaveBeenCalledWith(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', '/Applications/B.app/Contents/Info.plist'],
    expect.objectContaining({ timeout: 2_000 }),
    expect.any(Function)
  )
})

it('reads a bundle without URL types as one without schemes', async () => {
  plutilAnswers({ CFBundleIdentifier: 'com.github.Electron' })
  await expect(readBundleFacts('/x/Electron.app')).resolves.toEqual({
    id: 'com.github.Electron',
    urlSchemes: []
  })
})

it.each(['CFBundleIdentifier', 'CFBundleURLTypes'])(
  'reads a bundle as unknown, and says why, when reading %s fails',
  async (failing) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const timeout = Object.assign(new Error('Command failed'), { killed: true, stderr: '' })
    plutilAnswers({
      CFBundleIdentifier: 'com.example.browser',
      CFBundleURLTypes: '[{"CFBundleURLSchemes":["https"]}]',
      [failing]: timeout
    })
    await expect(readBundleFacts('/x/Slow.app')).resolves.toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.any(String), timeout)
  }
)
