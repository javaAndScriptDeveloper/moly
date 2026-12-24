import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import type { Platform } from '../../shared/platform'
import type { AgentKind, CliCheck, CliInstallResult, MolyEvent } from '../../shared/types'
import { BoundedProcesses } from '../process/bounded-processes'
import { OutputTail } from '../process/output-tail'
import type { CliCommand } from './cli-command'
import { installOutcome } from './cli-installers'

// A vendor installer downloads a CLI of a few hundred MB; a stalled download must still end.
export const INSTALL_DEADLINE_MS = 15 * 60_000
export const INSTALL_OUTPUT_LIMIT_BYTES = 256 * 1024
// The reason is read from the last line of stderr; its tail is all that is needed.
const STDERR_LIMIT_BYTES = 16 * 1024

export interface CliInstallServiceDeps {
  platform: Platform
  installer: (agent: AgentKind) => CliCommand
  /** Re-reads one CLI on a fresh PATH; `folders` are the ones that read searched. */
  refresh: (agent: AgentKind) => Promise<{ check: CliCheck; folders: string[] }>
  emit: (event: MolyEvent) => void
}

type InstallerEnd = { code: number } | { reason: string }

interface InstallerRun {
  end: InstallerEnd
  output: string
  stderr: string
}

// Runs a vendor's installer, at most one per agent, then re-reads that CLI. Its progress and result reach
// the app only as `cli-install` events. The output can hold paths under the user's home: it goes to the
// renderer's Details only, never to a log.
export class CliInstallService {
  private readonly running = new Map<AgentKind, Promise<void>>()
  private readonly processes = new BoundedProcesses()
  private disposed = false

  constructor(private readonly deps: CliInstallServiceDeps) {}

  /** Settles once the result event is out; a call while that agent's installer runs joins it. */
  install(agent: AgentKind): Promise<void> {
    if (this.deps.platform !== 'windows')
      return Promise.reject(new Error(t('cliInstall.windowsOnly')))
    if (this.disposed) return Promise.reject(new Error(t('errors.quitting')))
    const existing = this.running.get(agent)
    if (existing) return existing
    const run = this.run(agent).finally(() => this.running.delete(agent))
    this.running.set(agent, run)
    return run
  }

  /** The vendor installer of `agent` is running. */
  installing(agent: AgentKind): boolean {
    return this.running.has(agent)
  }

  /** Settles once no installer of `agent` runs; its failure is reported to whoever started it. */
  async settled(agent: AgentKind): Promise<void> {
    await this.running.get(agent)?.catch(() => undefined)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.processes.dispose()
  }

  private async run(agent: AgentKind): Promise<void> {
    this.deps.emit({ type: 'cli-install', agent, state: 'installing' })
    const result = await this.attempt(agent).catch((error: unknown): CliInstallResult =>
      failed(messageOf(error), '', [])
    )
    if (this.disposed) throw new Error(t('errors.quitting'))
    this.deps.emit({ type: 'cli-install', agent, ...result })
  }

  private async attempt(agent: AgentKind): Promise<CliInstallResult> {
    const { end, output, stderr } = await this.runInstaller(this.deps.installer(agent))
    if (this.disposed) throw new Error(t('errors.quitting'))
    let reading: { check: CliCheck; folders: string[] }
    try {
      reading = await this.deps.refresh(agent)
    } catch (error) {
      return failed(messageOf(error), output, [])
    }
    const { check, folders } = reading
    const outcome =
      'code' in end
        ? installOutcome(agent, end.code, stderr, check.current[agent])
        : { kind: 'failed' as const, reason: end.reason }
    return outcome.kind === 'installed'
      ? { state: 'installed', version: outcome.version, output, folders }
      : failed(outcome.reason, output, folders)
  }

  private async runInstaller(cli: CliCommand): Promise<InstallerRun> {
    const output = new OutputTail(INSTALL_OUTPUT_LIMIT_BYTES)
    const stderr = new OutputTail(STDERR_LIMIT_BYTES)
    const end = await this.processes.run(cli, [], {
      deadlineMs: INSTALL_DEADLINE_MS,
      onStdout: (chunk) => output.push(chunk),
      onStderr: (chunk) => {
        output.push(chunk)
        stderr.push(chunk)
      }
    })
    switch (end.kind) {
      case 'exit':
        return { end: { code: end.code }, output: output.text(), stderr: stderr.text() }
      case 'error':
        return { end: { reason: end.message }, output: output.text(), stderr: stderr.text() }
      case 'killed':
        return {
          end: { reason: t('cliInstall.stopped') },
          output: output.text(),
          stderr: stderr.text()
        }
      case 'deadline': {
        const shown = end.stopError === null ? output.text() : `${output.text()}\n${end.stopError}`
        return { end: { reason: t('cliInstall.timedOut') }, output: shown, stderr: '' }
      }
    }
  }
}

function failed(reason: string, output: string, folders: string[]): CliInstallResult {
  return { state: 'failed', reason, output, folders }
}
