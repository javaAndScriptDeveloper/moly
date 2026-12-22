import { readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { t } from '../../renderer/src/strings/t'
import { unlessCode } from '../errno'

// The packaging names the executable after the bundle, so a renamed build carries its own.
export function appExecutable(app: string): string {
  return join(app, 'Contents', 'MacOS', basename(app, '.app'))
}

// The app bundle holding the running executable, at <app>/Contents/MacOS/<executable>.
export function installedApp(execPath: string): string {
  return resolve(execPath, '..', '..', '..')
}

// The names of the app bundles in a folder; a missing folder has none.
export async function appsIn(folder: string): Promise<string[]> {
  const names = await unlessCode('ENOENT', [], readdir(folder))
  return names.filter((name) => name.endsWith('.app'))
}

// The one app a prepared update's folder holds, under whatever name its build gave it.
export async function updateApp(folder: string): Promise<string> {
  const apps = await appsIn(folder)
  const [app] = apps
  if (app === undefined || apps.length > 1)
    throw new Error(t('orchestrator.update.install.noUpdateApp', { folder }))
  return join(folder, app)
}
