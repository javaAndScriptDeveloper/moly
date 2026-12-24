import { t } from '../../renderer/src/strings/t'
import type { AgentKind, CliCheck, MolyEvent } from '../../shared/types'
import { cliFolders } from '../agents/adapters'
import { cliCheckState, readCliVersions, readOneCli, type OneCliReading } from '../agents/cli-check'
import { rememberAgentProcess, forgetAgentProcess } from '../agents/agent-processes'
import { ProcessGroupTerminationError } from '../agents/process-group'
import type { StateStore } from '../store'
import { runSelfCheck, type SelfCheckDeps } from './run'

export interface CliCheckServiceDeps {
  store: StateStore
  pathValue: () => Promise<string>
  freshPathValue: () => Promise<string>
  nodeRunner: string
  emit: (event: MolyEvent) => void
  molylabMcp?: SelfCheckDeps['molylabMcp']
}

// The app's one CLI check: the installed versions against cliVerified, and the self-check that
// updates cliVerified. A run in progress is shared, never started twice: each one starts adapters.
export class CliCheckService {
  private readonly abort = new AbortController()
  private latest: Promise<CliCheck> | null = null
  private running: Promise<CliCheck> | null = null
  // Readings refreshed while a self-check runs; its final check, read on the earlier PATH, takes them in.
  private readonly refreshedDuringRun = new Map<AgentKind, OneCliReading>()

  constructor(private readonly deps: CliCheckServiceDeps) {}

  get(): Promise<CliCheck> {
    return this.latest ?? this.remember(this.read())
  }

  /** A self-check is running: it starts both CLIs, so neither may be replaced. */
  isRunning(): boolean {
    return this.running !== null
  }

  /** Settles once no self-check runs; its failure is reported to whoever started it. */
  async settled(): Promise<void> {
    await this.running?.catch(() => undefined)
  }

  // Re-reads one CLI on a PATH read just now, e.g. after it was installed; starts no sessions.
  // `folders` are the ones that read searched.
  async refresh(kind: AgentKind): Promise<{ check: CliCheck; folders: string[] }> {
    const pathValue = await this.deps.freshPathValue()
    const reading = await readOneCli(kind, pathValue)
    if (this.running) this.refreshedDuringRun.set(kind, reading)
    // Chained on the cache synchronously, so concurrent refreshes of different CLIs all land.
    const check = await this.remember(
      this.get().then((base) => withReading(forVersion(base, kind, reading), kind, reading))
    )
    this.deps.emit({ type: 'cli-check', check })
    return { check, folders: cliFolders(pathValue) }
  }

  run(): Promise<CliCheck> {
    if (this.abort.signal.aborted) return Promise.reject(this.abort.signal.reason)
    this.running ??= this.deps
      .pathValue()
      .then((pathValue) =>
        runSelfCheck({
          pathValue,
          nodeRunner: this.deps.nodeRunner,
          onRecord: (record) => rememberAgentProcess(this.deps.store, record),
          onStopped: (record) => forgetAgentProcess(this.deps.store, record),
          signal: this.abort.signal,
          state: () => this.deps.store.get(),
          record: (versions) => {
            this.deps.store.update((draft) => {
              draft.cliVerified = { claude: versions.claude, codex: versions.codex }
            })
          },
          emit: (event) => this.emit(event),
          molylabMcp: this.deps.molylabMcp
        })
      )
      .finally(() => {
        this.running = null
        this.refreshedDuringRun.clear()
      })
    return this.running
  }

  async cancel(): Promise<void> {
    this.abort.abort(new Error(t('errors.quitting')))
    await this.running?.catch((error: unknown) => {
      if (error instanceof ProcessGroupTerminationError) throw error
    })
  }

  private remember(check: Promise<CliCheck>): Promise<CliCheck> {
    const latest = check.catch((error: unknown) => {
      if (this.latest === latest) this.latest = null
      throw error
    })
    this.latest = latest
    return latest
  }

  private async read(): Promise<CliCheck> {
    const { current, readErrors } = await readCliVersions(await this.deps.pathValue())
    const verified = this.deps.store.get().cliVerified
    return {
      current,
      readErrors,
      verified,
      state: cliCheckState(current, verified, readErrors),
      results: []
    }
  }

  private emit(event: MolyEvent): void {
    if (event.type === 'cli-check') {
      let check = event.check
      for (const [kind, reading] of this.refreshedDuringRun)
        check = withReading(check, kind, reading)
      this.latest = Promise.resolve(check)
      this.deps.emit({ type: 'cli-check', check })
    } else {
      this.deps.emit(event)
    }
  }
}

// A running or failed self-check keeps its state: reading a version proves nothing a check found.
function withReading(base: CliCheck, kind: AgentKind, reading: OneCliReading): CliCheck {
  const current = { ...base.current, [kind]: reading.version }
  const readErrors = { ...base.readErrors, [kind]: reading.error }
  const kept = base.state === 'running' || base.results.some(({ ok }) => !ok)
  return {
    ...base,
    current,
    readErrors,
    state: kept ? base.state : cliCheckState(current, base.verified, readErrors)
  }
}

// What an ended self-check found on another version says nothing about this one.
function forVersion(base: CliCheck, kind: AgentKind, reading: OneCliReading): CliCheck {
  return base.state === 'running' || reading.version === base.current[kind]
    ? base
    : { ...base, results: [] }
}
