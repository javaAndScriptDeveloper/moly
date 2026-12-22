import {
  type RequestError,
  client,
  methods,
  ndJsonStream,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type NewSessionRequest,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type CreateElicitationRequest,
  type CreateElicitationResponse
} from '@agentclientprotocol/sdk'
import type { ForkSessionResponse } from '@agentclientprotocol/sdk/unstable'
import { spawnProcess, type ChildProcessByStdio } from '../process/spawn'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { assertTaskFolder } from '../git'
import { withDeadline } from '../deadline'
import { Readable, Writable } from 'node:stream'
import { promptBlocks, joinPromptParts, type PromptPart } from './prompt-images'
import type { AgentKind, AgentProcess, PromptImage } from '../../shared/types'
import { t } from '../../renderer/src/strings/t'
import { withStartTime } from './agent-processes'
import { AGENT_GROUP_MARKER, loadProcessSnapshot } from './process-snapshot'
import { selectSessionProcesses, withRecorded } from './session-processes'
import { platform } from '../platform'
import { adapterCommand } from './adapters'
import { stopProcessTree } from '../process/stop-tree'
import { endAgentProcesses } from './end-agent-processes'
import { airMeta, parseAirEnvelope, type AirMethods, type UpdateEnvelope } from './air'
import { airMessages, AIR_NOTIFICATION } from './air-stream'
import type { ForkMeta } from './fork-point'
import {
  failureError,
  failureReply,
  replayedFailureAsReply,
  sessionFailureOf
} from './session-failure'

// claude-agent-acp sends the replay-end marker before its load response, so a marker still
// missing this long after the response never comes.
const REPLAY_END_TIMEOUT_MS = 10_000
// Enough for Grok's refusal: the reason, an example profile and the closing error line.
const STDERR_TAIL_CHARS = 2_000
// A process that leaves the group and loses its parent within one interval is tied to the session only by its
// marker; one that also scrubbed the marker in that time is not seen.
const OUTSIDE_SCAN_MS = 15_000

export type AcpMeta = {
  claudeCode?: { options?: object; emitRawSDKMessages?: { type: 'rate_limit_event' }[] }
  jetbrains?: ForkMeta['jetbrains']
}

// The SDK's stable types leave out client system prompts, which both adapters accept.
type SystemPromptRequest = NewSessionRequest & {
  systemPrompt?: { mode: 'append'; content: { type: 'text'; text: string }[] }
}

export interface StartOptions {
  /**
   * Persists the record; called again, same pid and token, on Windows with its start time added and on macOS
   * whenever processes that left its group are found. Calls never overlap.
   */
  onRecord?: (record: AgentProcess) => Promise<void>
  onStopped?: (record: AgentProcess) => Promise<void>
  kind: AgentKind
  cwd: string
  pathValue: string
  nodeRunner: string
  baseEnv?: NodeJS.ProcessEnv
  onQuestion?: (
    request: CreateElicitationRequest,
    signal: AbortSignal
  ) => Promise<CreateElicitationResponse>
  onPermission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>
}

type AcpSessionEvents = { update: [UpdateEnvelope]; exit: [code: number | null, reason: Error] }
type AdapterProcess = ChildProcessByStdio<Writable, Readable, Readable | null>

// The adapter process and its ACP connection live and die together: when either ends, the other
// is torn down, and requests cut off by that reject with the process's exit reason.
export class AcpSession extends EventEmitter<AcpSessionEvents> {
  private readonly connection: ClientConnection
  private readonly exitReason: Promise<Error>
  private terminated: Promise<void>
  private terminationFailed = false
  private outsideScan: NodeJS.Timeout | undefined
  // Scans run one after another, and a stop waits for the last one, so saves of the record stay in order.
  private scanned: Promise<void> = Promise.resolve()
  private scanFailing = false
  private sessionId: string | null = null
  private initialized: InitializeResponse | null = null
  private rulesInPrompts: string | null = null
  private stderrTail = ''
  // Only Claude replays failures; any other update passes unchanged.
  private replaying = false

  // Spawned detached, so it is also the id of the process group the agent's commands run in.
  get pid(): number | undefined {
    return this.child.pid
  }

  get initializeResponse(): InitializeResponse | null {
    return this.initialized
  }

  // The stable SDK types leave session/fork out, so its capability is read untyped.
  get canFork(): boolean {
    const capabilities: object = this.initialized?.agentCapabilities?.sessionCapabilities ?? {}
    return 'fork' in capabilities && Boolean(capabilities.fork)
  }

