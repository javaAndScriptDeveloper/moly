import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newJournal } from '../fixtures/install-journal'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  beginInstall,
  installOutcome,
  keptInstall,
  startGoingBack
} from '../../src/main/self-update/install-launcher'
import { helperRunning, readJournal } from '../../src/main/self-update/install-ops'
import {
  INSTALL_STEPS,
  installLayout,
  type InstallPaths,
  type Journal
} from '../../src/main/self-update/install-plan'

let work: string
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'install-launcher-test-'))
  mkdirSync(join(work, 'state'))
  writeFileSync(join(work, 'journal.json'), '{}')
})
afterEach(() => rmSync(work, { recursive: true, force: true }))

const AT = '2026-11-19T10:00:00.000Z'

const paths = (): InstallPaths => ({
  app: join(work, 'Apps', 'Moly Lab.app'),
  update: join(work, 'updates', 'c1', 'Moly Lab.app'),
  state: join(work, 'data'),
  work
})
const journal = (phase: Journal['phase']): Journal => ({
  ...newJournal({ commit: 'c1', paths: paths(), helper: 1 }),
  phase,
  pending: [],
  reason: 'It did not open.'
})

describe('installOutcome', () => {
  it('removes the work folder after a rollback', async () => {
    await installOutcome({ kind: 'rolled-back', journal: journal('rolled-back') }, AT)
    expect(existsSync(work)).toBe(false)
  })

  it('removes only the journal of a stuck install, keeping the state copy it points to', async () => {
    await installOutcome({ kind: 'stuck', journal: journal('stuck') }, AT)
    expect(existsSync(join(work, 'state'))).toBe(true)
    expect(existsSync(join(work, 'journal.json'))).toBe(false)
  })
})

describe('keptInstall', () => {
  const save = (phase: Journal['phase']): void =>
    writeFileSync(join(work, 'journal.json'), JSON.stringify(journal(phase)))

  it('offers a finished install while its previous app and state copy are both there', async () => {
    save('installed')
    mkdirSync(installLayout(paths()).kept, { recursive: true })
    expect(await keptInstall(work)).toMatchObject({ commit: 'c1', phase: 'installed' })
    rmSync(join(work, 'state'), { recursive: true })
    expect(await keptInstall(work)).toBeNull()
  })

  it('offers nothing without the previous app, or for an install that did not finish', async () => {
    save('installed')
    expect(await keptInstall(work)).toBeNull()
    mkdirSync(installLayout(paths()).kept, { recursive: true })
    save('rolled-back')
    expect(await keptInstall(work)).toBeNull()
  })
})

describe('startGoingBack', () => {
  // Stands in for the helper: it waits until it is stopped.
  const helper = (): { script: string; execPath: string } => {
    const script = join(work, 'helper.js')
    writeFileSync(script, 'setInterval(() => {}, 1000)')
    return { script, execPath: process.execPath }
  }
  const helperGone = (): boolean => spawnSync('pgrep', ['-f', join(work, 'helper.js')]).status === 1

  it('saves the rollback journal with the pid of the helper it started', async () => {
    await startGoingBack({ ...helper(), journal: journal('installed') })
    const saved = await readJournal(work)
    try {
      expect(saved).toMatchObject({
        phase: 'rollback',
        pending: ['restore-state', 'restore-app', 'clean']
      })
      expect(await helperRunning(saved?.helper ?? 0, work)).toBe(true)
    } finally {
      process.kill(saved?.helper ?? 0)
    }
  })

  it('stops the helper it started when the journal cannot be saved', async () => {
    rmSync(join(work, 'journal.json'))
    mkdirSync(join(work, 'journal.json', 'blocked'), { recursive: true })
    await expect(startGoingBack({ ...helper(), journal: journal('installed') })).rejects.toThrow()
    expect(helperGone()).toBe(true)
  })
})

describe('helperRunning', () => {
  it('knows the helper by the work folder on its command line, not by its pid alone', async () => {
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', work])
    await once(helper, 'spawn')
    try {
      const pid = helper.pid ?? 0
      expect(await helperRunning(pid, work)).toBe(true)
      expect(await helperRunning(pid, join(work, 'other'))).toBe(false)
    } finally {
      helper.kill()
      await once(helper, 'exit')
    }
    expect(await helperRunning(helper.pid ?? 0, work)).toBe(false)
  })
})

describe('beginInstall', () => {
  // No install ran before these, unlike the journal the other tests start from.
  beforeEach(() => rmSync(join(work, 'journal.json')))

  const paths = (): InstallPaths => ({
    app: '/A/Moly Lab.app',
    update: '/s/u/c1/Moly Lab.app',
    state: '/s',
    work
  })

  it('writes the journal with the helper that was started', async () => {
    const script = join(work, 'helper.js')
    writeFileSync(script, '')
    await beginInstall({ commit: 'c1', paths: paths(), script, execPath: process.execPath })
    const journal = JSON.parse(readFileSync(join(work, 'journal.json'), 'utf8')) as Journal
    expect(journal).toMatchObject({ commit: 'c1', phase: 'install', pending: [...INSTALL_STEPS] })
    expect(journal.helper).toBeGreaterThan(0)
    process.kill(journal.helper)
  })

  it('drops the app an earlier install kept under another name, as it can no longer be gone back to', async () => {
    const earlier: InstallPaths = {
      app: join(work, 'Apps', 'Moly.app'),
      replaced: join(work, 'Apps', 'Moly Lab.app'),
      update: join(work, 'updates', 'c0', 'Moly.app'),
      state: join(work, 'data'),
      work
    }
    const { kept } = installLayout(earlier)
    mkdirSync(kept, { recursive: true })
    writeFileSync(
      join(work, 'journal.json'),
      JSON.stringify({
        ...newJournal({ commit: 'c0', paths: earlier, helper: 1 }),
        phase: 'installed',
        pending: []
      })
    )
    const script = join(work, 'helper.js')
    writeFileSync(script, '')
    const next = {
      ...earlier,
      replaced: earlier.app,
      update: join(work, 'updates', 'c1', 'Moly.app')
    }
    await beginInstall({ commit: 'c1', paths: next, script, execPath: process.execPath })
    process.kill((JSON.parse(readFileSync(join(work, 'journal.json'), 'utf8')) as Journal).helper)
    expect(existsSync(kept)).toBe(false)
  })

  it('leaves no journal and says why when the helper cannot start', async () => {
    await expect(
      beginInstall({
        commit: 'c1',
        paths: paths(),
        script: join(work, 'helper.js'),
        execPath: join(work, 'missing')
      })
    ).rejects.toThrow('Moly could not start the update installer')
    expect(existsSync(join(work, 'journal.json'))).toBe(false)
  })
})
