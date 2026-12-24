import { newJournal } from '../fixtures/install-journal'
import { describe, expect, it } from 'vitest'
import {
  advance,
  installReport,
  stuck,
  installed,
  installLayout,
  journalSchema,
  recovery,
  renamedInstall,
  rollBack,
  type Journal
} from '../../src/main/self-update/install-plan'

const PATHS = {
  app: '/Applications/Moly Lab.app',
  update: '/state/updates/c1/Moly Lab.app',
  state: '/state',
  work: '/work'
}
const fresh = (): Journal => newJournal({ commit: 'c1', paths: PATHS, helper: 7 })
const after = (steps: number): Journal =>
  Array.from({ length: steps }).reduce<Journal>((journal) => advance(journal), fresh())

describe('rollBack', () => {
  it('only cleans up before the current app was moved', () => {
    expect(rollBack(after(2), 'why').pending).toEqual(['clean'])
  })

  it('puts the app back once it was moved, and the state once the new app could run', () => {
    expect(rollBack(after(3), 'why').pending).toEqual(['restore-app', 'clean'])
    expect(rollBack(after(4), 'why')).toMatchObject({
      phase: 'rollback',
      reason: 'why',
      pending: ['restore-state', 'restore-app', 'clean']
    })
  })
})

describe('going back', () => {
  it('runs every rollback step with no reason, as the author asked for it', () => {
    const back = rollBack(installed(after(6)))
    expect(back).toMatchObject({
      phase: 'rollback',
      pending: ['restore-state', 'restore-app', 'clean']
    })
    expect(back.reason).toBeUndefined()
  })
})

describe('recovery', () => {
  it('does nothing without a journal or after a finished install', () => {
    expect(recovery(null, false)).toEqual({ kind: 'none' })
    expect(recovery(installed(after(6)), false)).toEqual({ kind: 'none' })
  })

  it('confirms the start the helper waits for, and keeps out of any other step it runs', () => {
    expect(recovery(after(4), true)).toEqual({
      kind: 'confirm-start',
      marker: '/work/started',
      commit: 'c1'
    })
    expect(recovery(after(1), true)).toEqual({ kind: 'wait' })
    expect(recovery(rollBack(after(4), 'why'), true)).toEqual({ kind: 'wait' })
  })

  it('resumes an install or rollback whose helper is gone', () => {
    expect(recovery(after(2), false)).toEqual({ kind: 'resume' })
    expect(recovery(rollBack(after(4), 'why'), false)).toEqual({ kind: 'resume' })
  })

  it('tells about a finished rollback or a stuck install', () => {
    const done: Journal = { ...fresh(), phase: 'rolled-back', pending: [], reason: 'why' }
    expect(recovery(done, true)).toEqual({ kind: 'rolled-back', journal: done })
    const stuck: Journal = { ...done, phase: 'stuck' }
    expect(recovery(stuck, false)).toEqual({ kind: 'stuck', journal: stuck })
  })
})

describe('installReport', () => {
  const ended = (phase: 'rolled-back' | 'stuck', reason?: string): Journal => ({
    ...fresh(),
    phase,
    pending: [],
    ...(reason === undefined ? {} : { reason })
  })
  const AT = '2026-11-19T10:00:00.000Z'

  it('tells and logs a rollback with its reason', () => {
    expect(
      installReport({ kind: 'rolled-back', journal: ended('rolled-back', 'It did not open.') }, AT)
    ).toEqual({
      message:
        'Moly did not install the update to c1 and put back the previous version and its state. It did not open.',
      event: { type: 'update-rolled-back', commit: 'c1', reason: 'It did not open.', at: AT },
      failed: { commit: 'c1', reason: 'It did not open.' }
    })
  })

  it('tells and logs going back the author asked for, without a reason', () => {
    expect(installReport({ kind: 'rolled-back', journal: ended('rolled-back') }, AT)).toEqual({
      message:
        'Moly went back to the version before the update to c1, with the state from before that update.',
      event: { type: 'update-rolled-back', commit: 'c1', at: AT },
      failed: null
    })
  })

  it('counts no failed install when going back the author asked for gets stuck', () => {
    const journal = stuck(rollBack({ ...fresh(), phase: 'installed', pending: [] }), 'disk full')
    expect(installReport({ kind: 'stuck', journal }, AT).failed).toBeNull()
  })

  it('tells where a stuck install left the previous app and logs it', () => {
    const { message, event, failed } = installReport(
      { kind: 'stuck', journal: ended('stuck', 'disk full') },
      AT
    )
    expect(message).toContain('/Applications/Moly Lab (previous).app')
    expect(message).toContain('/Applications/.Moly Lab.previous.app')
    expect(event).toEqual({ type: 'update-stuck', commit: 'c1', reason: 'disk full', at: AT })
    expect(failed).toEqual({ commit: 'c1', reason: 'disk full' })
  })
})

describe('installLayout', () => {
  it('keeps the previous app under its own name and stages the update under its own', () => {
    const at = installLayout({
      ...PATHS,
      app: '/Applications/Moly.app',
      replaced: '/Applications/Moly Lab.app',
      update: '/state/updates/c1/Moly.app'
    })
    expect(at).toMatchObject({
      staged: '/Applications/.Moly.new.app',
      previous: '/Applications/Moly Lab (previous).app',
      kept: '/Applications/.Moly Lab.previous.app'
    })
  })

  it('reads a journal written before renamed builds, which names no replaced app', () => {
    const journal = journalSchema.parse(JSON.parse(JSON.stringify(installed(after(6)))))
    expect(journal.paths.replaced).toBeUndefined()
    expect(installLayout(journal.paths).kept).toBe('/Applications/.Moly Lab.previous.app')
  })
})

describe('renamedInstall', () => {
  it('tells a build under another name from one that keeps it, ignoring case as APFS does', () => {
    expect(renamedInstall({ app: '/A/Moly Lab.app' })).toBe(false)
    expect(renamedInstall({ app: '/A/Moly.app', replaced: '/A/Moly Lab.app' })).toBe(true)
    expect(renamedInstall({ app: '/A/MOLY.app', replaced: '/A/Moly.app' })).toBe(false)
  })
})
