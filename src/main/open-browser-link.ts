import { app } from 'electron'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { browserTargetRefusal, readBundleFacts, type BrowserRefusal } from './browser-target'
import {
  BUILT_IN_BROWSER,
  browserFileCommand,
  builtInBrowserCommand,
  findEdgeExe,
  runOpenCommand
} from './desktop-open'
import {
  appIdOf,
  openExternalLogged,
  recordOpen,
  UNKNOWN_APP,
  type OpenFeature,
  type OpenOutcome
} from './open-log'
import { paths } from './paths'
import { platform } from './platform'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isBrowserUrl, isFileUrl } from '../shared/web-url'
import { hasCode } from './errno'
import { t } from '../renderer/src/strings/t'

// Link files make a browser follow the address inside them rather than show them.
const LINK_FILE = /\.(?:webloc|fileloc|inetloc|url|desktop)$/i

type OpenBrowserLink = (
  url: string,
  feature: OpenFeature,
  projectFolders?: readonly string[]
) => Promise<string | null>

/**
 * An opener that names each refused app in a notice once. The returned function resolves to a line for the
 * user when a file link went to the built-in browser because the default https app is not a real browser;
 * null otherwise. `projectFolders` hold development builds that must never get a link.
 */
export function browserLinkOpener(): OpenBrowserLink {
  const noticedApps = new Set<string>()
  return (url, feature, projectFolders = []) => openLink(url, feature, projectFolders, noticedApps)
}

/** The opener for this run of Moly. */
export const openBrowserLink = browserLinkOpener()

async function openLink(
  url: string,
  feature: OpenFeature,
  projectFolders: readonly string[],
  noticedApps: Set<string>
): Promise<string | null> {
  if (!isBrowserUrl(url)) {
    recordOpen({ feature, kind: 'web-link', app: UNKNOWN_APP, outcome: 'failed' })
    throw new Error(t('chat.openLinkFailed'))
  }
  if (!isFileUrl(url)) {
    try {
      await openExternalLogged(feature, 'web-link', url)
    } catch (error) {
      throw new Error(t('chat.openLinkFailed'), { cause: error })
    }
    return null
  }
  let appId = UNKNOWN_APP
  let refusal: BrowserRefusal | null = null
  let outcome: OpenOutcome = 'failed'
  try {
    const path = fileURLToPath(url)
    let info
    try {
      info = await stat(path)
    } catch (error) {
      if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) {
        throw new Error(t('chat.fileLinkMissing'), { cause: error })
      }
      throw new Error(t('chat.openLinkFailed'), { cause: error })
    }
    if (!info.isFile() || LINK_FILE.test(path)) throw new Error(t('chat.openLinkFailed'))
    const target = pathToFileURL(path).href + new URL(url).hash
    try {
      const browser = await app.getApplicationInfoForProtocol('https://example.com')
      if (!browser.path) throw new Error(t('chat.openLinkFailed'))
      const bundle = platform === 'mac' ? await readBundleFacts(browser.path) : null
      appId = appIdOf(browser.path, bundle)
      refusal = browserTargetRefusal(platform, browser.path, bundle, process.execPath, [
        paths.worktreeRoot(),
        ...projectFolders
      ])
      if (refusal === null) {
        await runOpenCommand(browserFileCommand(platform, browser.path, target))
        outcome = 'opened'
        return null
      }
      console.warn(`The default https app was refused for a file link (${refusal})`)
      // Never the file's own handler: a .command or .sh file would run.
      const fallback = builtInBrowserCommand(
        platform,
        target,
        platform === 'windows' ? await findEdgeExe(process.env) : null
      )
      if (fallback === null) throw new Error(t('chat.openLinkFailed'))
      await runOpenCommand(fallback)
      outcome = 'refused'
      if (noticedApps.has(browser.path)) return null
      noticedApps.add(browser.path)
      return t(
        refusal === 'unreadable'
          ? 'chat.openedUncheckedInBuiltInBrowser'
          : 'chat.openedInBuiltInBrowser',
        {
          app: browser.name || appName(browser.path),
          browser: BUILT_IN_BROWSER[platform]
        }
      )
    } catch (error) {
      throw new Error(t('chat.openLinkFailed'), { cause: error })
    }
  } finally {
    recordOpen({ feature, kind: 'file', app: appId, outcome, refusal })
  }
}

function appName(appPath: string): string {
  const path = platform === 'mac' ? posix : win32
  return path.parse(appPath).name
}
