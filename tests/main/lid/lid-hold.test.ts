import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyLid } from '../../../src/main/lid/lid-action'
import { lidActionBackend } from '../../../src/main/lid/lid-action-backend'
import { readLidBackup } from '../../../src/main/lid/lid-backup'
import { LidHold, type LidHoldDeps } from '../../../src/main/lid/lid-hold'
import {
  addLidHolder,
  holderAlive,
  lidHoldersDir,
  type LidHolder
} from '../../../src/main/lid/lid-holders'
import { lidEventLog } from '../../../src/main/lid/lid-log'
import type { Powercfg } from '../../../src/main/lid/powercfg'
import type { LidStatus, Settings } from '../../../src/shared/types'
import { BALANCED, fakeWindows, HIBERNATE, SLEEP } from './fake-windows'

const GRACE = 120_000
const ADAPTER: Pick<Settings, 'keepAwake' | 'lidClosed'> = {
  keepAwake: 'agent',
  lidClosed: 'adapter'
}

let folder: string
let backupFile: string
beforeEach(() => {
  vi.useFakeTimers()
  folder = mkdtempSync(join(tmpdir(), 'moly-lid-hold-'))
  backupFile = join(folder, 'Moly Lab', 'lid-action-backup.json')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

interface Held {
  lid: LidHold
  statuses: LidStatus[]
  lines: string[]
  errors: string[]
}

const STARTED = 1_700_000_000_000

function hold(
  run: Powercfg,
  o: { pid?: number; alive?: (holder: LidHolder) => boolean } = {}
): Held {
  const statuses: LidStatus[] = []
  const lines: string[] = []
  const errors: string[] = []
  const pid = o.pid ?? 100
  const log = lidEventLog(
    (line) => lines.push(line),
    () => 'dc'
  )
  const deps: LidHoldDeps = {
    backend: lidActionBackend({ run, backupFile }, pid, log),
    holders: lidHoldersDir(backupFile),
    self: { pid, startedAt: STARTED },
    alive: o.alive ?? (() => true),
    log,
    publish: (status) => statuses.push(status),
    onError: (message) => errors.push(message),
    graceMs: GRACE
  }
  return { lid: new LidHold(deps), statuses, lines, errors }
}

it('holds the adapter value while agents work and puts it back after the grace period', () => {
  const windows = fakeWindows()
  const { lid, statuses, lines } = hold(windows.run)
  lid.onState(true, ADAPTER)
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: 0, dc: SLEEP })
  expect(statuses.at(-1)).toEqual({
    state: 'holding',
    sources: ['ac'],
    original: { ac: SLEEP, dc: SLEEP }
  })

  lid.onState(false, ADAPTER)
  vi.advanceTimersByTime(GRACE - 1)
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)
  vi.advanceTimersByTime(1)
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(existsSync(backupFile)).toBe(false)
  expect(statuses.at(-1)).toEqual({
    state: 'restored',
    original: { ac: SLEEP, dc: SLEEP }
  })
  expect(lines).toEqual([
    expect.stringMatching(
      / lid power=dc set choice=adapter scheme=\S+ original=ac:1,dc:1 set=ac:0$/
    ),
    expect.stringMatching(
      / lid power=dc restored hold-end scheme=\S+ original=ac:1,dc:1 restored=ac:1$/
    )
  ])
})

