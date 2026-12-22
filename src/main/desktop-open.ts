import { once } from 'node:events'
import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import type { Platform } from '../shared/platform'
import { runFile, spawnWindowed } from './process/spawn'

const OPEN = '/usr/bin/open'
const OPEN_TIMEOUT_MS = 10_000

/** `wait`: run to its exit within a timeout (macOS `open`); otherwise done once the program has started. */
export interface OpenCommand {
  file: string
  args: string[]
  wait: boolean
}

// On Windows the started program may itself become the browser, so it is started directly and never awaited.
export function browserFileCommand(
  platform: Platform,
  browserPath: string,
  url: string
): OpenCommand {
  return platform === 'mac'
    ? { file: OPEN, args: ['-a', browserPath, url], wait: true }
    : { file: browserPath, args: [url], wait: false }
}

const SAFARI_BUNDLE_ID = 'com.apple.Safari'

/** The browser that ships with the system, by name, for a link the default https app must not get. */
export const BUILT_IN_BROWSER: Record<Platform, string> = {
  mac: 'Safari',
  windows: 'Microsoft Edge'
}

/** Opens `url` in the system's own browser; on Windows null when msedge.exe was not found. */
export function builtInBrowserCommand(
  platform: Platform,
  url: string,
  edgeExe: string | null
): OpenCommand | null {
  if (platform === 'mac') return { file: OPEN, args: ['-b', SAFARI_BUNDLE_ID, url], wait: true }
  return edgeExe === null ? null : { file: edgeExe, args: [url], wait: false }
}

/** msedge.exe in its machine-wide install folders, then the per-user one. */
export async function findEdgeExe(env: NodeJS.ProcessEnv): Promise<string | null> {
  const folders = [env['PROGRAMFILES(X86)'], env['PROGRAMFILES'], env['LOCALAPPDATA']].filter(
    (folder): folder is string => !!folder && win32.isAbsolute(folder)
  )
  for (const folder of folders) {
    const exe = win32.join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    if (await isFile(exe)) return exe
  }
  return null
}

/** The editor editorCommand starts, as the open log names it. */
export function editorAppId(platform: Platform): string {
  return platform === 'mac' ? 'com.microsoft.VSCode' : 'Code.exe'
}

/** null when Windows has no Code.exe; `codeExe` is not used on macOS. */
export function editorCommand(
  platform: Platform,
  target: string,
  codeExe: string | null
): OpenCommand | null {
  if (platform === 'mac')
    return { file: OPEN, args: ['-a', 'Visual Studio Code', target], wait: true }
  return codeExe === null ? null : { file: codeExe, args: [target], wait: false }
}

interface CodeExeCandidate {
  exe: string
  marker?: string
}

/**
 * Where Code.exe may be, in order: beside every absolute PATH entry named `bin` that holds `code.cmd`, then the
 * user and machine install folders. `code.cmd` only marks the install folder; it is never run.
 */
export function codeExeCandidates(env: NodeJS.ProcessEnv): CodeExeCandidate[] {
  const fromPath = (env['PATH'] ?? '')
    .split(win32.delimiter)
    .filter((entry) => win32.isAbsolute(entry) && win32.basename(entry).toLowerCase() === 'bin')
    .map((entry) => ({
      exe: win32.join(entry, '..', 'Code.exe'),
      marker: win32.join(entry, 'code.cmd')
    }))
  const installed = [
    env['LOCALAPPDATA'] && win32.join(env['LOCALAPPDATA'], 'Programs'),
    env['PROGRAMFILES']
  ]
    .filter((folder): folder is string => !!folder && win32.isAbsolute(folder))
    .map((folder) => ({ exe: win32.join(folder, 'Microsoft VS Code', 'Code.exe') }))
  return [...fromPath, ...installed]
}

export async function findCodeExe(
  env: NodeJS.ProcessEnv,
  isFile: (path: string) => Promise<boolean>
): Promise<string | null> {
  for (const { exe, marker } of codeExeCandidates(env)) {
    if ((await isFile(exe)) && (marker === undefined || (await isFile(marker)))) return exe
  }
  return null
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Rejects when the program could not start, or, for a `wait` command, on a failed exit or the timeout. `env`
 * reaches the program, so an editor started here sees the same PATH as Moly's agents.
 */
export async function runOpenCommand(command: OpenCommand, env?: NodeJS.ProcessEnv): Promise<void> {
  if (command.wait) {
    await runFile(command.file, command.args, { timeout: OPEN_TIMEOUT_MS, env })
    return
  }
  // The started program outlives Moly: nothing waits for it, times it out or stops it at quit.
  const child = spawnWindowed(command.file, command.args, { stdio: 'ignore', env })
  try {
    await once(child, 'spawn')
  } finally {
    child.unref()
  }
  child.on('error', (error) => console.error(`${command.file} reported an error`, error))
}
