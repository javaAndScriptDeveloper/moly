import { win32 } from 'node:path'
import { z } from 'zod'
import { t } from '../../renderer/src/strings/t'
import { runFile, runFileSync } from './spawn'
import { splitLines } from '../../shared/lines'
import type { ProcessIdentity } from '../../shared/types'

export interface ProcessRow {
  pid: number
  parentPid: number
  /** Unix ms, as Windows reports the process's creation time. */
  startedAt: number
  /** null for processes Windows will not describe. */
  commandLine: string | null
}

export interface ProcessTable {
  rows: ReadonlyMap<number, ProcessRow>
  /** Keyed by parent pid. */
  children: ReadonlyMap<number, readonly ProcessRow[]>
}

export class ProcessTableError extends Error {}

// The script computes the start time as Unix ms itself: how ConvertTo-Json writes a date differs between
// PowerShell 5.1 and 7, a number has one form. Idle and System have no CreationDate and print c = null; any
// other start time that will not convert stops the script, so the read fails instead of losing the row.
export const PROCESS_TABLE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine,CreationDate | ForEach-Object {',
  '  $c = $null',
  '  if ($_.CreationDate) { $c = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }',
  '  [pscustomobject]@{ p = $_.ProcessId; pp = $_.ParentProcessId; c = $c; l = $_.CommandLine }',
  '}',
  'ConvertTo-Json -InputObject @($rows) -Compress'
].join('\n')

const TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

/** Windows PowerShell by absolute path, so no PATH entry or shim stands in for it. */
function powershellCommand(
  env: NodeJS.ProcessEnv,
  script: string
): { command: string; args: string[] } {
  const systemRoot = env['SystemRoot'] || 'C:\\Windows'
  return {
    command: win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')
    ]
  }
}

export function processTableCommand(env: NodeJS.ProcessEnv): { command: string; args: string[] } {
  return powershellCommand(env, PROCESS_TABLE_SCRIPT)
}

const pid = z.number().int().nonnegative()
const row = z.object({
  p: pid,
  pp: pid,
  // A positive integer, as the store keeps it: any other start time fails the whole read, not one row.
  c: z.union([
    z.number().int().positive(),
    z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number),
    z.null()
  ]),
  l: z.string().nullable()
})
const rows = z.array(row)

function unreadable(cause?: Error): ProcessTableError {
  return new ProcessTableError(t('errors.processTableUnreadable'), cause && { cause })
}

/**
 * Throws ProcessTableError on anything but a whole table that lists `ownPid`. The error never carries the
 * output (not even as its cause: JSON.parse quotes the input), because command lines can hold secrets.
 */
export function parseProcessTable(output: string, ownPid: number): ProcessTable {
  let json: unknown
  try {
    json = JSON.parse(output.replace(/^\uFEFF/, '').trim())
  } catch {
    throw unreadable()
  }
  // PowerShell 5.1 unwraps a one-element pipeline into a lone object.
  const parsed = rows.safeParse(Array.isArray(json) ? json : [json])
  if (!parsed.success) throw unreadable()
  const table = new Map<number, ProcessRow>()
  const children = new Map<number, ProcessRow[]>()
  for (const { p, pp, c, l } of parsed.data) {
    if (c === null) continue
    const entry = { pid: p, parentPid: pp, startedAt: c, commandLine: l }
    table.set(p, entry)
    const siblings = children.get(pp)
    if (siblings) siblings.push(entry)
    else children.set(pp, [entry])
  }
  if (!table.has(ownPid)) throw unreadable()
  return { rows: table, children }
}

export function identityIn(table: ProcessTable, pid: number): ProcessIdentity | null {
  const entry = table.rows.get(pid)
  return entry ? { pid, startedAt: entry.startedAt } : null
}

export interface ReadDeps {
  run: (
    command: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number }
  ) => Promise<{ stdout: string }>
  env: NodeJS.ProcessEnv
  ownPid: number
}

const systemDeps: ReadDeps = { run: runFile, env: process.env, ownPid: process.pid }

// Node's run error holds stdout and stderr, and stdout is the (partial) table; only the first line of its
// message and its exit fields are kept.
function runFailure(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  const { code, signal, killed } = error as Error & Record<string, unknown>
  return Object.assign(new Error(splitLines(error.message)[0]), { code, signal, killed })
}

async function read(deps: ReadDeps): Promise<ProcessTable> {
  const { command, args } = processTableCommand(deps.env)
  const stdout = await deps
    .run(command, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES })
    .then(
      (result) => result.stdout,
      (error: unknown) => {
        throw unreadable(runFailure(error))
      }
    )
  return parseProcessTable(stdout, deps.ownPid)
}

const inFlight = new WeakMap<ReadDeps, Promise<ProcessTable>>()

/** Windows only. Overlapping calls with the same deps share one read; a settled read is never reused. */
export function readProcessTable(deps: ReadDeps = systemDeps): Promise<ProcessTable> {
  const shared = inFlight.get(deps)
  if (shared) return shared
  const reading = read(deps).finally(() => inFlight.delete(deps))
  inFlight.set(deps, reading)
  return reading
}

/**
 * When Windows created the process with this pid, as Unix ms; null when none runs. Windows only, and it
 * blocks: only for checks that cannot wait.
 */
export function processStartedAtSync(
  pid: number,
  env: NodeJS.ProcessEnv = process.env
): number | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  const { command, args } = powershellCommand(
    env,
    [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'`,
      'if ($p -and $p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }'
    ].join('\n')
  )
  let output: string
  try {
    output = runFileSync(command, args, { timeout: TIMEOUT_MS }).trim()
  } catch (error) {
    throw unreadable(runFailure(error))
  }
  if (output === '') return null
  if (!/^[1-9]\d*$/.test(output)) throw unreadable()
  return Number(output)
}
