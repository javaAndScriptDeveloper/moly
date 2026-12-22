// @vitest-environment jsdom
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { SelfUpdate } from '../../src/renderer/src/components/SelfUpdate'
import { t } from '../../src/renderer/src/strings/t'
import { defaultOrchestratorSettings } from '../../src/shared/orchestrator/state'
import type { Platform } from '../../src/shared/platform'
import { flush, mockMoly, render } from '../fixtures/dom'

async function shown(
  ownSource: boolean,
  platform: Platform = 'mac'
): Promise<{ container: HTMLElement; changed: ReturnType<typeof vi.fn> }> {
  mockMoly({ platform, readIsMolyLabSource: async () => ownSource })
  const changed = vi.fn()
  const { container } = render(
    createElement(SelfUpdate, {
      projectId: 'p',
      settings: defaultOrchestratorSettings([]),
      change: changed
    })
  )
  await flush()
  return { container, changed }
}

it("offers the switch, off, in Moly's own source and turns it on", async () => {
  const { container, changed } = await shown(true)
  const toggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Update Moly from its own project"]'
  )
  expect(toggle?.getAttribute('aria-checked')).toBe('false')
  await act(async () => toggle?.click())
  expect(changed).toHaveBeenCalledWith({ selfUpdate: true })
})

it('shows nothing in any other project', async () => {
  expect((await shown(false)).container.textContent).toBe('')
})

it('says to run the new installer on Windows instead of offering the switch', async () => {
  const { container } = await shown(true, 'windows')
  expect(container.querySelector('[role="switch"]')).toBeNull()
  expect(container.textContent).toContain(t('orchestrator.selfUpdate.manualOnWindows'))
})
