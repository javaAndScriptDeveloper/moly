import type { MenuItemConstructorOptions } from 'electron'
import { t } from '../renderer/src/strings/t'
import type { Platform } from '../shared/platform'

interface MenuActions {
  softRestart: () => void
  goBack: (() => void) | null
  safeReload: () => void
  openSettings: () => void
  openChangelog: () => void
  exportDiagnostics: () => void
  resetChatTextSize: () => void
  close: () => void
}

function goBackItem(actions: MenuActions): MenuItemConstructorOptions[] {
  return actions.goBack
    ? [
        {
          id: 'go-back',
          label: t('orchestrator.update.install.goBack.menu'),
          click: actions.goBack
        }
      ]
    : []
}

function viewMenu(actions: MenuActions): MenuItemConstructorOptions {
  return {
    role: 'viewMenu',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { id: 'safe-reload', label: t('menu.safeReload'), click: actions.safeReload },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom', accelerator: '', registerAccelerator: false },
      { role: 'zoomIn', accelerator: '', registerAccelerator: false },
      { role: 'zoomOut', accelerator: '', registerAccelerator: false },
      {
        id: 'reset-chat-text-size',
        label: t('shortcuts.chatTextReset'),
        click: actions.resetChatTextSize
      },
      { type: 'separator' },
      { role: 'togglefullscreen' }
    ]
  }
}

// The menu bar is hidden on Windows; the menu stays installed for its accelerators, and the title
// bar's menu button reaches its actions. The window menu keeps only Minimise: the system Close it
// brings by default would take Ctrl+W from closing the current view.
function windowsMenuTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  return [
    {
      label: t('menu.file'),
      submenu: [
        {
          id: 'settings',
          label: t('settings.title'),
          accelerator: 'Ctrl+,',
          click: actions.openSettings
        },
        { id: 'close', label: t('menu.close'), accelerator: 'Ctrl+W', click: actions.close },
        { role: 'close', accelerator: 'Ctrl+Shift+W' },
        { type: 'separator' },
        { id: 'soft-restart', label: t('quit.restart'), click: actions.softRestart },
        ...goBackItem(actions),
        { role: 'quit', accelerator: 'Ctrl+Q' }
      ]
    },
    { role: 'editMenu' },
    viewMenu(actions),
    { role: 'windowMenu', submenu: [{ role: 'minimize' }] }
  ]
}

export function appMenuTemplate(
  actions: MenuActions,
  platform: Platform
): MenuItemConstructorOptions[] {
  if (platform === 'windows') return windowsMenuTemplate(actions)
  return [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about', label: t('menu.about') },
        { type: 'separator' },
        {
          id: 'settings',
          label: t('settings.title'),
          accelerator: 'CmdOrCtrl+,',
          click: actions.openSettings
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: t('menu.hide') },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { id: 'soft-restart', label: t('quit.restart'), click: actions.softRestart },
        ...goBackItem(actions),
        { role: 'quit', label: t('menu.quit') }
      ]
    },
    {
      label: t('menu.file'),
      submenu: [
        {
          id: 'close',
          label: t('menu.close'),
          accelerator: 'CmdOrCtrl+W',
          click: actions.close
        },
        { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }
      ]
    },
    { role: 'editMenu' },
    viewMenu(actions),
    { role: 'windowMenu' },
    {
      role: 'help',
      label: t('settings.help'),
      submenu: [
        { label: t('settings.changelog'), click: actions.openChangelog },
        {
          id: 'export-diagnostics',
          label: t('diagnostics.menu'),
          click: actions.exportDiagnostics
        }
      ]
    }
  ]
}
