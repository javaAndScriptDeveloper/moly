import { basename, dirname } from 'node:path'
import { newJournal } from '../fixtures/install-journal'
import { describe, expect, it } from 'vitest'
import {
  installLayout,
  replacedApp,
  rollBack,
  type InstallPaths,
  type Journal
} from '../../src/main/self-update/install-plan'
import {
  runInstall,
  runOrAbandon,
  type InstallOps
} from '../../src/main/self-update/install-runner'

// A journal written before renamed builds names no replaced app: the update keeps the name.
const SAME_NAME: InstallPaths = {
  app: '/Applications/Moly Lab.app',
  update: '/state/updates/c1/Moly Lab.app',
  state: '/state',
  work: '/work'
}
const RENAMED: InstallPaths = {
  app: '/Applications/Moly.app',
  replaced: '/Applications/Moly Lab.app',
  update: '/state/updates/c1/Moly.app',
  state: '/state',
  work: '/work'
}
const COMMIT = 'c1'

function scenario(paths: InstallPaths): {
  at: ReturnType<typeof installLayout>
  old: string
  before: Record<string, string>
  installed: Record<string, string>
  rolledBack: Record<string, string>
} {
  const at = installLayout(paths)
  const old = replacedApp(paths)
  return {
    at,
    old,
    before: {
      [`${old}/binary`]: 'old',
      [`${paths.update}/binary`]: 'new',
      '/state/state.json': 'before'
    },
    // The previous app, hidden under its own name, and the state copy stay for going back; the
    // state copy holds the update.
    installed: {
      [`${paths.app}/binary`]: 'new',
      '/state/state.json': 'written by the new version',
      [`${at.kept}/binary`]: 'old',
      [`${at.stateBackup}/state.json`]: 'before',
      [`${at.stateBackup}/updates/c1/${basename(paths.update)}/binary`]: 'new'
    },
    rolledBack: { [`${old}/binary`]: 'old', '/state/state.json': 'before' }
  }
}

class Stopped extends Error {}

// Folders are path prefixes over a map of files. The app the fake starts is judged by its binary:
// 'new' opens its window and writes to the state, 'broken' writes to the state and never opens.
interface Machine {
  fs: Map<string, string>
  ops: InstallOps
  saved: Journal[]
  launched: string[]
  // What Launch Services was told, in order.
  told: string[]
  changes: () => number
}

function machine(
  files: Record<string, string>,
  o: { stopAfter?: number; failOn?: string; failSave?: (journal: Journal) => boolean } = {}
): Machine {
  const fs = new Map(Object.entries(files))
  const saved: Journal[] = []
  const launched: string[] = []
  const told: string[] = []
  let changes = 0
  const under = (path: string): string[] =>
    [...fs.keys()].filter((key) => key === path || key.startsWith(`${path}/`))
  const change = (name: string, path: string): void => {
    if (o.stopAfter !== undefined && changes >= o.stopAfter) throw new Stopped()
    if (o.failOn === `${name} ${path}`) throw new Error(`${name} failed`)
    changes += 1
  }
  const copy = (from: string, to: string): void => {
    for (const key of under(from)) fs.set(to + key.slice(from.length), fs.get(key) ?? '')
  }
  const remove = (path: string): void => {
    for (const key of under(path)) fs.delete(key)
  }
  const ops: InstallOps = {
    exists: async (path) => {
      change('exists', path)
      return under(path).length > 0
    },
    copy: async (from, to) => {
      change('copy', from)
      copy(from, to)
    },
    move: async (from, to) => {
      change('move', from)
      if (!under(from).length) throw new Error(`no ${from}`)
      copy(from, to)
      remove(from)
    },
    remove: async (path) => {
      change('remove', path)
      remove(path)
    },
    register: async (app) => {
      change('register', app)
      told.push(`register ${app}`)
    },
    unregister: async (app) => {
      change('unregister', app)
      told.push(`unregister ${app}`)
    },
    start: async (app, marker) => {
      change('start', app)
      fs.set('/state/state.json', 'written by the new version')
      if (fs.get(`${app}/binary`) !== 'new') return 'did not open its window'
      fs.set(marker, '')
      return null
    },
    launch: (app) => {
      launched.push(app)
    },
    save: async (journal) => {
      change('save', journal.paths.work)
      if (o.failSave?.(journal)) throw new Error('save failed')
      saved.push(journal)
    }
  }
  return { fs, ops, saved, launched, told, changes: () => changes }
}

const files = (fs: Map<string, string>): Record<string, string> => Object.fromEntries(fs)

