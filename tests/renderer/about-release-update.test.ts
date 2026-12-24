// @vitest-environment jsdom
import { act, createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { AboutPage } from '../../src/renderer/src/components/settings/AboutPage'
import { useMoly } from '../../src/renderer/src/store'
import { t } from '../../src/renderer/src/strings/t'
import type { MolyEvent, ReleaseUpdate } from '../../src/shared/types'
import { button, click, flush, mockMoly, render } from '../fixtures/dom'

const about = {
  version: '0.1.2',
  canGoBack: false,
  release: true,
  builtAt: '2026-12-23T00:00:00.000Z',
  changelog: ''
}
const label = t('settings.releaseUpdate.checkNow')

beforeEach(() => useMoly.setState(useMoly.getInitialState(), true))

it('checks on a click and says what it found', async () => {
  const listeners = new Set<(event: MolyEvent) => void>()
  const checkReleaseUpdate = vi.fn(async () => {})
  mockMoly({
    getAbout: async () => about,
    releaseUpdate: async () => ({ check: { state: 'none' }, found: null }),
    checkReleaseUpdate,
    onEvent: (listener: (event: MolyEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  const { container } = render(createElement(AboutPage))
  await flush()
  await click(button(container, label))
  expect(checkReleaseUpdate).toHaveBeenCalledOnce()

  const shows = (update: ReleaseUpdate, text: string, busy: boolean): void => {
    act(() => listeners.forEach((listener) => listener({ type: 'release-update', update })))
    expect(container.textContent).toContain(text)
    expect(button(container, label).disabled).toBe(busy)
  }
  const version = '0.1.3'
  const done = { state: 'done' } as const
  shows({ check: { state: 'running' }, found: null }, t('settings.releaseUpdate.checking'), true)
  shows({ check: done, found: null }, t('settings.releaseUpdate.upToDate'), false)
  shows(
    { check: done, found: { version, changelog: null, state: 'downloading' } },
    t('settings.releaseUpdate.downloading', { version }),
    true
  )
  shows(
    {
      check: { state: 'failed', reason: 'offline\nstack' },
      found: { version, changelog: null, state: 'downloaded' }
    },
    t('settings.releaseUpdate.checkFailed', { reason: 'offline' }),
    false
  )
  expect(container.textContent).toContain(t('settings.releaseUpdate.downloaded', { version }))
  shows(
    { check: done, found: { version, state: 'failed', reason: 'damaged', lasting: true } },
    t('settings.releaseUpdate.downloadFailed', { version, reason: 'damaged' }),
    false
  )
})

it('offers no check in a copy that does not update from releases', async () => {
  mockMoly({ getAbout: async () => ({ ...about, release: false }) })
  const { container } = render(createElement(AboutPage))
  await flush()
  expect(container.textContent).toContain('0.1.2')
  expect(() => button(container, label)).toThrow()
})
