import { describe, expect, it } from 'vitest'
import { t } from '../../src/renderer/src/strings/t'
import {
  updateItems,
  type UpdateFacts,
  type UpdateItem
} from '../../src/renderer/src/update-card-view'
import type {
  About,
  CliCheck,
  CliUpdate,
  CliUpdateStatus,
  ReleaseUpdate
} from '../../src/shared/types'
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
const FOUND: Partial<CliUpdate> = { installed: '2.1.353', latest: '2.1.357' }
const FAILURE = { at: '2026-12-23T08:00:00.000Z', reason: 'npm failed\nlog', duringUpdate: true }

const status = (
  claude: Partial<CliUpdate>,
  updating: CliUpdateStatus['updating'] = [],
  running = updating
): CliUpdateStatus => ({
  updates: { claude: { ...NONE, ...claude }, codex: NONE },
  running,
  updating
})

const check = (change: Partial<CliCheck> = {}): CliCheck => ({
  current: { claude: '2.1.357', codex: '0.165.0', grok: null },
  readErrors: NO_READ_ERRORS,
  verified: { claude: '2.1.353', codex: '0.165.0' },
  state: 'unverified',
  results: [],
  ...change
})

const items = (facts: Partial<UpdateFacts>): UpdateItem[] =>
  updateItems({
    status: null,
    check: null,
    noticeClosed: null,
    moly: { ready: null, release: null, installed: null, restarting: null },
    molyLater: null,
    ranRelease: null,
    about: null,
    ...facts
  })

const kinds = (item: UpdateItem | undefined): string[] | undefined =>
  item?.actions.map(({ kind }) => kind)

describe('a CLI update', () => {
  it('shows nothing while nothing is newer', () => {
    expect(items({})).toEqual([])
    expect(items({ status: status({ installed: '2.1.357', latest: '2.1.357' }) })).toEqual([])
  })

  it('offers a newer version until it is put off, and a newer one again', () => {
    expect(items({ status: status(FOUND) })).toEqual([
      {
        id: 'claude',
        state: 'available',
        title: 'Claude Code 2.1.357 is available',
        line: t('updateCard.sessionsLine'),
        actions: [
          { kind: 'update', agent: 'claude' },
          { kind: 'later', agent: 'claude' }
        ]
      }
    ])
    expect(items({ status: status({ ...FOUND, later: '2.1.357' }) })).toEqual([])
    expect(items({ status: status({ ...FOUND, later: '2.1.356' }) })).toHaveLength(1)
  })

  it('shows an update under way over an earlier failure', () => {
    const [item] = items({ status: status({ ...FOUND, failure: FAILURE }, ['claude']) })
    expect(item).toMatchObject({ state: 'updating', actions: [] })
  })

  it('shows a failed update with the first line of its reason until it is put off', () => {
    const [item] = items({ status: status({ ...FOUND, failure: FAILURE }) })
    expect(item).toMatchObject({ state: 'failed', line: 'npm failed' })
    expect(kinds(item)).toEqual(['retry', 'later'])
    const later = '2.1.353'
    const native = { installed: later, latest: null, failure: FAILURE }
    expect(items({ status: status(native) })).toHaveLength(1)
    expect(items({ status: status({ ...native, later }) })).toEqual([])
  })

  it('holds the update back while a check runs, as a click would only wait for it', () => {
    for (const failure of [null, FAILURE]) {
      const [item] = items({ status: status({ ...FOUND, failure }, [], ['claude']) })
      expect(item?.line).toBe(t('settings.cliUpdates.checking'))
      expect(kinds(item)).toEqual(['later'])
    }
  })

  it('offers an untried update of an install that names no latest version, after the self-check', () => {
    const native = { installed: '2.1.357', untried: true }
    const [item] = items({ status: status(native) })
    expect(item).toMatchObject({
      state: 'available',
      title: 'A newer Claude Code may be available'
    })
    expect(kinds(item)).toEqual(['update', 'later'])
    expect(items({ status: status(native), check: check() })[0]?.state).toBe('installed')
    expect(items({ status: status({ ...native, later: '2.1.357' }) })).toEqual([])
    expect(items({ status: status({ ...native, untried: false }) })).toEqual([])
  })

  it('still offers the update when only a check for one failed', () => {
    const failure = { ...FAILURE, duringUpdate: false }
    expect(items({ status: status({ ...FOUND, failure }) })[0]?.state).toBe('available')
    expect(items({ status: status({ installed: '2.1.353', failure }) })).toEqual([])
  })
})

