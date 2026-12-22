import { afterEach, expect, it, vi } from 'vitest'
import type { Menu, MenuItemConstructorOptions } from 'electron'
import { startTray, trayMenu, trayTooltip, type TrayActions } from '../../src/main/tray'
import { setLanguage } from '../../src/renderer/src/strings/t'

afterEach(() => setLanguage('en'))

function actions(): TrayActions {
  return { open: vi.fn(), openSettings: vi.fn(), safeReload: vi.fn(), quit: vi.fn() }
}

it('the tray menu opens the window, opens Settings, reloads safely and quits', () => {
  const act = actions()
  const items = trayMenu(act)
  expect(items.map((item) => item.label ?? item.type)).toEqual([
    'Open Moly',
    'Settings',
    'Safe Reload',
    'separator',
    'Quit Moly'
  ])
  for (const item of items) if (item.click) Reflect.apply(item.click, undefined, [])
  expect(act.open).toHaveBeenCalledOnce()
  expect(act.openSettings).toHaveBeenCalledOnce()
  expect(act.safeReload).toHaveBeenCalledOnce()
  expect(act.quit).toHaveBeenCalledOnce()
})

it('the tooltip counts the sessions that need you', () => {
  expect(trayTooltip(0)).toBe('Moly')
  expect(trayTooltip(1)).toBe('Moly · 1 session needs you')
  expect(trayTooltip(3)).toBe('Moly · 3 sessions need you')
})

it('starts with the menu and tooltip, opens on click, counts waiting sessions and is destroyed once', () => {
  let click = (): void => {}
  let destroyed = false
  const tray = {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    destroy: vi.fn(() => {
      destroyed = true
    }),
    isDestroyed: () => destroyed,
    on: vi.fn((_event: 'click', listener: () => void) => {
      click = listener
    })
  }
  const menu = {} as Menu
  const buildMenu = vi.fn(() => menu)
  const act = actions()
  const appTray = startTray({ create: () => tray, buildMenu, actions: act })
  expect(tray.setContextMenu).toHaveBeenCalledExactlyOnceWith(menu)
  expect(tray.setToolTip).toHaveBeenLastCalledWith('Moly')
  click()
  expect(act.open).toHaveBeenCalledOnce()
  appTray.setWaiting(2)
  expect(tray.setToolTip).toHaveBeenLastCalledWith('Moly · 2 sessions need you')
  appTray.relabel()
  expect(buildMenu).toHaveBeenCalledTimes(2)
  expect(tray.setToolTip).toHaveBeenLastCalledWith('Moly · 2 sessions need you')
  appTray.dispose()
  appTray.dispose()
  appTray.setWaiting(1)
  expect(tray.destroy).toHaveBeenCalledOnce()
  expect(tray.setToolTip).toHaveBeenCalledTimes(3)
})

it('relabels the menu and tooltip in a new language', () => {
  const tray = {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    destroy: vi.fn(),
    isDestroyed: () => false,
    on: vi.fn()
  }
  const buildMenu = vi.fn<(template: MenuItemConstructorOptions[]) => Menu>(() => ({}) as Menu)
  const appTray = startTray({ create: () => tray, buildMenu, actions: actions() })
  appTray.setWaiting(2)
  setLanguage('ru')
  appTray.relabel()
  expect(buildMenu.mock.lastCall?.[0].map((item) => item.label ?? item.type)).toEqual([
    'Открыть Moly',
    'Настройки',
    'Безопасная перезагрузка',
    'separator',
    'Выйти из Moly'
  ])
  expect(tray.setToolTip).toHaveBeenLastCalledWith('Moly · 2 сессии ждут вас')
})
