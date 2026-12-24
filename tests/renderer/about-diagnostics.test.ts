// @vitest-environment jsdom
import { createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { AboutPage } from '../../src/renderer/src/components/settings/AboutPage'
import { useMoly } from '../../src/renderer/src/store'
import { t } from '../../src/renderer/src/strings/t'
import { button, click, flush, mockMoly, render } from '../fixtures/dom'

beforeEach(() => useMoly.setState(useMoly.getInitialState(), true))

it('names the saved zip and reveals it from Show in folder', async () => {
  const showDiagnostics = vi.fn(async () => {})
  mockMoly({
    exportDiagnostics: async () =>
      'C:\\Users\\test\\Downloads\\moly-lab-diagnostics-20261201-090507.zip',
    showDiagnostics
  })
  const { container } = render(createElement(AboutPage))
  expect(container.textContent).toContain(t('diagnostics.help'))
  await click(button(container, t('diagnostics.export')))
  await flush()
  expect(container.textContent).toContain(
    t('diagnostics.saved', { file: 'moly-lab-diagnostics-20261201-090507.zip' })
  )
  await click(button(container, t('diagnostics.show')))
  expect(showDiagnostics).toHaveBeenCalledWith(
    'C:\\Users\\test\\Downloads\\moly-lab-diagnostics-20261201-090507.zip'
  )
})

it('shows why the export failed', async () => {
  mockMoly({ exportDiagnostics: async () => Promise.reject(new Error('Downloads is read-only')) })
  const { container } = render(createElement(AboutPage))
  await click(button(container, t('diagnostics.export')))
  await flush()
  expect(container.querySelector('[role=alert]')?.textContent).toBe('Downloads is read-only')
})

it('says a release updates from Moly’s releases, and nothing of the kind otherwise', async () => {
  for (const release of [true, false]) {
    mockMoly({
      getAbout: async () => ({
        version: '0.1.3',
        canGoBack: false,
        release,
        builtAt: '2026-12-23',
        changelog: ''
      })
    })
    const { container, unmount } = render(createElement(AboutPage))
    await flush()
    expect(container.textContent?.includes(t('settings.updatesFromReleases'))).toBe(release)
    unmount()
  }
})