describe('an installed CLI', () => {
  it('asks for a self-check after a change made outside Moly', () => {
    const [item, ...rest] = items({ check: check() })
    expect(rest).toEqual([])
    expect(item).toMatchObject({
      state: 'installed',
      title: 'Claude Code 2.1.357 is installed',
      line: t('updateCard.checkLine')
    })
    expect(kinds(item)).toEqual(['check'])
  })

  it('leads to what failed, and offers no second check while one runs', () => {
    const results = [{ id: 'limit-event', ok: false, detail: 'no event' }]
    expect(kinds(items({ check: check({ results }) })[0])).toEqual(['see-failed'])
    const [running] = items({ check: check({ results, state: 'running' }) })
    expect(running?.line).toBe(t('selfcheck.checking'))
    expect(kinds(running)).toEqual([])
  })

  it('goes once verified, and stays closed for each agent until its version changes', () => {
    const verified = { claude: '2.1.357', codex: '0.165.0' }
    expect(items({ check: check({ verified }) })).toEqual([])
    const old = { claude: '2.1.353', codex: '0.160.0' }
    const [claude, codex] = items({ check: check({ verified: old }) })
    expect(claude).toMatchObject({ closed: { claude: '2.1.357', codex: null } })
    expect(codex?.id).toBe('codex')
    const noticeClosed = { claude: '2.1.357', codex: null }
    const left = items({ check: check({ verified: old }), noticeClosed })
    expect(left.map(({ id }) => id)).toEqual(['codex'])
    expect(left[0]).toMatchObject({ closed: { claude: '2.1.357', codex: '0.165.0' } })
  })

  it('does not call a first install or a removed CLI an update, but does one Moly made', () => {
    const verified = { claude: null, codex: null }
    expect(items({ check: check({ verified }) })).toEqual([])
    const gone = { claude: null, codex: '0.165.0', grok: null }
    expect(items({ check: check({ current: gone }) })).toEqual([])
    const updated = { installed: '2.1.357', latest: '2.1.357', updatedAt: FAILURE.at }
    expect(
      items({ status: status(updated), check: check({ verified }) }).map(({ state }) => state)
    ).toEqual(['installed'])
  })
})

describe('a Moly update', () => {
  const ready = { shortCommit: 'bbbbbbb', tasks: 3, failure: null }
  const moly = { ready, release: null, installed: null, restarting: null }

  it('offers a restart into a prepared update, or later', () => {
    const [item] = items({ moly })
    expect(item).toMatchObject({
      id: 'moly',
      state: 'ready',
      title: 'Moly bbbbbbb is ready · 3 tasks',
      version: 'bbbbbbb',
      line: t('updateCard.restartLine'),
      actions: [{ kind: 'restart' }, { kind: 'later-moly', offer: 'bbbbbbb' }]
    })
    expect(items({ moly, molyLater: 'bbbbbbb' })).toEqual([])
  })

  it('comes before the agents, as it is the one Moly is pictured with', () => {
    const facts = { moly, status: status(FOUND) }
    expect(items(facts).map(({ id }) => id)).toEqual(['moly', 'claude'])
  })

  it('offers a restart into a build installed over the running one', () => {
    const [item] = items({ moly: { ...moly, ready: null, installed: 'ccccccc' } })
    expect(item).toMatchObject({ state: 'ready', title: 'Moly ccccccc is ready' })
  })

  it('shows why installing it failed, with a retry', () => {
    const [item] = items({ moly: { ...moly, ready: { ...ready, failure: 'no space left' } } })
    expect(item).toMatchObject({
      state: 'failed',
      line: t('updateCard.molyFailedLine', { reason: 'no space left.' })
    })
    expect(kinds(item)).toEqual(['retry-moly', 'later-moly'])
    const [cut] = items({ moly: { ...moly, ready: { ...ready, failure: 'a'.repeat(200) } } })
    expect(cut?.line).toContain('a… You’re still on the version you had')
  })

  it('offers nothing to press while Moly restarts or quits', () => {
    const restarting = items({ moly: { ...moly, restarting: 'restart' } })[0]
    expect(restarting).toMatchObject({
      title: t('restart.restarting'),
      line: t('updateCard.savingLine'),
      actions: []
    })
    const quitting = items({ moly: { ...moly, restarting: 'quit' } })[0]
    expect(quitting).toMatchObject({ title: t('restart.quitting'), actions: [] })
  })
})