it('never holds the lid for "Keep computer awake" On alone, and lets go at once for Off or Sleep', () => {
  const windows = fakeWindows()
  const { lid } = hold(windows.run)
  lid.onState(false, { keepAwake: 'on', lidClosed: 'battery' })
  expect(windows.calls).toEqual([])

  lid.onState(true, { keepAwake: 'on', lidClosed: 'battery' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: 0, dc: 0 })
  lid.onState(true, { keepAwake: 'off', lidClosed: 'battery' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })

  lid.onState(true, { keepAwake: 'agent', lidClosed: 'battery' })
  lid.onState(false, { keepAwake: 'agent', lidClosed: 'battery' })
  lid.onState(false, { keepAwake: 'agent', lidClosed: 'sleep' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(existsSync(backupFile)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('backs up the user’s own value when the choice changes mid-hold, never Moly’s', () => {
  const windows = fakeWindows()
  windows.schemes.set(BALANCED, { ac: SLEEP, dc: HIBERNATE })
  const { lid } = hold(windows.run)
  lid.onState(true, ADAPTER)
  lid.onState(true, { ...ADAPTER, lidClosed: 'battery' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: 0, dc: 0 })
  expect(readLidBackup(backupFile)?.original).toEqual({ ac: SLEEP, dc: HIBERNATE })

  lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: HIBERNATE })
})

it('ends the hold at once when the choice changes in the grace period', () => {
  const windows = fakeWindows()
  const { lid } = hold(windows.run)
  lid.onState(true, ADAPTER)
  lid.onState(false, ADAPTER)
  lid.onState(false, { ...ADAPTER, lidClosed: 'battery' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(vi.getTimerCount()).toBe(0)

  lid.onState(true, { ...ADAPTER, lidClosed: 'battery' })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: 0, dc: 0 })
})

it('puts the lid back at once for Put back now and holds it again only with the next work', () => {
  const windows = fakeWindows()
  const { lid, statuses } = hold(windows.run)
  lid.onState(true, ADAPTER)
  lid.putBack()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(statuses.at(-1)).toEqual({
    state: 'restored',
    original: { ac: SLEEP, dc: SLEEP }
  })

  lid.onState(true, ADAPTER)
  expect(windows.schemes.get(BALANCED)?.ac).toBe(SLEEP)
  lid.onState(false, ADAPTER)
  lid.onState(true, ADAPTER)
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)
})

it('lets the next work hold the lid again after Put back now in the grace period', () => {
  const windows = fakeWindows()
  const { lid } = hold(windows.run)
  lid.onState(true, ADAPTER)
  lid.onState(false, ADAPTER)
  lid.putBack()
  expect(windows.schemes.get(BALANCED)?.ac).toBe(SLEEP)
  expect(vi.getTimerCount()).toBe(0)
  lid.onState(true, ADAPTER)
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)
})

it('keeps the lid held and says why when Put back now meets another Moly that holds it', () => {
  const windows = fakeWindows()
  const other = hold(windows.run, { pid: 1 })
  const { lid, statuses, errors } = hold(windows.run, { pid: 2 })
  other.lid.onState(true, ADAPTER)
  lid.onState(true, ADAPTER)
  lid.putBack()
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)
  expect(statuses.at(-1)?.state).toBe('holding')
  expect(errors).toEqual([
    expect.stringContaining('Another copy of Moly still keeps the lid working')
  ])
})

it('puts the lid back when another holder cannot be told apart, and says why', () => {
  const windows = fakeWindows()
  const alive = (holder: LidHolder): boolean => {
    if (holder.pid === 1) throw new Error('start time unreadable')
    return false
  }
  const crashed = hold(windows.run, { pid: 1, alive })
  const { lid, errors } = hold(windows.run, { pid: 2, alive })
  crashed.lid.onState(true, ADAPTER)
  lid.onState(true, ADAPTER)
  lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(errors).toContain('start time unreadable')
})

it('puts the lid back synchronously when Moly quits mid-grace', () => {
  const windows = fakeWindows()
  const { lid } = hold(windows.run)
  lid.onState(true, ADAPTER)
  lid.onState(false, ADAPTER)
  lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(vi.getTimerCount()).toBe(0)
})

it('puts back a backup left by a Moly that died, and says so once', () => {
  const windows = fakeWindows()
  applyLid({ run: windows.run, backupFile }, 'battery', 7)
  const { lid, statuses, lines } = hold(windows.run, { alive: () => false })
  addLidHolder(lidHoldersDir(backupFile), { pid: 7, startedAt: STARTED })
  expect(lid.restoreLeftOver()).toEqual({
    state: 'restored',
    original: { ac: SLEEP, dc: SLEEP }
  })
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(existsSync(join(lidHoldersDir(backupFile), '7'))).toBe(false)
  expect(statuses).toEqual([{ state: 'restored', original: { ac: SLEEP, dc: SLEEP } }])
  expect(lines[0]).toMatch(/ lid power=dc restored after-exit /)
})

