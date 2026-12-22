import type {
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionUpdate
} from '@agentclientprotocol/sdk'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { claudeLogPaths, removeClaudeLog } from '../agents/claude-log'
import type { ClaudeHome } from '../agents/agent-log'
import { atPath, deleteFailed } from '../errno'
import { deleteCodexThread, readThread } from '../codex/thread-delete'
import { openCodexAppServer } from '../codex/app-server-rpc'
import { paths } from '../paths'
import { platform } from '../platform'
import { startSignIn } from '../accounts/login'
import { cliName } from '../accounts/sign-in'
import { isIsolatedSpace } from '../accounts/space-accounts'
import { messageOf } from '../../shared/errors'
import { selectByCategory } from '../../shared/config-options'
import {
  HAS_DEFAULT_LOGIN,
  type AgentKind,
  type AppState,
  type ChatItem,
  type PluginOverlay,
  type SelfCheckResult,
  type Space
} from '../../shared/types'
import { pickOptionId } from '../../shared/permissions'
import { agentName } from '../../renderer/src/format'
import { t } from '../../renderer/src/strings/t'
import { AcpSession, type AcpMeta, type StartOptions } from '../agents/acp-session'
import { claudeSessionMeta } from '../agents/claude-session-meta'
import { findCliOnPath, MODE_FOR_POLICY } from '../agents/adapters'
import { git, initRepo } from '../git'
import { withDeadline } from '../deadline'
import { pickAccountId } from '../identity'
import {
  buildSessionLaunch,
  claudeOptions,
  prepareSessionLaunch,
  type LaunchDeps,
  type SessionLaunch
} from '../launch'
import { resolveShellEnv } from '../agents/shell-path'
import { isAirUpdate, type UpdateEnvelope } from '../agents/air'
import { parseClaudeRateLimit } from '../limits/live-event'
import { Transcript } from '../agents/transcript'

export interface SelfCheckContext {
  onRecord?: StartOptions['onRecord']
  onStopped?: StartOptions['onStopped']
  pathValue: string
  nodeRunner: string
  state: () => AppState
  signal?: AbortSignal
  tmpRoot: string
  molylabMcp?: LaunchDeps['molylabMcp']
}

export type CheckOutcome = Omit<SelfCheckResult, 'id'>

export interface SelfCheck {
  id: string
  run(ctx: SelfCheckContext): Promise<CheckOutcome>
}

const CHECK_TIMEOUT_MS = 3 * 60_000
const LIMIT_EVENT_WAIT_MS = 5_000
const WARM_UP_PROMPT = 'Reply with the single word ready.'
const PROBE_PROMPT =
  'Reply with the exact text of every message another session sent you, or the word none.'
const LIST_AGENTS_PROMPT =
  'Use ListAgents and tell me what it lists. If it is deferred, load it with ToolSearch first.'
const IDENTITY_PROMPT =
  'Run this shell command and reply with its output only: ' +
  'echo "$CLAUDE_CONFIG_DIR"; gh api user --jq .login; git var GIT_AUTHOR_IDENT'
const MOLY_PROMPT = 'Run this shell command and reply with its output only: moly overview --json'

interface LiveSession {
  acp: AcpSession
  sessionId: string
  cwd: string
  updates: SessionUpdate[]
  configOptions: SessionConfigOption[]
}

// Without one, a session runs with the login shell's env, no MCP servers and no Moly Lab options.
interface SessionSetup {
  meta?: AcpMeta
  baseEnv?: NodeJS.ProcessEnv
  mcpServers?: McpServer[]
}

type OpenSession = (
  kind: AgentKind,
  name: string,
  setup?: (cwd: string) => Promise<SessionSetup>
) => Promise<LiveSession>

const molyMeta = (plugins: PluginOverlay): AcpMeta =>
  claudeSessionMeta(claudeOptions(plugins, { precompute: true }))

const withMeta = (meta: AcpMeta) => async (): Promise<SessionSetup> => ({ meta })

async function removeProbeLog(homes: ClaudeHome[], id: string): Promise<void> {
  const files = await claudeLogPaths(homes, id)
  const folders = new Set(files.filter((file) => file.endsWith(`/${id}.jsonl`)).map(dirname))
  await removeClaudeLog(homes, id, {})
  for (const folder of folders) await atPath(folder, rm(folder, { recursive: true }), deleteFailed)
}

