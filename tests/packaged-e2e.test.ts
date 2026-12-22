import { expect, it, vi } from 'vitest'
import { missingPackagedApp } from '../scripts/suite-plan.mjs'

const harness = vi.hoisted(() => ({
  beforeAll: vi.fn(),
  exists: vi.fn<typeof import('node:fs').existsSync>(() => false)
}))
vi.mock('@playwright/test', async (original) => ({
  ...(await original<typeof import('@playwright/test')>()),
  test: Object.assign(vi.fn(), { beforeAll: harness.beforeAll })
}))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: harness.exists
}))

it('fails before launching when the bundle is missing instead of skipping', async () => {
  await import('../e2e/packaged.spec')
  expect(harness.beforeAll).toHaveBeenCalledTimes(1)
  const check: () => void = harness.beforeAll.mock.calls[0][0]
  expect(check).toThrow(/npm run e2e:packaged/)
  harness.exists.mockReturnValue(true)
  expect(check).not.toThrow()
})

it('names the command that brings the packaged app on each system', () => {
  expect(missingPackagedApp('mac')).toMatch(/npm run e2e:packaged/)
  expect(missingPackagedApp('windows')).toContain(
    'Set MOLY_PACKAGED_DIR to the folder that holds "Moly.exe", then run npm run suite:packaged.'
  )
})
