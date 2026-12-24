import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  CliInstallService,
  INSTALL_DEADLINE_MS,
  INSTALL_OUTPUT_LIMIT_BYTES,
  type CliInstallServiceDeps
} from '../../src/main/agents/cli-install'
import { stopProcessTree } from '../../src/main/process/stop-tree'
import { t } from '../../src/renderer/src/strings/t'
import type { AgentKind, CliCheck, CliInstallResult, MolyEvent } from '../../src/shared/types'
import { NO_READ_ERRORS } from '../fixtures/cli-check'

vi.mock('../../src/main/process/stop-tree', async (original) => {
  const actual = await original<typeof import('../../src/main/process/stop-tree')>()
  return { stopProcessTree: vi.fn(actual.stopProcessTree) }
})

const INSTALLER = join(__dirname, '../fixtures/fake-installer.mjs')
const FOLDERS = ['C:\\Users\\me\\.local\\bin']
const services: CliInstallService[] = []
const scratch: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(stopProcessTree).mockClear()
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function checkWith(agent: AgentKind, version: string | null): CliCheck {
  return {
    current: { claude: null, codex: null, grok: null, [agent]: version },
    readErrors: NO_READ_ERRORS,
    verified: { claude: null, codex: null },
    state: 'unverified',
    results: []
  }
}

function serviceFor(
  args: string[],
  versionAfter: string | null,
  overrides: Partial<CliInstallServiceDeps> = {}
): {
  service: CliInstallService
  deps: CliInstallServiceDeps
  events: MolyEvent[]
  result: (agent: AgentKind) => CliInstallResult | undefined
} {
  const events: MolyEvent[] = []
  const deps: CliInstallServiceDeps = {
    platform: 'windows',
    installer: vi.fn(() => ({ command: process.execPath, args: [INSTALLER, ...args] })),
    refresh: vi.fn(async (agent: AgentKind) => ({
      check: checkWith(agent, versionAfter),
      folders: FOLDERS
    })),
    emit: (event) => events.push(event),
    ...overrides
  }
  const service = new CliInstallService(deps)
  services.push(service)
  const result = (agent: AgentKind): CliInstallResult | undefined => {
    const last = events.findLast((event) => event.type === 'cli-install' && event.agent === agent)
    return last?.type === 'cli-install' && last.state !== 'installing' ? last : undefined
  }
  return { service, deps, events, result }
}

function pidFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'moly-installer-'))
  scratch.push(dir)
  return join(dir, 'pid')
}

