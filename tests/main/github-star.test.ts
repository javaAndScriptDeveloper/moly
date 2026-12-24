import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requireGh } from '../../src/main/agents/adapters'
import { GithubStar } from '../../src/main/github-star'
import { StateStore } from '../../src/main/store'
import { t } from '../../src/renderer/src/strings/t'
import { DAY_MS } from '../../src/shared/sessions'
import { FIXTURE_BIN } from '../fixtures/fake-cli'
import { pathOf } from '../fixtures/platform'

vi.mock('electron', () => ({ app: { getPath: () => '/app/data' } }))

const NOW = Date.parse('2026-12-23T12:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000

let dir: string
let store: StateStore
let star: GithubStar

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  dir = mkdtempSync(join(tmpdir(), 'github-star-'))
  store = new StateStore(join(dir, 'state.json'))
  star = createStar()
})

function createStar(): GithubStar {
  const path = pathOf(FIXTURE_BIN, process.env['PATH'] ?? '')
  return new GithubStar({
    store,
    gh: () => requireGh(path),
    shellEnv: async () => ({ PATH: path }),
    random: () => 0.5
  })
}

afterEach(async () => {
  await store.flush()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

// status is what GitHub answers when asked whether the account starred Moly.
function connect(login: string, status: string): string {
  const ghConfigDir = mkdtempSync(join(dir, 'gh-'))
  writeFileSync(join(ghConfigDir, '.stub-star'), status)
  store.update((state) => {
    state.githubAccounts.push({ id: login, login, ghConfigDir, createdAt: '' })
  })
  return ghConfigDir
}

it('asks once an account is connected, then again only days after the question was shown', async () => {
  expect(await star.offer()).toBeNull()
  expect(store.get().githubStar.nextOfferAt).toBeNull()

  connect('home', '404')
  connect('work', '404')
  expect((await star.offer())?.accountIds).toEqual(['home', 'work'])
  star.shown('medal')

  vi.setSystemTime(NOW + 3.5 * DAY_MS - 1)
  expect(await star.offer()).toBeNull()
  vi.setSystemTime(NOW + 3.5 * DAY_MS)
  expect((await star.offer())?.accountIds).toEqual(['home', 'work'])
})

it.each([
  ['GitHub cannot be reached', '503'],
  ['the question never got on screen', '404']
])('asks again an hour later when %s', async (_, status) => {
  const home = connect('home', status)
  await star.offer()

  writeFileSync(join(home, '.stub-star'), '404')
  vi.setSystemTime(NOW + HOUR_MS - 1)
  expect(await star.offer()).toBeNull()
  vi.setSystemTime(NOW + HOUR_MS)
  expect((await star.offer())?.accountIds).toEqual(['home'])
})

it('never asks again once one account has the star', async () => {
  connect('home', '404')
  connect('work', '204')
  expect(await star.offer()).toBeNull()
  expect(store.get().githubStar).toEqual({ starred: true, nextOfferAt: null, shown: [] })
})

it('leaves out an account GitHub gives no answer for', async () => {
  connect('home', '404')
  connect('expired', '401')
  expect((await star.offer())?.accountIds).toEqual(['home'])
})

it('gives the star from the chosen account and stops asking', async () => {
  const home = connect('home', '404')
  const work = connect('work', '404')
  await star.give('work')
  expect(readFileSync(join(work, '.stub-star'), 'utf8')).toBe('204')
  expect(readFileSync(join(home, '.stub-star'), 'utf8')).toBe('404')
  expect(await star.offer()).toBeNull()
})

it('keeps asking when GitHub refuses the star', async () => {
  connect('home', '403')
  await expect(star.give('home')).rejects.toThrow(t('star.failed', { login: 'home' }))
  expect(store.get().githubStar.starred).toBe(false)
})

it('offers the scenes in turn across a restart, and keeps them once the star is given', async () => {
  connect('home', '404')
  expect((await star.offer())?.scene).toBe('medal')
  star.shown('medal')
  await store.flush()

  store = new StateStore(join(dir, 'state.json'))
  star = createStar()
  vi.setSystemTime(NOW + 5 * DAY_MS)
  expect((await star.offer())?.scene).toBe('peek')
  star.shown('peek')
  await star.give('home')
  expect(store.get().githubStar).toEqual({
    starred: true,
    nextOfferAt: null,
    shown: ['medal', 'peek']
  })
})
