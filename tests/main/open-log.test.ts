import { shell } from 'electron'
import { expect, it, vi } from 'vitest'
import { openFolderLogged, openLogLine } from '../../src/main/open-log'
import { appendStartLog } from '../../src/main/start-log'

vi.mock('electron', () => ({ app: {}, shell: { openPath: vi.fn() } }))
vi.mock('../../src/main/start-log', () => ({ appendStartLog: vi.fn() }))

const AT = new Date('2026-12-21T10:00:00.000Z')

it('holds the time, feature, kind, app id and outcome', () => {
  expect(
    openLogLine(AT, {
      feature: 'chat-link',
      kind: 'file',
      app: 'org.mozilla.firefox',
      outcome: 'refused',
      refusal: 'dev-build'
    })
  ).toBe(
    '2026-12-21T10:00:00.000Z open feature=chat-link kind=file app=org.mozilla.firefox outcome=refused refusal=dev-build'
  )
})

it.each([
  'https://example.com/a?token=secret',
  'file:///Users/me/notes.txt',
  '/Applications/Electron.app',
  'C:\\Program Files\\Code.exe',
  'token=secret&x=1',
  'HOME=/Users/me',
  'Visual Studio Code'
])('writes unknown, never the value, when %s is given as the app', (app) => {
  const line = openLogLine(AT, { feature: 'preview', kind: 'web-link', app, outcome: 'opened' })
  expect(line).toBe(
    '2026-12-21T10:00:00.000Z open feature=preview kind=web-link app=unknown outcome=opened'
  )
})

it.each([
  ['', 'opened'],
  ['Folder not found', 'failed']
])('logs a folder open that answered %j as %s', async (answer, outcome) => {
  vi.mocked(shell.openPath).mockResolvedValueOnce(answer)
  await expect(openFolderLogged('storage', '/private/folder')).resolves.toBe(answer)
  const line = vi.mocked(appendStartLog).mock.lastCall?.[0] ?? ''
  expect(line).toMatch(new RegExp(` open feature=storage kind=folder app=\\S+ outcome=${outcome}$`))
  expect(line).not.toContain('/private/folder')
})
