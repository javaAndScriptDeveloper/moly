import { posix } from 'node:path'
import { isWithin } from '../shared/path-rules'
import type { Platform } from '../shared/platform'
import { runFile } from './process/spawn'

export type BrowserRefusal = 'not-an-app' | 'unreadable' | 'moly' | 'dev-build' | 'no-web-links'

/** What an app bundle's Info.plist declares. */
export interface BundleFacts {
  id: string
  urlSchemes: readonly string[]
}

const MOLY_BUNDLE_ID = 'dev.molylab.app'
const PLUTIL = '/usr/bin/plutil'
const PLUTIL_TIMEOUT_MS = 2_000
// What plutil prints when the plist has no such key.
const MISSING_KEY = 'No value at that key path'

/**
 * Why `target`, the system's default https app, must not be handed a file link, or null when it is a real
 * browser. `molyExecPath` is the running Moly's executable; `devFolders` are where development builds live
 * (worktrees, project folders). A bundle that could not be read is refused as unreadable: this check fails
 * closed. Windows has no bundle, so only the path rules apply there.
 */
export function browserTargetRefusal(
  platform: Platform,
  target: string,
  bundle: BundleFacts | null,
  molyExecPath: string,
  devFolders: readonly string[]
): BrowserRefusal | null {
  // APFS ignores case by default, so the path rules ignore it on both systems.
  const app = target.toLowerCase()
  const within = (folder: string): boolean => isWithin(app, folder.toLowerCase(), platform)
  if (!app.endsWith(platform === 'mac' ? '.app' : '.exe')) return 'not-an-app'
  if (platform === 'mac' && bundle === null) return 'unreadable'
  if (isWithin(molyExecPath.toLowerCase(), app, platform) || bundle?.id === MOLY_BUNDLE_ID)
    return 'moly'
  if (app.split(/[\\/]/).includes('node_modules') || devFolders.some(within)) return 'dev-build'
  if (platform === 'mac' && !bundle?.urlSchemes.some((scheme) => /^https?$/i.test(scheme)))
    return 'no-web-links'
  return null
}

/** Reads the bundle id and URL schemes through plutil, which handles every plist format; null when unreadable. */
export async function readBundleFacts(appPath: string): Promise<BundleFacts | null> {
  const plist = posix.join(appPath, 'Contents', 'Info.plist')
  const extract = (key: string, format: 'raw' | 'json'): Promise<string> =>
    runFile(PLUTIL, ['-extract', key, format, '-o', '-', plist], {
      timeout: PLUTIL_TIMEOUT_MS
    }).then(({ stdout }) => stdout)
  const [id, types] = await Promise.allSettled([
    extract('CFBundleIdentifier', 'raw'),
    extract('CFBundleURLTypes', 'json').then((json): unknown => JSON.parse(json))
  ])
  // A failed run (timeout, unreadable file, bad JSON) leaves the bundle unknown; only a bundle that lacks
  // URL types declares no schemes.
  for (const read of [id, types]) {
    if (read.status === 'rejected' && !isMissingKey(read.reason)) {
      console.warn("Could not read the default https app's Info.plist", read.reason)
      return null
    }
  }
  if (id.status === 'rejected' || id.value.trim() === '') return null
  return {
    id: id.value.trim(),
    urlSchemes: types.status === 'fulfilled' ? schemesOf(types.value) : []
  }
}

function isMissingKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'stderr' in error &&
    String(error.stderr).includes(MISSING_KEY)
  )
}

function schemesOf(types: unknown): string[] {
  if (!Array.isArray(types)) return []
  return types.flatMap((type: unknown) => {
    const schemes: unknown =
      typeof type === 'object' && type !== null && 'CFBundleURLSchemes' in type
        ? type.CFBundleURLSchemes
        : null
    return Array.isArray(schemes)
      ? schemes.filter((scheme): scheme is string => typeof scheme === 'string')
      : []
  })
}
