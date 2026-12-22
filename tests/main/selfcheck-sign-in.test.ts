import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SELF_CHECKS, type CheckOutcome } from '../../src/main/selfcheck/checks'
import { defaultState } from '../../src/main/store'
import { FIXTURE_BIN } from '../fixtures/fake-cli'
import { pathOf } from '../fixtures/platform'

vi.mock('../../src/main/agents/shell-path', async (original) => ({
  ...(await original<typeof import('../../src/main/agents/shell-path')>()),
  resolveShellEnv: async () => ({ ...process.env })
}))
const started = vi.hoisted(() => ({
  runs: [] as { run: import('../../src/main/accounts/login').SignInRun; ended: boolean }[],
  ready: Promise.withResolvers<void>()
}))
vi.mock('../../src/main/accounts/login', async (original) => {
  const actual = await original<typeof import('../../src/main/accounts/login')>()
  return {
    ...actual,
    startSignIn: (...args: Parameters<typeof actual.startSignIn>) => {
      const run = actual.startSignIn(...args)
      const record = { run, ended: false }
      started.runs.push(record)
      void run.exit.then(() => {
        record.ended = true
      })
      started.ready.resolve()
      return run
    }
  }
})
let root: string
beforeEach(async () => {
  started.runs = []
  started.ready = Promise.withResolvers()
  root = await mkdtemp(join(tmpdir(), 'moly-signin-check-'))
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
function check(signal?: AbortSignal): Promise<CheckOutcome> {
  const item = SELF_CHECKS.find((check) => check.id === 'sign-in-prompt')
  if (!item) throw new Error('Missing sign-in-prompt check')
  return item.run({
    tmpRoot: root,
    pathValue: pathOf(FIXTURE_BIN, process.env.PATH ?? ''),
    nodeRunner: process.execPath,
    state: defaultState,
    signal
  })
}
it('reads gh and Claude prompts, skips Codex and removes scratch folders', async () => {
  expect(await check()).toEqual({
    ok: true,
    detail:
      'Sign-in prompts read for gh and claude; codex is not checked because it opens the browser itself'
  })
  expect(started.runs).toHaveLength(2)
  expect(started.runs.every(({ ended }) => ended)).toBe(true)
  expect(await readdir(root)).toEqual([])
})
it('fails naming gh when its output has no prompt and cleans up', async () => {
  vi.stubEnv('STUB_LOGIN_OUTPUT', 'unreadable')
  vi.stubEnv('STUB_LOGIN_EXIT', '1')
  expect(await check()).toMatchObject({
    ok: false,
    detail: expect.stringContaining('gh: Moly could not read the sign-in from gh')
  })
  expect(await readdir(root)).toEqual([])
})
it('an already cancelled check starts nothing', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(check(controller.signal)).rejects.toThrow()
  expect(await readdir(root)).toEqual([])
})

it.each(['timeout', 'cancel'] as const)(
  'stops a waiting prompt on %s and removes its folder',
  async (mode) => {
    vi.stubEnv('STUB_LOGIN_OUTPUT', 'unreadable')
    vi.useFakeTimers({ fakeNodeBuiltins: true })
    const controller = new AbortController()
    const result = check(controller.signal)
    const assertion =
      mode === 'cancel'
        ? expect(result).rejects.toThrow()
        : expect(result).resolves.toMatchObject({
            ok: false,
            detail: expect.stringContaining('gh: Moly could not read')
          })
    await started.ready.promise
    if (mode === 'cancel') controller.abort()
    else await vi.advanceTimersByTimeAsync(30000)
    await Promise.all(started.runs.map(({ run }) => run.exit))
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0))
    await assertion
    expect(await readdir(root)).toEqual([])
  }
)
