// @vitest-environment jsdom
import { createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { defaultState } from '../../src/main/store'
import { TitleBar } from '../../src/renderer/src/components/TitleBar'
import { useMoly } from '../../src/renderer/src/store'
import { t } from '../../src/renderer/src/strings/t'
import { button, click, flush, mockMoly, render } from '../fixtures/dom'

beforeEach(() => useMoly.setState(useMoly.getInitialState(), true))

async function openMenu(
  canGoBack: boolean,
  collapsed: boolean
): Promise<{
  api: Record<
    'softRestart' | 'goBackToPrevious' | 'quitApp' | 'exportDiagnostics' | 'showDiagnostics',
    ReturnType<typeof vi.fn>
  >
  container: HTMLElement
  choose: (row: string) => Promise<void>
}> {
  const api = {
    platform: 'windows',
    getAbout: async () => ({ version: '0.1.0', canGoBack, builtAt: '', changelog: '' }),
    softRestart: vi.fn(async () => {}),
    goBackToPrevious: vi.fn(async () => {}),
    quitApp: vi.fn(async () => {}),
    exportDiagnostics: vi.fn(async () => '/downloads/moly-lab-diagnostics-20261201-120000.zip'),
    showDiagnostics: vi.fn(async () => {})
  }
  mockMoly(api)
  const state = defaultState()
  state.settings.sidebarCollapsed = collapsed
  const { container } = render(createElement(TitleBar, { state }))
  await flush()
  const choose = async (row: string): Promise<void> => {
    await click(button(container, t('menu.label')))
    const item = [...container.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
      (element) => element.firstElementChild?.textContent === row
    )
    if (!item) throw new Error(`Missing menu row: ${row}`)
    await click(item)
  }
  return { api, container, choose }
}

it.each([true, false])('on Windows each menu row runs its action once (rail: %s)', async (rail) => {
  const { api, choose } = await openMenu(true, rail)
  await choose(t('settings.title'))
  expect(useMoly.getState().settingsView).toBe('general')
  await choose(t('menu.whatsNew'))
  expect(useMoly.getState().settingsView).toBe('changelog')
  await choose(t('diagnostics.menu'))
  await choose(t('quit.restart'))
  await choose(t('orchestrator.update.install.goBack.menu'))
  await choose(t('menu.quit'))
  expect(api.softRestart).toHaveBeenCalledOnce()
  expect(api.goBackToPrevious).toHaveBeenCalledOnce()
  expect(api.quitApp).toHaveBeenCalledOnce()
  expect(api.exportDiagnostics).toHaveBeenCalledOnce()
  expect(api.showDiagnostics).toHaveBeenCalledWith(
    '/downloads/moly-lab-diagnostics-20261201-120000.zip'
  )
})

it('shows the Settings shortcut as text and Go back only where Moly can go back', async () => {
  const { container } = await openMenu(false, true)
  await click(button(container, t('menu.label')))
  const rows = [...container.querySelectorAll('[role=menuitem]')].map((row) => row.textContent)
  expect(rows).toEqual([
    `${t('settings.title')}Ctrl+,`,
    t('menu.whatsNew'),
    t('diagnostics.menu'),
    t('quit.restart'),
    t('menu.quit')
  ])
})

it('draws no menu button on macOS', () => {
  mockMoly({})
  const { container } = render(createElement(TitleBar, { state: defaultState() }))
  expect(container.querySelector(`[aria-label="${t('menu.label')}"]`)).toBeNull()
})
