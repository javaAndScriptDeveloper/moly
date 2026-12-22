import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { launchApp } from '../../e2e/launch'
import { fakeAgentCommand } from '../fixtures/fake-agent-command'
import { fakeLidEnv } from '../fixtures/fake-lid'

const launch = vi.hoisted(() => vi.fn<(options: { env: NodeJS.ProcessEnv }) => Promise<never>>())
vi.mock('@playwright/test', () => ({ _electron: { launch } }))
afterEach(() => vi.unstubAllEnvs())

it('launches with zero memory usage and load when the parent has them high', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moly-launch-'))
  const stopped = new Error('Launch intercepted')
  launch.mockReset().mockRejectedValue(stopped)
  vi.stubEnv('MOLY_MEMORY_USED_PCT', '99')
  vi.stubEnv('MOLY_LOAD', '80')
  try {
    await expect(launchApp({ MOLY_USER_DATA: join(dir, 'data') })).rejects.toBe(stopped)
    expect(launch.mock.calls[0]?.[0].env['MOLY_MEMORY_USED_PCT']).toBe('0')
    expect(launch.mock.calls[0]?.[0].env['MOLY_LOAD']).toBe('0')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('gives every copy a fake powercfg and lid backup beside its user data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moly-launch-'))
  const stopped = new Error('Launch intercepted')
  launch.mockReset().mockRejectedValue(stopped)
  try {
    await expect(launchApp({ MOLY_USER_DATA: join(dir, 'data') })).rejects.toBe(stopped)
    expect(launch.mock.calls[0]?.[0].env['MOLY_TEST_LID']).toBe(fakeLidEnv(join(dir, 'lid')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('gives every copy the fake agent unless the caller names its own', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moly-launch-'))
  const stopped = new Error('Launch intercepted')
  launch.mockReset().mockRejectedValue(stopped)
  vi.stubEnv('MOLY_AGENT_COMMAND', '["real-agent"]')
  const userData = join(dir, 'data')
  try {
    await expect(launchApp({ MOLY_USER_DATA: userData })).rejects.toBe(stopped)
    expect(launch.mock.calls[0]?.[0].env['MOLY_AGENT_COMMAND']).toBe(fakeAgentCommand())
    await expect(
      launchApp({ MOLY_USER_DATA: userData, MOLY_AGENT_COMMAND: '["own"]' })
    ).rejects.toBe(stopped)
    expect(launch.mock.calls[1]?.[0].env['MOLY_AGENT_COMMAND']).toBe('["own"]')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
