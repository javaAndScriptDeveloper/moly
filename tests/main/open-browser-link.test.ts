import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, shell } from 'electron'
import { EventEmitter } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { browserLinkOpener } from '../../src/main/open-browser-link'
import { appendStartLog } from '../../src/main/start-log'
import { t } from '../../src/renderer/src/strings/t'

vi.mock('electron', () => ({
  app: {
    getApplicationInfoForProtocol: vi.fn(async () => ({ path: '/Applications/Browser.app' }))
  },
  shell: { openExternal: vi.fn(async () => undefined), openPath: vi.fn() }
}))
const system = vi.hoisted(() => ({ platform: 'mac' as 'mac' | 'windows' }))
vi.mock('../../src/main/platform', () => ({
  get platform() {
    return system.platform
  }
}))
vi.mock('../../src/main/start-log', () => ({ appendStartLog: vi.fn() }))
vi.mock('node:fs/promises', () => ({ stat: vi.fn(async () => ({ isFile: () => true })) }))
const BROWSER_PLIST = {
  CFBundleIdentifier: 'com.example.browser',
  CFBundleURLTypes: '[{"CFBundleURLSchemes":["http","https"]}]'
}
// plist: what plutil reads per key, an Error for a failed run; a missing key fails as plutil does.
// openFails: /usr/bin/open fails.
const fakes = vi.hoisted(() => ({
  plist: {} as Record<string, string | Error | undefined>,
  openFails: false
}))
vi.mock('node:child_process', () => ({
  execFile: vi.fn((file: string, args: string[], _options, callback) => {
    if (file === '/usr/bin/plutil') {
      const value = fakes.plist[args[1] ?? '']
      if (value === undefined)
        return callback(
          Object.assign(new Error('Command failed'), { stderr: 'No value at that key path' })
        )
      return value instanceof Error
        ? callback(value)
        : callback(null, { stdout: value, stderr: '' })
    }
    if (fakes.openFails) throw new Error('detail')
    return callback(null, { stdout: '', stderr: '' })
  }),
  spawn: vi.fn()
}))
let openBrowserLink = browserLinkOpener()
beforeEach(() => {
  openBrowserLink = browserLinkOpener()
  fakes.plist = { ...BROWSER_PLIST }
  fakes.openFails = false
})
afterEach(() => {
  system.platform = 'mac'
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

function loggedLine(): string {
  return vi.mocked(appendStartLog).mock.lastCall?.[0].replace(/^\S+ /, '') ?? ''
}

function browserAt(path: string): void {
  vi.mocked(app.getApplicationInfoForProtocol).mockResolvedValueOnce({ path } as Awaited<
    ReturnType<typeof app.getApplicationInfoForProtocol>
  >)
}

function startsWindowed(): void {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
  vi.mocked(spawn).mockImplementationOnce(() => {
    queueMicrotask(() => child.emit('spawn'))
    return child as never
  })
}

it.each(['http://example.com', 'https://example.com'])('opens %s externally', async (url) => {
  await expect(openBrowserLink(url, 'chat-link')).resolves.toBeNull()
  expect(shell.openExternal).toHaveBeenCalledWith(url)
  expect(vi.mocked(execFile).mock.calls.map(([file]) => file)).not.toContain('/usr/bin/open')
  expect(loggedLine()).toBe(
    'open feature=chat-link kind=web-link app=com.example.browser outcome=opened'
  )
})

it.each(['html', 'command', 'sh'])(
  'opens .%s in the default browser, never the file handler',
  async (extension) => {
    const url = `file:///tmp/my%20file.${extension}#section`
    await expect(openBrowserLink(url, 'chat-link')).resolves.toBeNull()
    expect(stat).toHaveBeenCalledWith(`/tmp/my file.${extension}`)
    expect(app.getApplicationInfoForProtocol).toHaveBeenCalledWith('https://example.com')
    expect(execFile).toHaveBeenLastCalledWith(
      '/usr/bin/open',
      ['-a', '/Applications/Browser.app', 'file:///tmp/my%20file.' + extension + '#section'],
      { cwd: '/var/empty', timeout: 10_000 },
      expect.any(Function)
    )
    expect(shell.openExternal).not.toHaveBeenCalled()
    expect(shell.openPath).not.toHaveBeenCalled()
    expect(loggedLine()).toBe(
      'open feature=chat-link kind=file app=com.example.browser outcome=opened'
    )
  }
)

it.each(['ENOENT', 'ENOTDIR'])(
  'reports a missing file (%s) without opening anything',
  async (code) => {
    vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('detail'), { code }))
    await expect(openBrowserLink('file:///tmp/missing.html', 'chat-link')).rejects.toThrow(
      'The linked file does not exist'
    )
    expect(execFile).not.toHaveBeenCalled()
    expect(shell.openExternal).not.toHaveBeenCalled()
  }
)

it('reports inaccessible files', async () => {
  vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error('detail'), { code: 'EACCES' }))
  await expect(openBrowserLink('file:///tmp/private.html', 'chat-link')).rejects.toThrow(
    'Could not open the link in your browser'
  )
  expect(execFile).not.toHaveBeenCalled()
})

it('reports browser lookup failures without falling back to a file handler', async () => {
  vi.mocked(app.getApplicationInfoForProtocol).mockRejectedValueOnce(new Error('detail'))
  await expect(openBrowserLink('file:///tmp/a.html', 'chat-link')).rejects.toThrow(
    'Could not open the link in your browser'
  )
  expect(execFile).not.toHaveBeenCalled()
  expect(shell.openExternal).not.toHaveBeenCalled()
})