describe.each([
  ['an update that keeps the name', SAME_NAME],
  ['a Moly Lab.app → Moly.app update', RENAMED]
])('runInstall, %s', (_, paths) => {
  const { at, old, before, installed, rolledBack } = scenario(paths)
  const start = (): Journal => newJournal({ commit: COMMIT, paths, helper: 1 })

  it('copies the state, keeps the previous app, swaps in the update and cleans up once it opens', async () => {
    const m = machine(before)
    const end = await runInstall(start(), m.ops)
    expect(end).toMatchObject({ phase: 'installed', pending: [] })
    expect(m.saved.at(-1)).toEqual(end)
    expect(files(m.fs)).toEqual(installed)
    expect(m.saved.map((journal) => journal.pending[0])).toEqual([
      'stage-update',
      'keep-previous',
      'swap',
      'start',
      'finish',
      undefined
    ])
    expect(m.launched).toEqual([])
  })

  it('goes back to the app and state the install kept and opens it', async () => {
    const m = machine(before)
    const kept = await runInstall(start(), m.ops)
    const back = machine(files(m.fs))
    const end = await runInstall(rollBack(kept), back.ops)
    expect(end).toMatchObject({ phase: 'rolled-back', pending: [] })
    expect(end.reason).toBeUndefined()
    expect(files(back.fs)).toEqual(rolledBack)
    expect(back.told).toEqual([`register ${old}`])
    expect(back.launched).toEqual([old])
  })

  it('puts the previous app and state back when the new build never opens its window', async () => {
    const m = machine({ ...before, [`${paths.update}/binary`]: 'broken' })
    const end = await runInstall(start(), m.ops)
    expect(end).toMatchObject({ phase: 'rolled-back', reason: 'did not open its window' })
    expect(files(m.fs)).toEqual(rolledBack)
    expect(m.saved.at(-1)).toEqual(end)
    expect(m.launched).toEqual([old])
  })

  it('leaves the app and state alone when copying the update fails', async () => {
    const m = machine(before, { failOn: `copy ${paths.update}` })
    const end = await runInstall(start(), m.ops)
    expect(end.phase).toBe('rolled-back')
    expect(end.reason).toBe('Copying the new version next to the app failed: copy failed')
    expect(m.saved.find((journal) => journal.phase === 'rollback')?.pending).toEqual(['clean'])
    expect(files(m.fs)).toEqual(rolledBack)
    expect(m.launched).toEqual([old])
  })

  it('reports a stuck install and opens the previous app when a rollback step fails', async () => {
    const m = machine(
      { ...before, [`${paths.update}/binary`]: 'broken' },
      { failOn: `move ${at.previous}` }
    )
    const end = await runInstall(start(), m.ops)
    expect(end.phase).toBe('stuck')
    expect(end.reason).toBe('Putting the previous version back failed: move failed')
    expect(m.fs.get(`${at.previous}/binary`)).toBe('old')
    expect(m.launched).toEqual([at.previous])
  })

  it('reports a stuck install when the finished update cannot be cleaned up, without undoing or reopening it', async () => {
    const m = machine(before, { failOn: `remove ${dirname(paths.update)}` })
    const end = await runInstall(start(), m.ops)
    expect(end.phase).toBe('stuck')
    expect(m.fs.get(`${paths.app}/binary`)).toBe('new')
    expect(m.launched).toEqual([])
  })

  // The machine stops after each possible change; the next helper resumes from the last journal saved.
  async function stopAndResume(
    from: Record<string, string>
  ): Promise<{ stopped: Map<string, string>[]; ends: Map<string, string>[]; journals: Journal[] }> {
    const total = machine(from)
    await runInstall(start(), total.ops)
    const stopped: Map<string, string>[] = []
    const ends: Map<string, string>[] = []
    const journals: Journal[] = []
    for (let stopAfter = 0; stopAfter < total.changes(); stopAfter += 1) {
      const first = machine(from, { stopAfter })
      await expect(runInstall(start(), first.ops)).rejects.toBeInstanceOf(Stopped)
      stopped.push(new Map(first.fs))
      const second = machine(files(first.fs))
      journals.push(await runInstall(first.saved.at(-1) ?? start(), second.ops))
      ends.push(second.fs)
    }
    return { stopped, ends, journals }
  }

  it('finishes the install after the machine stops at any point, with an app to open throughout', async () => {
    const { stopped, ends } = await stopAndResume(before)
    for (const end of ends) expect(files(end)).toEqual(installed)
    for (const fs of stopped)
      expect([old, at.previous, paths.app].some((app) => fs.has(`${app}/binary`))).toBe(true)
    // Between moving the old app aside and putting the new one in place, the old one stays openable.
    const between = stopped.find((fs) => !fs.has(`${paths.app}/binary`) && !fs.has(`${old}/binary`))
    expect(between?.get(`${at.previous}/binary`)).toBe('old')
  })

  it('finishes the rollback after the machine stops at any point', async () => {
    const broken = { ...before, [`${paths.update}/binary`]: 'broken' }
    const { ends, journals } = await stopAndResume(broken)
    for (const [index, end] of ends.entries()) {
      expect(journals[index].phase).toBe('rolled-back')
      expect(end.get(`${old}/binary`)).toBe('old')
      expect(end.get('/state/state.json')).toBe('before')
      expect([...end.keys()].filter((key) => !key.startsWith('/work/'))).toHaveLength(2)
    }
  })

  it('finishes going back after the machine stops at any point, with an app to open throughout', async () => {
    const m = machine(before)
    const kept = rollBack(await runInstall(start(), m.ops))
    const total = machine(files(m.fs))
    await runInstall(kept, total.ops)
    for (let stopAfter = 0; stopAfter < total.changes(); stopAfter += 1) {
      const first = machine(files(m.fs), { stopAfter })
      await expect(runInstall(kept, first.ops)).rejects.toBeInstanceOf(Stopped)
      expect([old, at.previous, paths.app].some((app) => first.fs.has(`${app}/binary`))).toBe(true)
      const second = machine(files(first.fs))
      await runInstall(first.saved.at(-1) ?? kept, second.ops)
      expect(files(second.fs)).toEqual(rolledBack)
    }
  })

  it('opens the app in place when the helper cannot carry on, even if the journal cannot be saved', async () => {
    const m = machine(before, { failOn: `save ${paths.work}` })
    await expect(runOrAbandon(start(), m.ops)).rejects.toThrow('save failed')
    expect(m.launched).toEqual([old])
  })

  it('opens the new app in place when the helper cannot carry on after it started', async () => {
    const m = machine(before, { failSave: (journal) => journal.pending[0] === 'finish' })
    await runOrAbandon(start(), m.ops)
    expect(m.saved.at(-1)).toMatchObject({ phase: 'stuck', reason: 'save failed' })
    expect(m.launched).toEqual([paths.app])
  })

  it('opens the previous app when the helper cannot carry on midway through a rollback', async () => {
    const m = machine(
      { ...before, [`${paths.update}/binary`]: 'broken' },
      {
        failSave: (journal) => journal.phase === 'rollback' && journal.pending[0] === 'restore-app'
      }
    )
    await runOrAbandon(start(), m.ops)
    expect(m.fs.get('/state/state.json')).toBe('before')
    // A same-named update has the new app where the previous one goes back to.
    expect(m.launched).toEqual([paths.replaced ? at.previous : paths.app])
  })
})