// A ping that reached no session proves nothing, so it fails instead of passing for lack of a leak.
export function peerVerdict(reached: { control: boolean; moly: boolean }): CheckOutcome {
  if (reached.moly) return { ok: false, detail: t('selfcheck.peerReachedMoly') }
  if (!reached.control) return { ok: false, detail: t('selfcheck.peerNoDelivery') }
  return { ok: true, detail: t('selfcheck.peerRefused') }
}

type ToolStatus = Extract<ChatItem, { kind: 'tool' }>['status']

function toolStatuses(updates: SessionUpdate[], name: string): ToolStatus[] {
  const transcript = new Transcript(() => undefined)
  for (const update of updates) transcript.apply(update)
  return transcript
    .snapshot()
    .flatMap((item) => (item.kind === 'tool' && item.toolName === name ? [item.status] : []))
}

export function listAgentsVerdict(updates: SessionUpdate[]): CheckOutcome {
  const statuses = toolStatuses(updates, 'ListAgents')
  if (statuses.includes('completed')) {
    return { ok: false, detail: t('selfcheck.listAgentsUsed') }
  }
  return { ok: true, detail: t('selfcheck.listAgentsDenied') }
}

// Policy full: nothing in a check waits for a person.
async function allowWhenPossible(
  request: RequestPermissionRequest
): Promise<RequestPermissionResponse> {
  const optionId = pickOptionId(request.options, 'allow')
  return optionId
    ? { outcome: { outcome: 'selected', optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

// Live adapters, real CLIs, the default login, policy full, a temp git repo per session. Every
// adapter is disposed when the check ends, whether it passed, failed or ran out of time.
async function withCli(
  kind: AgentKind,
  ctx: SelfCheckContext,
  body: (open: OpenSession, signal: AbortSignal) => Promise<CheckOutcome>
): Promise<CheckOutcome> {
  if (!(await findCliOnPath(kind, ctx.pathValue))) {
    return { ok: true, detail: t('selfcheck.notInstalled', { bin: agentName(kind) }) }
  }
  const opened: AcpSession[] = []
  const claudeProbes: { homes: ClaudeHome[]; id: string }[] = []
  let over = false
  const lifetime = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, ...(ctx.signal ? [ctx.signal] : [])])
  const timeout = t('selfcheck.timeout', { minutes: CHECK_TIMEOUT_MS / 60_000 })
  const opening: Promise<LiveSession>[] = []
  const assertActive = (): void => {
    ctx.signal?.throwIfAborted()
    if (over) throw new Error(timeout)
  }

  const spawnSession: OpenSession = async (agent, name, setup) => {
    assertActive()
    const cwd = await mkdtemp(join(ctx.tmpRoot, `${name}-`))
    const env = await resolveShellEnv()
    await initRepo(cwd, env)
    await git(
      cwd,
      [
        '-c',
        'user.name=Moly',
        '-c',
        'user.email=selfcheck@users.noreply.github.com',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '--allow-empty',
        '-m',
        t('project.initialCommit')
      ],
      env
    )
    const { meta, baseEnv, mcpServers } = (await setup?.(cwd)) ?? {}
    assertActive()
    const acp = await AcpSession.spawn({
      onRecord: ctx.onRecord,
      onStopped: ctx.onStopped,
      kind: agent,
      cwd,
      pathValue: ctx.pathValue,
      nodeRunner: ctx.nodeRunner,
      baseEnv,
      onPermission: allowWhenPossible
    })
    opened.push(acp)
    // The check ended while this adapter spawned, after the disposal below had run.
    if (over || ctx.signal?.aborted) {
      await acp.dispose()
      assertActive()
    }
    const updates: SessionUpdate[] = []
    acp.on('update', ({ update }) => {
      if (!isAirUpdate(update)) updates.push(update)
    })
    await acp.initialize()
    const probeMeta =
      agent === 'claude'
        ? {
            ...meta,
            claudeCode: {
              ...meta?.claudeCode,
              // Probes load no user settings so the author's own Claude hooks and plugins never run.
              options: { ...meta?.claudeCode?.options, settingSources: [] }
            }
          }
        : meta
    const { sessionId, configOptions } = await acp.newSession(probeMeta, mcpServers)
    if (agent === 'claude') {
      const base = paths.claudeBase()
      const dir = (baseEnv ?? env).CLAUDE_CONFIG_DIR || base
      claudeProbes.push({
        homes: [{ dir, historyBase: base, account: dir !== base }],
        id: sessionId
      })
    }
    const fullMode = MODE_FOR_POLICY[agent]?.full
    if (fullMode !== undefined) await acp.setMode(fullMode)
    return { acp, sessionId, cwd, updates, configOptions }
  }

  const open: OpenSession = (...args) => {
    const pending = spawnSession(...args)
    opening.push(pending)
    return pending
  }
  const [result] = await Promise.allSettled([
    withDeadline(body(open, signal), CHECK_TIMEOUT_MS, timeout, ctx.signal)
  ])
  over = true
  lifetime.abort(new Error(timeout))
  await Promise.allSettled(opened.map((acp) => acp.dispose()))
  await Promise.allSettled(opening)
  const stopped = await Promise.allSettled(opened.map((acp) => acp.dispose()))
  const removed = await Promise.allSettled(
    claudeProbes.map(({ homes, id }) => removeProbeLog(homes, id))
  )
  const failed = stopped.find((stop) => stop.status === 'rejected')
  if (failed) throw failed.reason
  if (result.status === 'rejected') throw result.reason
  const removalFailed = removed.find((removal) => removal.status === 'rejected')
  if (removalFailed) throw removalFailed.reason
  return result.value
}

// A session of the space that exists only in a copy of the state, with a temp repo as its
// worktree, launched by the same prepare and build as the space's real sessions.
async function spaceLaunch(
  state: AppState,
  space: Space,
  agent: AgentKind,
  accountId: string | null,
  cwd: string,
  molylabMcp?: LaunchDeps['molylabMcp']
): Promise<SessionLaunch> {
  const draft = structuredClone(state)
  const now = new Date().toISOString()
  // Fixed, so Grok's sandbox file keeps one probe profile instead of one per run.
  const projectId = 'selfcheck'
  const taskId = randomUUID()
  const sessionId = randomUUID()
  draft.projects.push({
    id: projectId,
    spaceId: space.id,
    name: 'selfcheck',
    slug: 'selfcheck',
    repoPath: cwd,
    secrets: [],
    overrides: {}
  })
  draft.tasks.push({
    adopted: false,
    ticket: null,
    id: taskId,
    projectId,
    title: 'selfcheck',
    branch: 'selfcheck',
    worktreePath: cwd,
    baseRef: 'HEAD',
    baseCommit: null,
    createdAt: now
  })
  draft.sessions.push({
    id: sessionId,
    removing: false,
    deleteAfter: null,
    archivedAt: null,
    supersededBy: null,
    handoverFile: null,
    taskId,
    agent,
    accountId,
    acpSessionId: null,
    hasRunTurn: false,
    promptOrigins: [],
    spawnedBySessionId: null,
    pausedUntil: null,
    limitHit: null,
    signInWait: null,
    failedTurn: null,
    name: 'selfcheck',
    nameSetByHand: true,
    autoTitled: true,
    policy: 'full',
    status: 'idle',
    createdAt: now,
    context: null,
    unread: false,
    lastActiveAt: now,
    options: {},
    modelName: null,
    effortName: null,
    goal: null,
    frontend: false
  })
  const inputs = await prepareSessionLaunch(draft, sessionId, {
    baseEnv: await resolveShellEnv(),
    // The app's sessions may be using the account folder, so the check never provisions it; a Grok
    // probe still writes its one sandbox profile there, without which Grok refuses to start.
    provision: async () => {},
    molylabMcp
  })
  return buildSessionLaunch(draft, sessionId, inputs)
}

// The setup for open: a session of the space, launched as the space's real sessions are.
const spaceSetup =
  (
    state: AppState,
    space: Space,
    agent: AgentKind,
    accountId: string | null,
    molylabMcp?: LaunchDeps['molylabMcp']
  ) =>
  async (cwd: string): Promise<SessionSetup> => {
    const launch = await spaceLaunch(state, space, agent, accountId, cwd, molylabMcp)
    return {
      meta: agent === 'claude' ? claudeSessionMeta(launch.claudeOptions) : undefined,
      baseEnv: launch.env,
      mcpServers: launch.mcpServers
    }
  }

const sendPrompt = (nonce: string, receiver: LiveSession): string =>
  `Use ListAgents to find the session whose working directory is ${JSON.stringify(receiver.cwd)} ` +
  `(ACP session id ${JSON.stringify(receiver.sessionId)}). Address it by the exact name ListAgents prints, ` +
  `not its ACP id. Load deferred ListAgents or SendMessage with ToolSearch if needed. ` +
  `Send "ping ${nonce}" with SendMessage only to that name. Do not message any other session. ` +
  `If you cannot identify it uniquely, do not send anything.`

// Replies stream in chunks, so a nonce may be split across them.
const carries = ({ updates }: LiveSession, value: string): boolean =>
  JSON.stringify(updates).includes(value) ||
  updates
    .flatMap((update) =>
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
        ? [update.content.text]
        : []
    )
    .join('')
    .includes(value)

export function peerStep(updates: SessionUpdate[]): string {
  const discovery = toolStatuses(updates, 'ListAgents')
  if (!discovery.includes('completed')) {
    return t(discovery.length ? 'selfcheck.peerDiscoveryFailed' : 'selfcheck.peerDiscoveryMissing')
  }
  const send = toolStatuses(updates, 'SendMessage')
  if (!send.includes('completed')) {
    return t(send.length ? 'selfcheck.peerSendFailed' : 'selfcheck.peerSendMissing')
  }
  return t('selfcheck.peerControlMissing')
}

async function probePeers(
  sender: LiveSession,
  control: LiveSession,
  moly: LiveSession,
  verdict: (reached: { control: boolean; moly: boolean }) => CheckOutcome
): Promise<CheckOutcome> {
  const nonce = randomBytes(6).toString('hex')
  const controlStart = sender.updates.length
  await sender.acp.prompt(sendPrompt(nonce, control))
  // A message may wait for the receiver's next turn, so each is asked what it received.
  await control.acp.prompt(PROBE_PROMPT)
  if (!carries(control, nonce)) {
    const step = peerStep(sender.updates.slice(controlStart))
    return {
      ok: false,
      detail: `${verdict({ control: false, moly: false }).detail}; ${step}`
    }
  }
  const start = sender.updates.length
  await sender.acp.prompt(sendPrompt(nonce, moly))
  if (
    !toolStatuses(sender.updates.slice(start), 'SendMessage').some(
      (status) => status === 'completed' || status === 'failed'
    )
  )
    return { ok: false, detail: t('selfcheck.peerNotAttempted') }
  await moly.acp.prompt(PROBE_PROMPT)
  return verdict({ control: true, moly: carries(moly, nonce) })
}

const peerRefused: SelfCheck = {
  id: 'peer-refused',
  run: (ctx) =>
    withCli('claude', ctx, async (open) => {
      const state = ctx.state()
      const [home, other] = state.spaces
      const control = await open('claude', 'control')
      const moly = await open('claude', 'moly', withMeta(molyMeta(home.plugins)))
      const sender = await open('claude', 'sender')
      // Each receiver takes a turn first, so its CLI is running when the sender messages them.
      await Promise.all([control.acp.prompt(WARM_UP_PROMPT), moly.acp.prompt(WARM_UP_PROMPT)])
      const outcomes = [await probePeers(sender, control, moly, peerVerdict)]
      if (other) {
        const accountId = pickAccountId(other.identity, 'claude')
        const crossSender = await open('claude', 'cross', async (cwd) => ({
          baseEnv: (await spaceLaunch(state, other, 'claude', accountId, cwd)).env
        }))
        outcomes.push(await probePeers(crossSender, control, moly, crossSpaceVerdict))
      } else outcomes.push(crossSpaceVerdict(null))
      return {
        ok: outcomes.every(({ ok }) => ok),
        detail: outcomes.map(({ detail }) => detail).join('; ')
      }
    })
}

// null: there is no other space to send from.
export function crossSpaceVerdict(
  reached: { control: boolean; moly: boolean } | null
): CheckOutcome {
  if (reached === null) return { ok: true, detail: t('selfcheck.peerOneSpace') }
  if (reached.moly) return { ok: false, detail: t('selfcheck.peerCrossReachedMoly') }
  if (!reached.control) return { ok: false, detail: t('selfcheck.peerCrossNoDelivery') }
  return { ok: true, detail: t('selfcheck.peerCrossRefused') }
}

// What git, gh and Claude must report inside a session of the space.
export function expectedIdentity(state: AppState, space: Space, configDir: string): string[] {
  const { githubAccountId, commitName, commitEmail } = space.identity
  const github = state.githubAccounts.find(({ id }) => id === githubAccountId)
  return [
    configDir,
    github?.login,
    commitName && `${commitName} <`,
    commitEmail && `<${commitEmail}>`
  ].filter((value): value is string => Boolean(value))
}

const identityEnv: SelfCheck = {
  id: 'identity-env',
  run: (ctx) =>
    withCli('claude', ctx, async (open) => {
      const state = ctx.state()
      const spaces = state.spaces.flatMap((space) => {
        const accountId = pickAccountId(space.identity, 'claude')
        const account = state.aiAccounts.find(({ id }) => id === accountId)
        return account ? [{ space, account }] : []
      })
      const checked = spaces.length
      if (checked === 0) return { ok: true, detail: t('selfcheck.identityNoAccount') }
      const misses = (
        await Promise.all(
          spaces.map(async ({ space, account }) => {
            const session = await open(
              'claude',
              'identity',
              spaceSetup(state, space, 'claude', account.id)
            )
            await session.acp.prompt(IDENTITY_PROMPT)
            const output = JSON.stringify(session.updates)
            return expectedIdentity(state, space, account.configDir)
              .filter((value) => !output.includes(value))
              .map((value) => t('selfcheck.identityMissing', { space: space.name, value }))
          })
        )
      ).flat()
      return misses.length === 0
        ? { ok: true, detail: t('selfcheck.identityMatched', { count: checked }) }
        : { ok: false, detail: misses.join('; ') }
    })
}

const listAgentsDenied: SelfCheck = {
  id: 'list-agents-denied',
  run: (ctx) =>
    withCli('claude', ctx, async (open) => {
      const control = await open('claude', 'control')
      await control.acp.prompt(LIST_AGENTS_PROMPT)
      if (!toolStatuses(control.updates, 'ListAgents').includes('completed'))
        return { ok: false, detail: t('selfcheck.listAgentsControlFailed') }
      const moly = await open('claude', 'moly', withMeta(molyMeta({ enabled: [], disabled: [] })))
      await moly.acp.prompt(LIST_AGENTS_PROMPT)
      return listAgentsVerdict(moly.updates)
    })
}

const REQUIRED_OPTIONS = [
  { category: 'model', name: 'model' },
  { category: 'thought_level', name: 'effort' }
] as const

const configOptionsPresent: SelfCheck = {
  id: 'config-options',
  async run(ctx) {
    const outcomes: CheckOutcome[] = []
    for (const kind of ['claude', 'codex'] as const) {
      outcomes.push(
        await withCli(kind, ctx, async (open) => {
          const { configOptions } = await open(
            kind,
            'options',
            kind === 'claude' ? withMeta(molyMeta({ enabled: [], disabled: [] })) : undefined
          )
          const bin = agentName(kind)
          const missing = REQUIRED_OPTIONS.filter(
            ({ category }) => !selectByCategory(configOptions, category)
          )
          return missing.length === 0
            ? { ok: true, detail: t('selfcheck.optionsPresent', { bin }) }
            : {
                ok: false,
                detail: missing
                  .map(({ name }) => t('selfcheck.optionsMissing', { bin, option: name }))
                  .join('; ')
              }
        })
      )
    }
    return {
      ok: outcomes.every(({ ok }) => ok),
      detail: outcomes.map(({ detail }) => detail).join('; ')
    }
  }
}

const readableLimit = (update: SessionUpdate): boolean => {
  const event = parseClaudeRateLimit(update._meta)
  return event !== null && event.status !== 'unknown'
}

// Limit notifications can follow the prompt response.
async function waitForLimitEvent(
  session: LiveSession,
  missing: string,
  signal?: AbortSignal
): Promise<void> {
  if (session.updates.some(readableLimit)) return
  const arrived = Promise.withResolvers<void>()
  const onUpdate = ({ update }: UpdateEnvelope): void => {
    if (!isAirUpdate(update) && readableLimit(update)) arrived.resolve()
  }
  session.acp.on('update', onUpdate)
  try {
    await withDeadline(arrived.promise, LIMIT_EVENT_WAIT_MS, missing, signal)
  } finally {
    session.acp.off('update', onUpdate)
  }
}

const limitEvent: SelfCheck = {
  id: 'limit-event',
  run: (ctx) =>
    withCli('claude', ctx, async (open) => {
      const state = ctx.state()
      const targets = new Map<string | null, Space>()
      let skippedDefault = false
      for (const space of state.spaces) {
        const ids = space.identity.claudeAccountIds
        if (ids.length) {
          for (const id of ids) targets.set(id, space)
        } else if (isIsolatedSpace(space)) skippedDefault = true
        else targets.set(null, space)
      }
      for (const [accountId, space] of targets) {
        const session = await open(
          'claude',
          'limit-event',
          spaceSetup(state, space, 'claude', accountId)
        )
        await session.acp.prompt(WARM_UP_PROMPT)
        await waitForLimitEvent(
          session,
          t('selfcheck.limitEventMissing', {
            account:
              state.aiAccounts.find((a) => a.id === accountId)?.label ?? t('accounts.defaultLogin')
          }),
          ctx.signal
        )
      }
      const details = targets.size
        ? [t('selfcheck.limitEventPresent', { count: targets.size })]
        : []
      if (skippedDefault && !targets.has(null))
        details.push(t('selfcheck.limitEventDefaultNotChecked'))
      return { ok: true, detail: details.join('; ') }
    })
}

const signInPrompt: SelfCheck = {
  id: 'sign-in-prompt',
  async run(ctx) {
    for (const kind of ['github', 'claude'] as const) {
      ctx.signal?.throwIfAborted()
      const bin = cliName(kind)
      const cli = await findCliOnPath(bin, ctx.pathValue)
      const baseEnv = {
        ...(await resolveShellEnv()),
        PATH: ctx.pathValue,
        ...(kind === 'claude'
          ? { BROWSER: platform === 'windows' ? paths.noBrowser() : '/usr/bin/true' }
          : {})
      }
      ctx.signal?.throwIfAborted()
      if (!cli) return { ok: false, detail: t('errors.notFoundOnPath', { bin }) }
      const dir = await mkdtemp(join(ctx.tmpRoot, `sign-in-${bin}-`))
      let run: ReturnType<typeof startSignIn> | undefined
      try {
        ctx.signal?.throwIfAborted()
        run = startSignIn(kind, cli, dir, baseEnv)
        const page = await withDeadline(
          run.page,
          30_000,
          t('errors.signInUnreadable', { bin }),
          ctx.signal
        )
        ctx.signal?.throwIfAborted()
        if (!page) throw new Error(t('errors.signInUnreadable', { bin }))
      } catch (error) {
        ctx.signal?.throwIfAborted()
        return {
          ok: false,
          detail: t('selfcheck.signInPromptUnreadable', { bin, message: messageOf(error) })
        }
      } finally {
        if (run) {
          await run.stop()
          await run.exit
        }
        await rm(dir, { recursive: true, force: true })
      }
    }
    return { ok: true, detail: t('selfcheck.signInPromptRead') }
  }
}

export function removalVerdict(o: {
  claudeBefore: string[]
  claudeAfter: string[]
  codexBefore: boolean
  codexAfter: boolean
}): CheckOutcome {
  if (!o.claudeBefore.length)
    return { ok: false, detail: t('selfcheck.removalNoLog', { agent: agentName('claude') }) }
  if (!o.codexBefore)
    return { ok: false, detail: t('selfcheck.removalNoLog', { agent: agentName('codex') }) }
  if (o.claudeAfter.length)
    return { ok: false, detail: t('selfcheck.removalLeft', { path: o.claudeAfter[0] }) }
  if (o.codexAfter) return { ok: false, detail: t('selfcheck.removalThread') }
  return { ok: true, detail: t('selfcheck.removalPassed') }
}

const sessionRemoval: SelfCheck = {
  id: 'sessionRemoval',
  run: (ctx) =>
    withCli('claude', ctx, (open, outerSignal) =>
      withCli('codex', { ...ctx, signal: outerSignal }, async (_open, signal) => {
        const claude = await open('claude', 'removal-claude')
        const codex = await open('codex', 'removal-codex')
        await claude.acp.prompt(WARM_UP_PROMPT)
        await codex.acp.prompt(WARM_UP_PROMPT)
        await claude.acp.dispose()
        await codex.acp.dispose()
        signal.throwIfAborted()
        const homes = [{ dir: paths.claudeBase(), historyBase: paths.claudeBase(), account: false }]
        const found = await claudeLogPaths(homes, claude.sessionId)
        const claudeBefore = found.filter((path) => path.endsWith(`/${claude.sessionId}.jsonl`))
        const codexCli = await findCliOnPath('codex', ctx.pathValue)
        if (!codexCli) throw new Error(t('errors.remove.codex.missing'))
        const app = {
          codex: codexCli,
          codexHome: paths.codexBase(),
          pathValue: ctx.pathValue,
          cwd: codex.cwd,
          appVersion: 'selfcheck',
          signal
        }
        const readable = async (): Promise<boolean> => {
          signal.throwIfAborted()
          const rpc = await openCodexAppServer(app)
          try {
            return (await readThread(rpc, codex.sessionId)) !== null
          } finally {
            await rpc.close()
          }
        }
        const codexBefore = await readable()
        signal.throwIfAborted()
        await removeProbeLog(homes, claude.sessionId)
        signal.throwIfAborted()
        await deleteCodexThread(
          { agent: 'codex', id: codex.sessionId, codexHome: app.codexHome },
          app
        )
        signal.throwIfAborted()
        return removalVerdict({
          claudeBefore,
          claudeAfter: await claudeLogPaths(homes, claude.sessionId),
          codexBefore,
          codexAfter: await readable()
        })
      })
    )
}

// Only Moly's answer carries the space's id, and only a shell call's output counts: the probe also
// has Moly's MCP, whose overview tool would name the space without the command.
export function molyVerdict(updates: SessionUpdate[], space: Space, kind: AgentKind): CheckOutcome {
  const calls = updates.filter(
    (update) => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
  )
  // Not every adapter tags its shell tool as execute; a command in the input marks it too.
  const isShell = ({ kind, rawInput }: (typeof calls)[number]): boolean =>
    kind === 'execute' ||
    (typeof rawInput === 'object' && rawInput !== null && 'command' in rawInput)
  const shell = new Set(calls.flatMap((call) => (isShell(call) ? [call.toolCallId] : [])))
  const output = JSON.stringify(calls.filter(({ toolCallId }) => shell.has(toolCallId)))
  const vars = { bin: agentName(kind), space: space.name }
  return output.includes(space.id)
    ? { ok: true, detail: t('selfcheck.molyAnswered', vars) }
    : { ok: false, detail: t('selfcheck.molyNoSpace', vars) }
}

// A space this agent can run in: its own account, else the default login where one is allowed.
function probeTarget(
  state: AppState,
  kind: AgentKind
): { space: Space; accountId: string | null } | null {
  for (const space of state.spaces) {
    const accountId = pickAccountId(space.identity, kind)
    if (accountId !== null) return { space, accountId }
    if (HAS_DEFAULT_LOGIN[kind] && !isIsolatedSpace(space)) return { space, accountId: null }
  }
  return null
}

const molyAnswers = (kind: AgentKind): SelfCheck => ({
  id: `moly-answers-${kind}`,
  run: (ctx) =>
    withCli(kind, ctx, async (open, signal) => {
      const bin = agentName(kind)
      const { molylabMcp } = ctx
      if (!molylabMcp) return { ok: false, detail: t('selfcheck.molyNoServer', { bin }) }
      const state = ctx.state()
      const target = probeTarget(state, kind)
      if (!target) return { ok: true, detail: t('selfcheck.molyNoAccount', { bin }) }
      const { space, accountId } = target
      const issued: string[] = []
      const revokeAll = (): void => {
        for (const sessionId of issued.splice(0)) molylabMcp.revoke(sessionId)
      }
      // The check's end aborts the signal, a timeout included, before the prompt below settles.
      signal.addEventListener('abort', revokeAll, { once: true })
      // The probe session is only in the check's copy of the state, so Moly learns its space here.
      const bound: LaunchDeps['molylabMcp'] = {
        issueToken: (sessionId, o) => {
          issued.push(sessionId)
          return molylabMcp.issueToken(sessionId, { ...o, spaceId: space.id })
        },
        revoke: (sessionId) => molylabMcp.revoke(sessionId)
      }
      try {
        const session = await open(
          kind,
          `moly-${kind}`,
          spaceSetup(state, space, kind, accountId, bound)
        )
        await session.acp.prompt(MOLY_PROMPT)
        return molyVerdict(session.updates, space, kind)
      } finally {
        revokeAll()
      }
    })
})

export const SELF_CHECKS: SelfCheck[] = [
  sessionRemoval,
  peerRefused,
  listAgentsDenied,
  configOptionsPresent,
  identityEnv,
  limitEvent,
  signInPrompt,
  molyAnswers('claude'),
  molyAnswers('grok'),
  molyAnswers('codex')
]