  private constructor(
    private readonly child: AdapterProcess,
    private readonly kind: AgentKind,
    private readonly cwd: string,
    onPermission: StartOptions['onPermission'],
    onQuestion: StartOptions['onQuestion'],
    private processRecord: AgentProcess | null,
    private readonly onRecord: StartOptions['onRecord'],
    private readonly onStopped: StartOptions['onStopped']
  ) {
    super()
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin),
      // stdout has no encoding set, so it yields Buffers
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
    )
    this.connection = client({ name: 'moly-lab' })
      .onRequest(
        methods.client.elicitation.create,
        ({ params, signal }) =>
          onQuestion?.(params, signal) ?? Promise.resolve({ action: 'cancel' as const })
      )
      .onRequest(methods.client.session.requestPermission, ({ params }) => onPermission(params))
      .onNotification(methods.client.session.update, ({ params }) => {
        this.emit('update', this.replaying ? replayedFailureAsReply(params) : params)
      })
      .onNotification(AIR_NOTIFICATION, parseAirEnvelope, ({ params }) => {
        this.emit('update', params)
      })
      .connect({ writable: stream.writable, readable: stream.readable.pipeThrough(airMessages()) })
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk)
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS)
    })
    this.exitReason = new Promise((resolve) => {
      const exited = (code: number | null, signal: NodeJS.Signals | null): void => {
        const reason = new Error(this.exitMessage(code, signal))
        this.connection.close(reason)
        resolve(reason)
        this.emit('exit', code, reason)
      }
      child.once('exit', (code, signal) => {
        // Grok writes why it refused to start just before it exits, so that is read to the end.
        // Before initialize it has started no command that could hold the stream open.
        const stderr = child.stderr
        if (stderr && !this.initialized && !stderr.closed)
          stderr.once('close', () => exited(code, signal))
        else exited(code, signal)
      })
      child.on('error', (error) => {
        this.connection.close(error)
        resolve(error)
      })
    })
    if (platform === 'mac' && processRecord)
      this.outsideScan = setInterval(() => {
        this.scanned = this.scanned
          .then(() => this.recordOutside())
          .catch((error: unknown) => {
            console.warn('Scanning the processes of an agent session failed', error)
          })
      }, OUTSIDE_SCAN_MS).unref()
    // The whole group, even after the adapter exits, so CLIs it started do not outlive it.
    this.terminated = this.connection.closed.then(() => this.terminate())
    this.watchTermination()
  }

  // Resolves once the process runs, before it answers anything, so a caller can dispose an
  // adapter that is still starting; initialize() completes the start.
  static async spawn(opts: StartOptions): Promise<AcpSession> {
    assertTaskFolder(opts.cwd)
    const { command, args, env } = await adapterCommand(
      opts.kind,
      opts.pathValue,
      opts.nodeRunner,
      opts.baseEnv
    )
    const token = randomUUID()
    const options = { cwd: opts.cwd, env: { ...env, [AGENT_GROUP_MARKER]: token }, detached: true }
    // Grok is the CLI itself and says on stderr why it refused to start.
    const child: AdapterProcess =
      opts.kind === 'grok'
        ? spawnProcess(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawnProcess(command, args, { ...options, stdio: ['pipe', 'pipe', 'inherit'] })
    const record = child.pid === undefined ? null : { pid: child.pid, token }
    const session = new AcpSession(
      child,
      opts.kind,
      opts.cwd,
      opts.onPermission,
      opts.onQuestion,
      record,
      opts.onRecord,
      opts.onStopped
    )
    try {
      if (record) {
        // Remembered before the slow start-time read, so a crash during it still leaves the agent to sweep.
        await opts.onRecord?.(record)
        const timed = await withStartTime(record, platform)
        // Once exited, the record may be forgotten already and must not come back.
        if (timed !== record && child.exitCode === null && child.signalCode === null) {
          session.processRecord = timed
          await opts.onRecord?.(timed)
        }
      }
      return session
    } catch (error) {
      await session.dispose()
      throw error
    }
  }

  async initialize(): Promise<void> {
    this.initialized = await this.withExitReason(
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: 1,
        clientCapabilities: {
          elicitation: { form: {} },
          session: { notices: {} },
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          _meta: {
            // codex-acp gives an AIR client shell output only as these chunks; with it,
            // claude-agent-acp sends Bash output the same way.
            terminal_output_delta: true,
            jetbrains: {
              air: {
                version: 1,
                capabilities: [
                  'asyncTasks',
                  'nativeSubagentSessions',
                  'loadReplayEnd',
                  // Makes adapters report the concrete model and effort instead of a Default entry.
                  'recommendedValue',
                  // Makes claude-agent-acp report provider retries. Codex would stop sending its
                  // error text as chunks, so only Claude gets it.
                  ...(this.kind === 'claude' ? ['sessionFailure'] : [])
                ]
              }
            }
          }
        }
      })
    )
  }

  async newSession(
    meta?: AcpMeta,
    mcpServers: McpServer[] = [],
    systemPrompt?: string
  ): Promise<{ sessionId: string; configOptions: SessionConfigOption[] }> {
    const response = await this.withExitReason(
      this.connection.agent.request(
        methods.agent.session.new,
        this.sessionParams(meta, mcpServers, systemPrompt)
      )
    )
    this.sessionId = response.sessionId
    return {
      sessionId: response.sessionId,
      configOptions: response.configOptions ?? []
    }
  }

  async loadSession(
    sessionId: string,
    meta?: AcpMeta,
    mcpServers: McpServer[] = [],
    systemPrompt?: string
  ): Promise<{ configOptions: SessionConfigOption[] }> {
    let onUpdate: ((envelope: UpdateEnvelope) => void) | undefined
    let onAbort: (() => void) | undefined
    const replayed =
      this.kind === 'claude'
        ? new Promise<void>((resolve) => {
            onUpdate = (envelope) => {
              if (
                envelope.sessionId === sessionId &&
                envelope.update.sessionUpdate === 'session_info_update' &&
                airMeta(envelope.update._meta)?.loadReplayEnd === true
              )
                resolve()
            }
            this.on('update', onUpdate)
          })
        : null
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(this.connection.signal.reason)
      this.connection.signal.addEventListener('abort', onAbort, { once: true })
      if (this.connection.signal.aborted) onAbort()
    })
    this.replaying = true
    try {
      const response = await this.withExitReason(
        Promise.race([
          this.connection.agent.request(methods.agent.session.load, {
            sessionId,
            ...this.sessionParams(meta, mcpServers, systemPrompt)
          }),
          aborted
        ])
      )
      if (replayed) {
        await this.withExitReason(
          withDeadline(
            Promise.race([replayed, aborted]),
            REPLAY_END_TIMEOUT_MS,
            t('errors.replayEndTimeout', { agent: this.kind })
          )
        )
      }
      this.sessionId = sessionId
      return { configOptions: response.configOptions ?? [] }
    } finally {
      this.replaying = false
      if (onUpdate) this.off('update', onUpdate)
      if (onAbort) this.connection.signal.removeEventListener('abort', onAbort)
    }
  }

  // The new session starts running, as after session/new: no load follows.
  async forkSession(
    sourceSessionId: string,
    meta: AcpMeta,
    mcpServers: McpServer[],
    systemPrompt: string
  ): Promise<{ sessionId: string; configOptions: SessionConfigOption[] }> {
    const response = await this.withExitReason(
      this.connection.agent.request<ForkSessionResponse>('session/fork', {
        sessionId: sourceSessionId,
        ...this.sessionParams(meta, mcpServers, systemPrompt)
      })
    )
    this.sessionId = response.sessionId
    return { sessionId: response.sessionId, configOptions: response.configOptions ?? [] }
  }

  ext<M extends keyof AirMethods>(method: M, params: AirMethods[M]): Promise<unknown> {
    return this.withExitReason(this.connection.agent.request(method, params))
  }

  async prompt(
    text: string | PromptPart[],
    images: PromptImage[] = []
  ): Promise<{ stopReason: string; usage?: unknown; tokenUsage?: unknown }> {
    const response = await this.withExitReason(
      this.connection.agent.request(methods.agent.session.prompt, {
        sessionId: this.activeSessionId(),
        prompt: promptBlocks(
          joinPromptParts([
            ...(this.rulesInPrompts ? [{ text: this.rulesInPrompts, images: false }] : []),
            ...[text].flat()
          ]),
          images
        )
      })
    )
    // With typed failures Claude ends a failed turn with end_turn and names the failure in _meta.
    const failure = sessionFailureOf(response._meta)
    if (failure?.severity === 'error') {
      const reply = failureReply(this.activeSessionId(), failure)
      if (reply) this.emit('update', reply)
      throw failureError(failure)
    }
    // Claude and Codex report token usage at the top level of the response; Grok keeps its own in _meta.
    return {
      stopReason: response.stopReason,
      usage: response._meta?.usage,
      tokenUsage: 'usage' in response ? response.usage : undefined
    }
  }

  async cancel(): Promise<void> {
    await this.withExitReason(
      this.connection.agent.notify(methods.agent.session.cancel, {
        sessionId: this.activeSessionId()
      })
    )
  }

  async setMode(modeId: string): Promise<void> {
    await this.withExitReason(
      this.connection.agent.request(methods.agent.session.setMode, {
        sessionId: this.activeSessionId(),
        modeId
      })
    )
  }

  async setConfigOption(configId: string, value: string): Promise<SessionConfigOption[]> {
    const response = await this.withExitReason(
      this.connection.agent.request(methods.agent.session.setConfigOption, {
        sessionId: this.activeSessionId(),
        configId,
        value
      })
    )
    return response.configOptions
  }

  dispose(): Promise<void> {
    this.removeAllListeners()
    this.connection.close()
    if (this.terminationFailed) {
      this.terminationFailed = false
      this.terminated = this.terminate()
      this.watchTermination()
    }
    return this.terminated
  }

  // Notes processes that left the group while their parent still ties them to it, so a stop after the parent is
  // gone, or the start-up sweep after a crash, still finds them by pid.
  private async recordOutside(): Promise<void> {
    if (!this.processRecord) return
    let rows
    try {
      rows = await loadProcessSnapshot()
    } catch (error) {
      if (!this.scanFailing) console.warn('Reading the processes of an agent session failed', error)
      this.scanFailing = true
      return
    }
    this.scanFailing = false
    const next = withRecorded(
      this.processRecord,
      rows,
      selectSessionProcesses(rows, this.processRecord, process.pid)
    )
    if (next === this.processRecord) return
    this.processRecord = next
    await this.onRecord?.(next).catch((error: unknown) => {
      console.warn('Saving the processes of an agent session failed', error)
    })
  }

  private async terminate(): Promise<void> {
    clearInterval(this.outsideScan)
    await this.scanned
    if (platform === 'mac' && this.processRecord) {
      await endAgentProcesses(this.processRecord, async (record) => {
        this.processRecord = record
        await this.onRecord?.(record)
      })
    } else await stopProcessTree(this.child, this.processRecord?.startedAt)
    await this.exitReason
    if (this.processRecord) await this.onStopped?.(this.processRecord)
  }

  private watchTermination(): void {
    void this.terminated.catch(() => {
      this.terminationFailed = true
    })
  }

  // Only a refusal to start quotes Grok: later its stderr may carry tool output.
  private exitMessage(code: number | null, signal: NodeJS.Signals | null): string {
    const refusal = this.kind === 'grok' && !this.initialized ? this.stderrTail.trim() : ''
    if (code !== null && code !== 0 && refusal)
      return t('errors.grok.refusedToStart', { code, output: refusal })
    return t('errors.agentExited', { code: String(code ?? signal) })
  }

  private async withExitReason<T>(request: Promise<T>): Promise<T> {
    try {
      return await request
    } catch (error) {
      if (!this.connection.signal.aborted) throw error
      throw await this.exitReason
    }
  }

  // An agent that cannot take system guidance gets the rules ahead of every prompt instead.
  private sessionParams(
    meta: AcpMeta | undefined,
    mcpServers: McpServer[],
    systemPrompt: string | undefined
  ): SystemPromptRequest {
    const capabilities: object = this.initialized?.agentCapabilities?.sessionCapabilities ?? {}
    const supported = 'systemPrompt' in capabilities && Boolean(capabilities.systemPrompt)
    this.rulesInPrompts = supported ? null : (systemPrompt ?? null)
    return {
      cwd: this.cwd,
      mcpServers: this.processRecord
        ? withGroupMarker(mcpServers, this.processRecord.token)
        : mcpServers,
      _meta: meta,
      ...(systemPrompt !== undefined &&
        supported && {
          systemPrompt: { mode: 'append', content: [{ type: 'text', text: systemPrompt }] }
        })
    }
  }

  private activeSessionId(): string {
    if (!this.sessionId) throw new Error('No ACP session: call newSession or loadSession first')
    return this.sessionId
  }
}

// A CLI that trims the environment it gives MCP servers would drop the marker the adapter carries.
// Codex takes its servers from CODEX_CONFIG instead, where launch.ts forwards the marker with env_vars.
function withGroupMarker(servers: McpServer[], token: string): McpServer[] {
  return servers.map((server) =>
    'command' in server && !server.env.some(({ name }) => name === AGENT_GROUP_MARKER)
      ? { ...server, env: [...server.env, { name: AGENT_GROUP_MARKER, value: token }] }
      : server
  )
}

export function requestErrorReason(error: RequestError): string {
  const data = error.data
  const details =
    typeof data === 'object' && data !== null && 'details' in data ? data.details : null
  return (typeof details === 'string' ? details : error.message).trim().replace(/\.$/, '')
}