it('reports launch failures', async () => {
  fakes.openFails = true
  await expect(openBrowserLink('file:///tmp/a.html', 'chat-link')).rejects.toThrow(
    'Could not open the link in your browser'
  )
  expect(loggedLine()).toBe(
    'open feature=chat-link kind=file app=com.example.browser outcome=failed'
  )
})

it.each(['javascript:alert(1)', 'file://remote/tmp/a', 'file:///tmp/a%00.html'])(
  'rejects unsafe URL %s',
  async (url) => {
    await expect(openBrowserLink(url, 'chat-link')).rejects.toThrow(
      'Could not open the link in your browser'
    )
    expect(execFile).not.toHaveBeenCalled()
    expect(shell.openExternal).not.toHaveBeenCalled()
  }
)

it.each([
  ['a folder or app bundle', 'file:///Applications/Tool.app', false],
  ['a link file', 'file:///tmp/site.webloc', true]
])('refuses %s', async (_, url, isFile) => {
  vi.mocked(stat).mockResolvedValueOnce({ isFile: () => isFile } as Awaited<
    ReturnType<typeof stat>
  >)
  await expect(openBrowserLink(url, 'chat-link')).rejects.toThrow(t('chat.openLinkFailed'))
  expect(execFile).not.toHaveBeenCalled()
})

it('starts the browser executable with the file URL on Windows, without open', async () => {
  system.platform = 'windows'
  browserAt('C:\\Program Files\\B\\b.exe')
  startsWindowed()
  await openBrowserLink('file:///tmp/a.html#s', 'chat-link')
  expect(spawn).toHaveBeenCalledWith(
    'C:\\Program Files\\B\\b.exe',
    ['file:///tmp/a.html#s'],
    expect.objectContaining({ stdio: 'ignore', windowsHide: false })
  )
  expect(execFile).not.toHaveBeenCalled()
})

it.each([
  ['a dev Electron', '/code/x/node_modules/electron/dist/Electron.app', 'Electron'],
  ['an app in a project folder', '/code/app/dist/Tool.app', 'Tool']
])(
  'opens a file link in Safari instead of %s, saying so once per app per run',
  async (_, path, name) => {
    const notice = t('chat.openedInBuiltInBrowser', { app: name, browser: 'Safari' })
    browserAt(path)
    await expect(
      openBrowserLink('file:///tmp/a.command#s', 'chat-link', ['/code/app'])
    ).resolves.toBe(notice)
    expect(loggedLine()).toBe(
      'open feature=chat-link kind=file app=com.example.browser outcome=refused refusal=dev-build'
    )
    expect(execFile).toHaveBeenLastCalledWith(
      '/usr/bin/open',
      ['-b', 'com.apple.Safari', 'file:///tmp/a.command#s'],
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function)
    )
    expect(execFile).not.toHaveBeenCalledWith(
      '/usr/bin/open',
      expect.arrayContaining(['-a']),
      expect.anything(),
      expect.any(Function)
    )
    browserAt(path)
    await expect(
      openBrowserLink('file:///tmp/a.html', 'chat-link', ['/code/app'])
    ).resolves.toBeNull()
    expect(shell.openPath).not.toHaveBeenCalled()
  }
)

it('falls back when the default app has no web links in its Info.plist', async () => {
  fakes.plist = { CFBundleIdentifier: 'com.example.notes' }
  browserAt('/Applications/Notes.app')
  await expect(openBrowserLink('file:///tmp/a.html', 'chat-link')).resolves.toBe(
    t('chat.openedInBuiltInBrowser', { app: 'Notes', browser: 'Safari' })
  )
  expect(execFile).toHaveBeenLastCalledWith(
    '/usr/bin/open',
    ['-b', 'com.apple.Safari', 'file:///tmp/a.html'],
    expect.anything(),
    expect.any(Function)
  )
})

it('starts Edge from its install folder when the Windows default app is a dev build', async () => {
  system.platform = 'windows'
  vi.stubEnv('PROGRAMFILES(X86)', 'C:\\Program Files (x86)')
  browserAt('C:\\code\\x\\node_modules\\electron\\dist\\electron.exe')
  startsWindowed()
  await expect(openBrowserLink('file:///C:/tmp/a.html', 'chat-link')).resolves.toBe(
    t('chat.openedInBuiltInBrowser', { app: 'electron', browser: 'Microsoft Edge' })
  )
  expect(spawn).toHaveBeenCalledWith(
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ['file:///C:/tmp/a.html'],
    expect.objectContaining({ windowsHide: false })
  )
})

it('reports the link as not opened when Windows has no Edge to fall back to', async () => {
  system.platform = 'windows'
  vi.stubEnv('PROGRAMFILES(X86)', '')
  vi.stubEnv('PROGRAMFILES', '')
  vi.stubEnv('LOCALAPPDATA', '')
  browserAt('C:\\code\\x\\node_modules\\electron\\dist\\other.exe')
  await expect(openBrowserLink('file:///C:/tmp/a.html', 'chat-link')).rejects.toThrow(
    t('chat.openLinkFailed')
  )
  expect(spawn).not.toHaveBeenCalled()
})

it('says it could not check the default app when its Info.plist cannot be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  fakes.plist = {
    ...BROWSER_PLIST,
    CFBundleIdentifier: Object.assign(new Error('Command failed'), { killed: true, stderr: '' })
  }
  browserAt('/Applications/Busy Browser.app')
  await expect(openBrowserLink('file:///tmp/a.html', 'chat-link')).resolves.toBe(
    t('chat.openedUncheckedInBuiltInBrowser', { app: 'Busy Browser', browser: 'Safari' })
  )
  expect(execFile).toHaveBeenLastCalledWith(
    '/usr/bin/open',
    ['-b', 'com.apple.Safari', 'file:///tmp/a.html'],
    expect.anything(),
    expect.any(Function)
  )
  warn.mockRestore()
})
