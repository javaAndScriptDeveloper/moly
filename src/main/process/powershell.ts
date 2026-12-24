import { win32 } from 'node:path'

/** The first lines of a script whose output is read: any error ends it, and the output is UTF-8. */
export const READ_PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)'
]

/** Windows PowerShell by absolute path, so no PATH entry or shim stands in for it. */
export function powershellCommand(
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