it('leaves the lid to another Moly that still works, and the last one out puts it back', () => {
  const windows = fakeWindows()
  const first = hold(windows.run, { pid: 1 })
  const second = hold(windows.run, { pid: 2 })
  first.lid.onState(true, ADAPTER)
  second.lid.onState(true, ADAPTER)
  expect(second.statuses.at(-1)).toEqual({
    state: 'holding',
    sources: ['ac'],
    original: { ac: SLEEP, dc: SLEEP }
  })

  first.lid.dispose()
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)
  const starting = hold(windows.run, { pid: 3 })
  starting.lid.restoreLeftOver()
  expect(windows.schemes.get(BALANCED)?.ac).toBe(0)

  second.lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(existsSync(backupFile)).toBe(false)
})

it('puts back the lid of a Moly that died holding it before this one holds it again', () => {
  const windows = fakeWindows()
  const alive = new Set([1, 2])
  const isAlive = (holder: LidHolder): boolean => alive.has(holder.pid)
  const first = hold(windows.run, { pid: 1, alive: isAlive })
  const second = hold(windows.run, { pid: 2, alive: isAlive })
  first.lid.onState(true, { ...ADAPTER, lidClosed: 'battery' })
  alive.delete(1)
  second.lid.onState(true, ADAPTER)
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: 0, dc: SLEEP })
  expect(readLidBackup(backupFile)?.pid).toBe(2)

  second.lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
})

it('keeps a holder file without a start, as another Moly may be writing it', () => {
  const windows = fakeWindows()
  const holders = lidHoldersDir(backupFile)
  mkdirSync(holders, { recursive: true })
  writeFileSync(join(holders, '7'), '')
  const { lid } = hold(windows.run, { alive: () => false })
  lid.onState(true, ADAPTER)
  lid.dispose()
  expect(windows.schemes.get(BALANCED)).toEqual({ ac: SLEEP, dc: SLEEP })
  expect(readdirSync(holders)).toEqual(['7'])
})

it('passes over a holder whose pid Windows gave to a later process', () => {
  const holder = { pid: process.pid, startedAt: STARTED }
  expect(holderAlive(holder, () => STARTED + 2_000)).toBe(true)
  expect(holderAlive(holder, () => STARTED + 3_600_000)).toBe(false)
  expect(holderAlive(holder, () => null)).toBe(false)
})

it('says a refusal plainly, without an error, and does not try again until the next work', () => {
  const windows = fakeWindows({ locked: ['ac'] })
  const { lid, statuses, errors } = hold(windows.run)
  lid.onState(true, ADAPTER)
  expect(statuses.at(-1)).toEqual({ state: 'refused', sources: ['ac'] })
  expect(errors).toEqual([])
  const tried = windows.calls.length
  lid.onState(true, ADAPTER)
  expect(windows.calls).toHaveLength(tried)

  lid.onState(false, ADAPTER)
  vi.advanceTimersByTime(GRACE)
  expect(statuses.at(-1)).toEqual({ state: 'untouched' })
  lid.onState(true, ADAPTER)
  expect(windows.calls.length).toBeGreaterThan(tried)
})

it('reports a powercfg that fails, without trying again while the work goes on', () => {
  const run: Powercfg = () => {
    throw new Error('powercfg failed')
  }
  const { lid, errors, lines, statuses } = hold(run)
  lid.onState(true, ADAPTER)
  lid.onState(true, ADAPTER)
  expect(errors).toEqual(['powercfg failed'])
  expect(statuses).toEqual([{ state: 'untouched' }])
  expect(lines).toEqual([expect.stringMatching(/ lid power=dc set failed$/)])
})
