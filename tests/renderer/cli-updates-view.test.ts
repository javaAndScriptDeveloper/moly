import { expect, it } from 'vitest'
import { cliUpdatesView } from '../../src/renderer/src/cli-updates-view'
import type { CliCheck, CliUpdate, CliUpdateStatus } from '../../src/shared/types'
import { NO_READ_ERRORS } from '../fixtures/cli-check'

const NONE: CliUpdate = {
  checkedAt: null,
  installed: null,
  latest: null,
  later: null,
  untried: false,
  updatedAt: null,
  failure: null
}
const NOW = new Date('2026-12-19T12:00:00')
const checkOf = (
  claude: string | null,
  codex: string | null
): Pick<CliCheck, 'current' | 'readErrors'> => ({
  current: { claude, codex, grok: null },
  readErrors: NO_READ_ERRORS
})
const installed = checkOf('2.1.321', '0.165.0')

const status = (
  claude: Partial<CliUpdate> = {},
  running: CliUpdateStatus['running'] = []
): CliUpdateStatus => ({
  updates: { claude: { ...NONE, ...claude }, codex: { ...NONE } },
  running,
  updating: []
})

it('says each agent, its installed and latest version and that it was never updated', () => {
  const { lines, checking } = cliUpdatesView(status({ latest: '2.1.352' }), installed)
  expect(checking).toBe(false)
  expect(lines[0]).toEqual({
    agent: 'claude',
    name: 'Claude Code',
    versions: 'Installed: 2.1.321 · Latest: 2.1.352',
    outcome: { glyph: null, text: 'Not updated by Moly yet' }
  })
  expect(lines[1]?.versions).toBe('Installed: 0.165.0 · Latest: not checked yet')
})

it('says the latest version is not reported when a check found the CLI but its channel names none', () => {
  expect(cliUpdatesView(status({ installed: '2.1.321' }), installed).lines[0]?.versions).toBe(
    'Installed: 2.1.321 · Latest: not reported by its installer'
  )
})

it('says when a CLI was last updated', () => {
  const at = new Date('2026-12-19T09:30:00').toISOString()
  const outcome = cliUpdatesView(status({ updatedAt: at }), installed).lines[0]?.outcome
  expect(outcome?.glyph).toBeNull()
  expect(outcome?.text).toMatch(/^Updated .*9:30/)
})

it('shows a failure with the error glyph and cuts a long multi-line reason to one line', () => {
  const reason = `${'x'.repeat(300)}\nnpm ERR! second line`
  const { outcome } = cliUpdatesView(
    status({ failure: { at: NOW.toISOString(), reason, duringUpdate: true } }),
    installed
  ).lines[0] ?? { outcome: null }
  expect(outcome?.glyph).toBe('error')
  expect(outcome?.text).not.toContain('\n')
  expect(outcome?.text).toBe(`Update failed: ${'x'.repeat(119)}…`)
})

it('keeps a short failure reason whole', () => {
  const failure = {
    at: NOW.toISOString(),
    reason: '\n npm could not write to /opt/homebrew/lib: permission denied\n',
    duringUpdate: true
  }
  expect(cliUpdatesView(status({ failure }), installed).lines[0]?.outcome.text).toBe(
    'Update failed: npm could not write to /opt/homebrew/lib: permission denied'
  )
})

it('shows checking for a running agent, ahead of an old failure', () => {
  const failure = { at: NOW.toISOString(), reason: 'offline', duringUpdate: false }
  const view = cliUpdatesView(status({ failure }, ['claude']), installed)
  expect(view.checking).toBe(true)
  expect(view.lines[0]?.outcome).toEqual({ glyph: 'running', text: 'Checking…' })
})

it('names the day of an update on an earlier day', () => {
  const at = new Date('2026-11-27T09:30:00').toISOString()
  expect(cliUpdatesView(status({ updatedAt: at }), installed).lines[0]?.outcome.text).toMatch(
    /^Updated .*Nov 27/
  )
})

it('says not found when a CLI was not read', () => {
  expect(cliUpdatesView(status(), checkOf(null, null)).lines[0]?.versions).toBe(
    'Installed: not found · Latest: not checked yet'
  )
  expect(cliUpdatesView(status(), null).lines[1]?.versions).toContain('not found')
})

it('says the version could not be read when the CLI was found but gave none', () => {
  const check = {
    ...checkOf(null, '0.165.0'),
    readErrors: { ...NO_READ_ERRORS, claude: 'crashed' }
  }
  expect(cliUpdatesView(status(), check).lines[0]?.versions).toContain('version could not be read')
})
