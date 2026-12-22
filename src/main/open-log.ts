import { app, shell } from 'electron'
import { win32 } from 'node:path'
import { readBundleFacts, type BrowserRefusal, type BundleFacts } from './browser-target'
import { platform } from './platform'
import { appendStartLog } from './start-log'

/** The part of Moly that asked for the open. */
export type OpenFeature =
  | 'chat-link'
  | 'preview'
  | 'folder-access'
  | 'start-error'
  | 'storage'
  | 'project-folder'
  | 'diagnostics'
  | 'skill-editor'
  | 'sign-in'

export type OpenKind = 'web-link' | 'file' | 'folder' | 'settings'

/**
 * `refused`: the default app was not trusted with the target, which went to the built-in browser instead; the
 * line names the refused app, the one the diagnosis is about.
 */
export type OpenOutcome = 'opened' | 'failed' | 'refused'

export interface OpenEntry {
  feature: OpenFeature
  kind: OpenKind
  app: string
  outcome: OpenOutcome
  refusal?: BrowserRefusal | null
}

export const UNKNOWN_APP = 'unknown'

// Bundle-id and executable-name characters only: a URL, path, query or environment value never fits.
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const FILE_MANAGER = platform === 'mac' ? 'com.apple.finder' : 'explorer.exe'

/** One start.log line. Only fixed values and a sanitised app id reach it, never the opened target. */
export function openLogLine(at: Date, entry: OpenEntry): string {
  const app = APP_ID.test(entry.app) ? entry.app : UNKNOWN_APP
  const refusal = entry.refusal ? ` refusal=${entry.refusal}` : ''
  return `${at.toISOString()} open feature=${entry.feature} kind=${entry.kind} app=${app} outcome=${entry.outcome}${refusal}`
}

export function recordOpen(entry: OpenEntry): void {
  appendStartLog(openLogLine(new Date(), entry))
}

/** The bundle id on macOS (null when the bundle could not be read), the executable's name on Windows. */
export function appIdOf(appPath: string, bundle: BundleFacts | null): string {
  if (platform === 'mac') return bundle?.id ?? UNKNOWN_APP
  return win32.basename(appPath)
}

async function handlerOf(url: string): Promise<string> {
  const { path } = await app.getApplicationInfoForProtocol(url)
  if (!path) return UNKNOWN_APP
  return appIdOf(path, platform === 'mac' ? await readBundleFacts(path) : null)
}

/**
 * Runs `open` and logs whether it opened. The app lookup runs beside the open, which never waits for it; the
 * caller does, so the line is written before it moves on (a start error quits right after).
 */
export async function loggedOpen<T>(
  what: { feature: OpenFeature; kind: OpenKind; app: string | Promise<string> },
  open: () => Promise<T>,
  outcome: (result: T) => OpenOutcome = () => 'opened'
): Promise<T> {
  // Settled here, so a lookup that fails while the open is still running is never an unhandled rejection.
  const app = Promise.resolve(what.app).catch(() => UNKNOWN_APP)
  try {
    const result = await open()
    recordOpen({ ...what, app: await app, outcome: outcome(result) })
    return result
  } catch (error) {
    recordOpen({ ...what, app: await app, outcome: 'failed' })
    throw error
  }
}

export function openExternalLogged(
  feature: OpenFeature,
  kind: OpenKind,
  url: string
): Promise<void> {
  return loggedOpen({ feature, kind, app: handlerOf(url) }, () => shell.openExternal(url))
}

/** Resolves to Electron's error text, empty when the folder opened. */
export function openFolderLogged(feature: OpenFeature, path: string): Promise<string> {
  return loggedOpen(
    { feature, kind: 'folder', app: FILE_MANAGER },
    () => shell.openPath(path),
    (problem) => (problem ? 'failed' : 'opened')
  )
}

/** Electron reports no outcome for a reveal, so it is logged as opened. */
export function showFileLogged(feature: OpenFeature, path: string): void {
  shell.showItemInFolder(path)
  recordOpen({ feature, kind: 'file', app: FILE_MANAGER, outcome: 'opened' })
}