describe('a Moly release', () => {
  const version = '0.1.3'
  const shown = (
    found: ReleaseUpdate['found'],
    over: Partial<UpdateFacts['moly']> = {},
    check: ReleaseUpdate['check'] = { state: 'done' }
  ): UpdateItem[] =>
    items({
      moly: { ready: null, release: { check, found }, installed: null, restarting: null, ...over }
    })

  it('is offered by its version once downloaded, until it is put off', () => {
    expect(shown({ version, changelog: null, state: 'downloading' })).toEqual([])
    const [item] = shown({ version, changelog: null, state: 'downloaded' })
    expect(item).toMatchObject({
      state: 'ready',
      title: 'Moly 0.1.3 is ready',
      actions: [{ kind: 'restart' }, { kind: 'later-moly', offer: version }]
    })
    const release: ReleaseUpdate = {
      check: { state: 'done' },
      found: { version, changelog: null, state: 'downloaded' }
    }
    const moly = { ready: null, release, installed: null, restarting: null }
    expect(items({ moly, molyLater: version })).toEqual([])
    expect(items({ moly, molyLater: '0.1.2' })).toHaveLength(1)
  })

  it('says why its download or install failed, with a retry once no check runs', () => {
    const reason = 'the file is damaged.'
    for (const [found, text] of [
      [{ version, state: 'failed', reason, lasting: true }, 'downloadFailed'],
      [{ version, state: 'install-failed', reason }, 'installFailed']
    ] as const) {
      const [item] = shown(found)
      expect(item).toMatchObject({
        state: 'failed',
        line: t('updateCard.molyFailedLine', {
          reason: t(`settings.releaseUpdate.${text}`, { version, reason })
        })
      })
      expect(kinds(item)).toEqual(['retry-moly', 'later-moly'])
      expect(kinds(shown(found, {}, { state: 'running' })[0])).toEqual(['later-moly'])
    }
  })

  it('shows the release once ready after its failure was put off, and the other way round', () => {
    const release = (found: ReleaseUpdate['found']): UpdateFacts['moly'] => ({
      ready: null,
      release: { check: { state: 'done' }, found },
      installed: null,
      restarting: null
    })
    const failed = release({ version, state: 'failed', reason: 'offline', lasting: false })
    const ready = release({ version, changelog: null, state: 'downloaded' })
    const putOff = (moly: UpdateFacts['moly']): string | null => {
      const later = items({ moly })[0]?.actions.at(-1)
      return later?.kind === 'later-moly' ? later.offer : null
    }
    expect(items({ moly: failed, molyLater: putOff(failed) })).toEqual([])
    expect(items({ moly: ready, molyLater: putOff(failed) })[0]?.state).toBe('ready')
    expect(items({ moly: failed, molyLater: putOff(ready) })[0]?.state).toBe('failed')
  })

  it('keeps quiet about a failed check, and about a failure once a newer build is installed', () => {
    expect(shown(null, {}, { state: 'failed', reason: 'offline' })).toEqual([])
    const failed = { version, state: 'install-failed', reason: 'x' } as const
    expect(shown(failed, { installed: version })[0]?.state).toBe('ready')
  })
})

describe('what a Moly version brings', () => {
  const changelog = `## 0.1.4 · 2027-01-03
- Four.
## 0.1.3 · 2027-01-02
- Three.
## 0.1.2 · 2027-01-01
- Two.
`
  const about = (version: string, release = true): About => ({
    version,
    release,
    canGoBack: false,
    builtAt: '2027-01-03T00:00:00.000Z',
    changelog
  })
  const versions = (item: UpdateItem | undefined): string[] | undefined =>
    item?.id === 'moly' ? item.news.map(({ version }) => version) : undefined
  const offered = (changelog: string | null): UpdateFacts['moly'] => ({
    ready: null,
    release: {
      check: { state: 'done' },
      found: { version: '0.1.4', changelog, state: 'downloaded' }
    },
    installed: null,
    restarting: null
  })
  const updated = { version: '0.1.4', updatedFrom: '0.1.2' }

  it('lists every version after the running one from the offered release', () => {
    expect(versions(items({ moly: offered(changelog), about: about('0.1.2') })[0])).toEqual([
      '0.1.4',
      '0.1.3'
    ])
    expect(versions(items({ moly: offered(null), about: about('0.1.2') })[0])).toEqual([])
  })

  it('lists every version since the one it was updated from, once updated', () => {
    const [item] = items({ ranRelease: updated, about: about('0.1.4') })
    expect(item).toMatchObject({
      state: 'installed',
      title: 'You’re on Moly 0.1.4',
      actions: []
    })
    expect(versions(item)).toEqual(['0.1.4', '0.1.3'])
  })

  it('says nothing of an update after a first start, once closed, or in a build from source', () => {
    const closed = { version: '0.1.4', updatedFrom: null }
    expect(items({ ranRelease: null, about: about('0.1.4') })).toEqual([])
    expect(items({ ranRelease: closed, about: about('0.1.4') })).toEqual([])
    expect(items({ ranRelease: updated, about: about('0.1.4', false) })).toEqual([])
  })

  it('does not come back when the next version is put off', () => {
    const facts = { ranRelease: updated, about: about('0.1.4') }
    const moly = offered(null)
    expect(items({ ...facts, moly, molyLater: '0.1.4' })).toEqual([])
  })

  it('gives way to the next version on offer', () => {
    const facts = { ranRelease: updated, about: about('0.1.4'), moly: offered(null) }
    expect(items(facts).map(({ state }) => state)).toEqual(['ready'])
  })
})
