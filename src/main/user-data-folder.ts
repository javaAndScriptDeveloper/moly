import { join, resolve } from 'node:path'

// The app's name before the rename. Its data folder is used in place, never copied or moved, and on
// macOS the Keychain item '<name> Safe Storage' holds the key to what that folder's build encrypted.
const LEGACY_APP_NAME = 'Moly Lab'

export interface UserDataInput {
  /** MOLY_USER_DATA, and MOLY_APP_DATA: an app-data folder of copies to run checks on. */
  env: NodeJS.ProcessEnv
  /** The system's app-data folder, Electron's app.getPath('appData'). */
  appData: string
  appName: string
  packaged: boolean
  exists: (path: string) => boolean
}

export interface UserDataFolder {
  folder: string
  /** The name Chromium must see on macOS to open the folder's secrets; null when it is the app's own. */
  keychainName: string | null
}

// A folder counts only when it holds state.json: Electron or a crash log may leave an empty folder
// under the new name, which must not switch a Moly Lab user to a fresh start.
export function userDataFolder(input: UserDataInput): UserDataFolder {
  const override = input.env['MOLY_USER_DATA']
  if (override) return { folder: resolve(override), keychainName: null }
  const appData = input.env['MOLY_APP_DATA'] || input.appData
  // A run from source keeps its own profile: on the installed app's it would share that app's state
  // and single-instance lock.
  const suffix = input.packaged ? '' : ' Dev'
  const holdsState = (folder: string): boolean => input.exists(join(folder, 'state.json'))
  const own = join(appData, `${input.appName}${suffix}`)
  const legacy = join(appData, `${LEGACY_APP_NAME}${suffix}`)
  if (legacy !== own && !holdsState(own) && holdsState(legacy)) {
    return { folder: legacy, keychainName: LEGACY_APP_NAME }
  }
  return { folder: own, keychainName: null }
}
