import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newJournal } from '../fixtures/install-journal'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installOps, readJournal, waitForWindow } from '../../src/main/self-update/install-ops'

class FakeApp extends EventEmitter {
  onExit = (listener: (code: number | null, signal: NodeJS.Signals | null) => void): void => {
    this.once('exit', listener)
  }
  onError = (listener: (error: Error) => void): void => {
    this.once('error', listener)
  }
  kill = vi.fn(() => {
    queueMicrotask(() => this.emit('exit', null, 'SIGKILL'))
  })
  unref = vi.fn()
}

describe('waitForWindow', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('kills a build that never writes its marker and waits for it to exit', async () => {
    const app = new FakeApp()
    const result = waitForWindow(app, async () => false, 10_000, 500)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toBe('The new version did not open its window within 10 seconds.')
    expect(app.kill).toHaveBeenCalledOnce()
  })

  it('reports a build that quits before its window opens', async () => {
    const app = new FakeApp()
    const result = waitForWindow(app, async () => false, 10_000, 500)
    app.emit('exit', 3, null)
    expect(await result).toBe('The new version quit before it opened its window (3).')
  })

  it('lets a build that wrote its marker run on', async () => {
    const app = new FakeApp()
    let shown = false
    const result = waitForWindow(app, async () => shown, 10_000, 500)
    await vi.advanceTimersByTimeAsync(1_000)
    shown = true
    await vi.advanceTimersByTimeAsync(500)
    expect(await result).toBeNull()
    expect(app.unref).toHaveBeenCalled()
    expect(app.kill).not.toHaveBeenCalled()
  })
})

describe('readJournal', () => {
  let work: string
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'install-journal-test-'))
  })
  afterEach(() => rmSync(work, { recursive: true, force: true }))

  it('reads back what the helper saved, and nothing when there is no journal', async () => {
    expect(await readJournal(work)).toBeNull()
    const journal = newJournal({
      commit: 'c1',
      paths: { app: '/a.app', update: '/s/u/a.app', state: '/s', work },
      helper: 9
    })
    await installOps({}).save(journal)
    expect(await readJournal(work)).toEqual(journal)
  })

  it('refuses a journal it cannot make sense of', async () => {
    writeFileSync(join(work, 'journal.json'), '{"version":2}')
    await expect(readJournal(work)).rejects.toThrow(
      `Moly could not read the update journal at ${join(work, 'journal.json')}.`
    )
  })
})
