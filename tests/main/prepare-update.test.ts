import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareUpdate } from '../../src/main/self-update/prepare'
import { t } from '../../src/renderer/src/strings/t'
import { onMac } from '../fixtures/platform'

const RUNNING_APP = '/Applications/Moly Lab.app'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

// The package:like script records the app it was told to sign like and leaves a stand-in for the
// app named after productName: it records what it was started with, then does what FAKE_APP says.
const MAKE_APP = `
const { mkdirSync, writeFileSync } = require('node:fs')
const { productName } = require('./package.json')
writeFileSync(process.env.SIGNED_LIKE_LOG, process.argv[2])
const dir = 'dist/mac-arm64/' + productName + '.app/Contents/MacOS'
mkdirSync(dir, { recursive: true })
writeFileSync(dir + '/' + productName, [
  '#!/bin/sh',
  'echo "$HOME|$MOLY_USER_DATA|$MOLY_TEST_HIDDEN|$MOLY_ACCOUNTS_ROOT" > "$FAKE_APP_LOG"',
  '[ "$FAKE_APP" = crash ] && { echo "crashed on start"; exit 1; }',
  ': > "$MOLY_START_CHECK"'
].join('\\n'), { mode: 0o755 })
`

let dir: string
let repo: string
let into: string

function commit(packageScript: string, productName = 'Moly Lab'): string {
  writeFileSync(join(repo, 'make-app.js'), MAKE_APP)
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({
      name: 'fake',
      productName,
      scripts: { 'package:like': packageScript }
    })
  )
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c')
  return git(repo, 'rev-parse', 'HEAD')
}

const prepare = (sha: string, env: NodeJS.ProcessEnv = {}): ReturnType<typeof prepareUpdate> =>
  prepareUpdate({
    repoPath: repo,
    commit: sha,
    setupCommand: 'echo set up',
    env: {
      ...process.env,
      MOLY_ACCOUNTS_ROOT: '/author/accounts',
      FAKE_APP_LOG: join(dir, 'started'),
      SIGNED_LIKE_LOG: join(dir, 'signed-like'),
      ...env
    },
    signal: new AbortController().signal,
    into,
    runningApp: RUNNING_APP
  })
const copies = (): number => git(repo, 'worktree', 'list').split('\n').length

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prepare-update-test-'))
  repo = join(dir, 'repo')
  into = join(dir, 'into')
  mkdirSync(repo)
  mkdirSync(into)
  git(repo, 'init', '-q')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it.runIf(onMac)(
  'packages the commit signed like the running app, keeps the app and checks it opens on throwaway folders',
  async () => {
    const sha = commit('node make-app.js')
    expect(await prepare(sha)).toEqual({ kind: 'ready', commit: sha })
    expect(readFileSync(join(dir, 'signed-like'), 'utf8')).toBe(RUNNING_APP)
    expect(existsSync(join(into, 'Moly Lab.app', 'Contents', 'MacOS', 'Moly Lab'))).toBe(true)
    const [home, userData, hidden, accounts] = readFileSync(join(dir, 'started'), 'utf8')
      .trim()
      .split('|')
    expect(home).toMatch(/moly-start-check-.*\/home$/)
    expect(userData).toMatch(/moly-start-check-.*\/user-data$/)
    expect(hidden).toBe('1')
    expect(accounts).toBe('')
    expect(existsSync(home)).toBe(false)
    expect(copies()).toBe(1)
  }
)

it.runIf(onMac)('names the step that failed with its output, and removes the copy', async () => {
  const sha = commit('echo signing broke && exit 1')
  const result = await prepare(sha)
  expect(result).toMatchObject({ kind: 'failed', commit: sha, step: 'package' })
  expect(result.kind === 'failed' ? result.output : '').toContain('signing broke')
  expect(existsSync(join(into, 'Moly Lab.app'))).toBe(false)
  expect(copies()).toBe(1)
})

it.runIf(onMac)(
  'says what to allow when packaging never ends, as when codesign waits at a keychain prompt',
  async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const sha = commit(
        `node -e "require('node:fs').writeFileSync(process.env.SIGNED_LIKE_LOG, ''); setInterval(() => {}, 1000)"`
      )
      const result = prepare(sha)
      await vi.waitFor(() => expect(existsSync(join(dir, 'signed-like'))).toBe(true), {
        timeout: 20_000
      })
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(await result).toEqual({
        kind: 'failed',
        commit: sha,
        step: 'package',
        output: t('orchestrator.update.packageTimedOut')
      })
    } finally {
      vi.useRealTimers()
    }
  }
)

it.runIf(onMac)(
  'keeps a build under the name its commit gives it and starts its own executable',
  async () => {
    const sha = commit('node make-app.js', 'Moly')
    expect(await prepare(sha)).toEqual({ kind: 'ready', commit: sha })
    expect(readdirSync(into)).toEqual(['Moly.app'])
    expect(existsSync(join(dir, 'started'))).toBe(true)
  }
)

it.runIf(onMac)('fails packaging that leaves no app', async () => {
  const sha = commit('echo packaged nothing')
  expect(await prepare(sha)).toEqual({
    kind: 'failed',
    commit: sha,
    step: 'package',
    output: t('orchestrator.update.noApp', { path: 'dist/mac-arm64' })
  })
})

it.runIf(onMac)('fails the start check of an app that exits before its window shows', async () => {
  const sha = commit('node make-app.js')
  const result = await prepare(sha, { FAKE_APP: 'crash' })
  expect(result).toMatchObject({ kind: 'failed', step: 'start' })
  expect(result.kind === 'failed' ? result.output : '').toContain('crashed on start')
})

it.runIf(onMac)('fails setup with its output before packaging', async () => {
  const sha = commit('node make-app.js')
  const result = await prepareUpdate({
    repoPath: repo,
    commit: sha,
    setupCommand: 'echo no registry && exit 1',
    env: process.env,
    signal: new AbortController().signal,
    into,
    runningApp: RUNNING_APP
  })
  expect(result).toMatchObject({ kind: 'failed', step: 'setup' })
  expect(result.kind === 'failed' ? result.output : '').toContain('no registry')
})
