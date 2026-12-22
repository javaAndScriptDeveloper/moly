import type { MenuItemConstructorOptions } from 'electron'
import { expect, it, vi } from 'vitest'
import { appMenuTemplate } from '../../src/main/app-menu'

const actions = (goBack: (() => void) | null): Parameters<typeof appMenuTemplate>[0] => ({
  softRestart: () => {},
  goBack,
  safeReload: () => {},
  openSettings: () => {},
  openChangelog: () => {},
  exportDiagnostics: () => {},
  resetChatTextSize: () => {},
  close: () => {}
})

function flat(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flat(item.submenu) : [])])
}

it('gives Windows a File menu with Ctrl shortcuts and no macOS-only roles', () => {
  const items = flat(
    appMenuTemplate(
      actions(() => {}),
      'windows'
    )
  )
  const roles = items.map(({ role }) => role)
  for (const role of ['appMenu', 'services', 'hide', 'hideOthers', 'unhide', 'help', 'about'])
    expect(roles).not.toContain(role)
  expect(items.find(({ role }) => role === 'windowMenu')?.submenu).toEqual([{ role: 'minimize' }])
  expect(items.find(({ role }) => role === 'quit')?.accelerator).toBe('Ctrl+Q')
  expect(items.find(({ role }) => role === 'close')?.accelerator).toBe('Ctrl+Shift+W')
  const byId = (id: string): MenuItemConstructorOptions | undefined =>
    items.find((item) => item.id === id)
  expect(byId('settings')?.accelerator).toBe('Ctrl+,')
  expect(byId('close')?.accelerator).toBe('Ctrl+W')
  expect(byId('soft-restart')).toBeDefined()
  expect(byId('go-back')).toBeDefined()
  expect(flat(appMenuTemplate(actions(null), 'windows')).some(({ id }) => id === 'go-back')).toBe(
    false
  )
})

it('names Moly on the macOS About, Hide and Quit items', () => {
  const items = flat(appMenuTemplate(actions(null), 'mac'))
  const label = (role: string): unknown => items.find((item) => item.role === role)?.label
  expect([label('about'), label('hide'), label('quit')]).toEqual([
    'About Moly',
    'Hide Moly',
    'Quit Moly'
  ])
})

it('puts Export Diagnostics in the macOS Help menu', () => {
  const exportDiagnostics = vi.fn()
  const help = appMenuTemplate({ ...actions(null), exportDiagnostics }, 'mac').find(
    ({ role }) => role === 'help'
  )
  const item = flat(help ? [help] : []).find(({ id }) => id === 'export-diagnostics')
  expect(item?.label).toBe('Export Diagnostics…')
  if (!item?.click) throw new Error('Missing Export Diagnostics action')
  Reflect.apply(item.click, undefined, [])
  expect(exportDiagnostics).toHaveBeenCalledOnce()
})

it.each(['mac', 'windows'] as const)(
  'puts Safe Reload after Force Reload in the %s View menu',
  (platform) => {
    const safeReload = vi.fn()
    const view = appMenuTemplate({ ...actions(null), safeReload }, platform).find(
      ({ role }) => role === 'viewMenu'
    )
    const submenu = Array.isArray(view?.submenu) ? view.submenu : []
    const index = submenu.findIndex(({ role }) => role === 'forceReload')
    const item = submenu[index + 1]
    expect(item?.id).toBe('safe-reload')
    expect(item?.label).toBe('Safe Reload')
    if (!item?.click) throw new Error('Missing Safe Reload action')
    Reflect.apply(item.click, undefined, [])
    expect(safeReload).toHaveBeenCalledOnce()
  }
)