describe('runInstall, an update that keeps the name', () => {
  const { at, before, installed } = scenario(SAME_NAME)
  const start = (): Journal => newJournal({ commit: COMMIT, paths: SAME_NAME, helper: 1 })

  it('copies the state again for the next install, not the copy an earlier one kept', async () => {
    const m = machine({
      ...installed,
      [`${SAME_NAME.app}/binary`]: 'first update',
      '/state/state.json': 'since the first update',
      [`${SAME_NAME.update}/binary`]: 'new'
    })
    await runInstall(start(), m.ops)
    expect(m.fs.get(`${at.stateBackup}/state.json`)).toBe('since the first update')
    expect(m.fs.get(`${at.kept}/binary`)).toBe('first update')
  })

  it('leaves Launch Services knowing only the app in place', async () => {
    const m = machine(before)
    await runInstall(start(), m.ops)
    expect(m.told).toEqual([`register ${SAME_NAME.app}`])
  })
})

describe('runInstall, a Moly Lab.app → Moly.app update', () => {
  const { at, before } = scenario(RENAMED)
  const start = (): Journal => newJournal({ commit: COMMIT, paths: RENAMED, helper: 1 })

  it('registers the new app and makes Launch Services forget the old one where it was moved', async () => {
    const m = machine(before)
    await runInstall(start(), m.ops)
    expect(m.told).toEqual([`register ${RENAMED.app}`, `unregister ${at.previous}`])
  })

  it('leaves something that already has the new name alone and keeps the running app', async () => {
    const m = machine({ ...before, [`${RENAMED.app}/binary`]: 'someone else’s' })
    const end = await runInstall(start(), m.ops)
    expect(end).toMatchObject({
      phase: 'rolled-back',
      reason:
        'Something is already at /Applications/Moly.app, where the new version goes, so Moly did not install the update. Move it away and the next update installs.'
    })
    expect(m.fs.get(`${RENAMED.app}/binary`)).toBe('someone else’s')
    expect(m.fs.get(`${RENAMED.replaced}/binary`)).toBe('old')
    expect(m.launched).toEqual([RENAMED.replaced])
  })

  it('keeps the new app when going back finds no previous app to put back', async () => {
    const m = machine({ [`${RENAMED.app}/binary`]: 'new', '/state/state.json': 'after' })
    const end = await runInstall(rollBack({ ...start(), phase: 'installed', pending: [] }), m.ops)
    expect(end.phase).toBe('rolled-back')
    expect(m.fs.get(`${RENAMED.app}/binary`)).toBe('new')
    expect(m.launched).toEqual([RENAMED.app])
  })
})