async function startedPid(file: string): Promise<number> {
  return vi.waitFor(
    () => {
      const pid = Number(readFileSync(file, 'utf8'))
      // The file exists before its text does, and signalling pid 0 reaches the test's own group.
      if (pid === 0) throw new Error('The installer has not written its pid yet')
      return pid
    },
    { timeout: 5000, interval: 20 }
  )
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it('reports Installing…, then the version read after the installer, its output and the folders searched', async () => {
  const { service, deps, events } = serviceFor(['ok'], '2.1.0')
  await service.install('claude')
  expect(deps.refresh).toHaveBeenCalledWith('claude')
  expect(events).toEqual([
    { type: 'cli-install', agent: 'claude', state: 'installing' },
    {
      type: 'cli-install',
      agent: 'claude',
      state: 'installed',
      version: '2.1.0',
      output: 'Downloading…\nInstalled\n',
      folders: FOLDERS
    }
  ])
})

it("fails with the installer's last stderr line when it exits with an error, keeping all its output", async () => {
  const { service, result } = serviceFor(['fail'], null)
  await service.install('codex')
  expect(result('codex')).toMatchObject({
    state: 'failed',
    reason: 'Disk is full',
    folders: FOLDERS
  })
  expect(result('codex')?.output).toContain('Downloading…')
  expect(result('codex')?.output).toContain('Some warning\nDisk is full')
})

it('fails when the installer succeeds but the CLI is still not found', async () => {
  const { service, result } = serviceFor(['ok'], null)
  await service.install('grok')
  expect(result('grok')).toMatchObject({
    state: 'failed',
    reason: t('cliInstall.notFoundAfter', { agent: t('vendor.grok') })
  })
})

it('keeps the installer output when re-reading the CLI fails', async () => {
  const refresh = vi.fn(async () => {
    throw new Error('PATH unreadable')
  })
  const { service, result } = serviceFor(['ok'], null, { refresh })
  await service.install('claude')
  expect(result('claude')).toEqual({
    type: 'cli-install',
    agent: 'claude',
    state: 'failed',
    reason: 'PATH unreadable',
    output: 'Downloading…\nInstalled\n',
    folders: []
  })
})

it('fails with the start error when the installer cannot start', async () => {
  const { service, result } = serviceFor([], null, {
    installer: () => ({ command: join(tmpdir(), 'no-such-installer'), args: [] })
  })
  await service.install('claude')
  expect(result('claude')).toMatchObject({
    state: 'failed',
    reason: expect.stringContaining('ENOENT')
  })
})

it('runs one installer per agent: a second click while it runs joins the first', async () => {
  const { service, deps } = serviceFor(['ok'], '2.1.0')
  const first = service.install('claude')
  expect(service.install('claude')).toBe(first)
  await first
  expect(deps.installer).toHaveBeenCalledTimes(1)
  await service.install('claude')
  expect(deps.installer).toHaveBeenCalledTimes(2)
})

it('says which agent has its installer running', async () => {
  const { service } = serviceFor(['ok'], '2.1.0')
  const running = service.install('claude')
  expect(service.installing('claude')).toBe(true)
  expect(service.installing('codex')).toBe(false)
  await service.settled('claude')
  expect(service.installing('claude')).toBe(false)
  await running
})

it('runs installers for different agents side by side', async () => {
  const { service, deps, result } = serviceFor(['ok'], '2.1.0')
  await Promise.all([service.install('claude'), service.install('codex')])
  expect(deps.installer).toHaveBeenCalledTimes(2)
  expect(result('claude')).toMatchObject({ state: 'installed' })
  expect(result('codex')).toMatchObject({ state: 'installed' })
})

it('stops a hung installer at the deadline and says so', async () => {
  const file = pidFile()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { service, result } = serviceFor(['hang', file], null)
  const install = service.install('claude')
  const pid = await startedPid(file)
  vi.advanceTimersByTime(INSTALL_DEADLINE_MS)
  await install
  expect(result('claude')).toMatchObject({ state: 'failed', reason: t('cliInstall.timedOut') })
  expect(alive(pid)).toBe(false)
  // Windows tells the installer's tree from a reused pid by its start time.
  expect(stopProcessTree).toHaveBeenCalledWith(expect.objectContaining({ pid }), expect.any(Number))
})

it('waits for the installer to close before reporting a timeout', async () => {
  const file = pidFile()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.mocked(stopProcessTree).mockResolvedValueOnce()
  const { service, deps, result } = serviceFor(['hang', file], null)
  const install = service.install('claude')
  const pid = await startedPid(file)
  try {
    await vi.advanceTimersByTimeAsync(INSTALL_DEADLINE_MS)
    expect(stopProcessTree).toHaveBeenCalledOnce()
    expect(result('claude')).toBeUndefined()
    expect(deps.refresh).not.toHaveBeenCalled()
  } finally {
    process.kill(pid, 'SIGKILL')
    await install
  }
  expect(result('claude')).toMatchObject({ state: 'failed', reason: t('cliInstall.timedOut') })
  expect(alive(pid)).toBe(false)
})

it('keeps an installer it could not stop at the deadline, so quitting stops it', async () => {
  const file = pidFile()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.mocked(stopProcessTree).mockRejectedValueOnce(new Error('taskkill failed'))
  const { service, result } = serviceFor(['hang', file], null)
  const install = service.install('claude')
  const pid = await startedPid(file)
  vi.advanceTimersByTime(INSTALL_DEADLINE_MS)
  await install
  expect(result('claude')).toMatchObject({ state: 'failed', reason: t('cliInstall.timedOut') })
  expect(result('claude')?.output).toContain('taskkill failed')
  expect(alive(pid)).toBe(true)
  const [[child, startedAt]] = vi.mocked(stopProcessTree).mock.calls
  const closed = vi.fn()
  child.once('close', closed)
  await service.dispose()
  expect(stopProcessTree).toHaveBeenCalledTimes(2)
  expect(stopProcessTree).toHaveBeenLastCalledWith(child, startedAt)
  expect(closed).toHaveBeenCalledOnce()
})

it('says the installer was stopped when something else kills it', async () => {
  const file = pidFile()
  const { service, result } = serviceFor(['hang', file], null)
  const install = service.install('claude')
  process.kill(await startedPid(file), 'SIGKILL')
  await install
  expect(result('claude')).toMatchObject({ state: 'failed', reason: t('cliInstall.stopped') })
})

it('stops the installer when Moly quits and reports nothing more', async () => {
  const file = pidFile()
  const { service, deps, events } = serviceFor(['hang', file], null)
  const quit = expect(service.install('claude')).rejects.toThrow(t('errors.quitting'))
  const pid = await startedPid(file)
  await service.dispose()
  await quit
  expect(alive(pid)).toBe(false)
  expect(stopProcessTree).toHaveBeenCalledWith(expect.objectContaining({ pid }), expect.any(Number))
  expect(deps.refresh).not.toHaveBeenCalled()
  expect(events).toEqual([{ type: 'cli-install', agent: 'claude', state: 'installing' }])
  await expect(service.install('claude')).rejects.toThrow(t('errors.quitting'))
})

it('keeps only the tail of a large output, decoding bad bytes leniently', async () => {
  const { service, result } = serviceFor(['flood'], '2.1.0')
  await service.install('claude')
  const output = result('claude')?.output ?? ''
  expect(output.length).toBeLessThanOrEqual(INSTALL_OUTPUT_LIMIT_BYTES + 1)
  expect(output.startsWith('…')).toBe(true)
  expect(output.endsWith('x\uFFFD\nend\n')).toBe(true)
})

it('refuses on macOS without starting anything', async () => {
  const { service, deps, events } = serviceFor(['ok'], null, { platform: 'mac' })
  await expect(service.install('claude')).rejects.toThrow(t('cliInstall.windowsOnly'))
  expect(deps.installer).not.toHaveBeenCalled()
  expect(events).toEqual([])
})
