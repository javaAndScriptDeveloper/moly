import { mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { paths } from '../../src/main/paths'
import * as adapters from '../../src/main/agents/adapters'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ControlledAgent, promptText } from '../fixtures/controlled-agent'
import { SELF_CHECKS, type SelfCheck } from '../../src/main/selfcheck/checks'
import { t } from '../../src/renderer/src/strings/t'
import { defaultState } from '../../src/main/store'
import { runSelfCheck } from '../../src/main/selfcheck/run'
import * as launch from '../../src/main/launch'
import { fakeCommand, STUB_BIN } from '../fixtures/fake-cli'
import { NO_READ_ERRORS, readable } from '../fixtures/cli-check'

const probeLaunch = vi.hoisted(() => ({ env: {} as NodeJS.ProcessEnv }))

vi.mock('../../src/main/agents/acp-session', () => ({ AcpSession: ControlledAgent }))
vi.mock('../../src/main/launch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/launch')>()),
  prepareSessionLaunch: async () => ({}),
  buildSessionLaunch: () => ({ env: probeLaunch.env, claudeOptions: {}, mcpServers: [] })
}))
vi.mock('../../src/main/git', () => ({ initRepo: async () => {}, git: async () => '' }))
vi.mock('../../src/main/agents/shell-path', () => ({ resolveShellEnv: async () => ({}) }))
vi.mock('../../src/main/agents/adapters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/agents/adapters')>()),
  findCliOnPath: vi.fn(async () => ({ command: 'fake', args: [] }))
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readdir: vi.fn(actual.readdir) }
})
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'moly-check-test-'))
  ControlledAgent.reset()
  probeLaunch.env = {}
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

const check = (id: string): SelfCheck => {
  const found = SELF_CHECKS.find((entry) => entry.id === id)
  if (!found) throw new Error(`Missing check ${id}`)
  return found
}

const answerWithAllowedLimit = (): void => {
  vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
    this: ControlledAgent
  ) {
    this.emit('update', {
      sessionId: 'fake',
      update: {
        sessionUpdate: 'session_info_update',
        _meta: { '_claude/rateLimit': { status: 'allowed' } }
      }
    })
    return { stopReason: 'end_turn' }
  })
}

it.each(['strict', 'own-config', 'strict and own-config'] as const)(
  'probes the default login in a Shared space when a later %s space has no Claude accounts',
  async (isolation) => {
    const state = defaultState()
    const shared = state.spaces[0]
    const isolated = {
      ...structuredClone(shared),
      id: 'isolated',
      strictMode: isolation !== 'own-config',
      configMode: isolation === 'strict' ? ('shared' as const) : ('own' as const)
    }
    state.spaces.push(isolated)
    const build = vi.spyOn(launch, 'buildSessionLaunch')
    answerWithAllowedLimit()

    const result = await check('limit-event').run({
      pathValue: '',
      nodeRunner: process.execPath,
      tmpRoot: root,
      state: () => state
    })

    expect(result).toEqual({
      ok: true,
      detail: t('selfcheck.limitEventPresent', { count: 1 })
    })
    expect(build).toHaveBeenCalledOnce()
    expect(build.mock.calls[0][0].projects.at(-1)?.spaceId).toBe(shared.id)
    expect(build.mock.calls[0][0].sessions.at(-1)?.accountId).toBeNull()
  }
)

it.each([false, true])(
  'reports the default login as not checked without a suitable space (named account: %s)',
  async (namedAccount) => {
    const state = defaultState()
    state.spaces[0].strictMode = true
    state.spaces[0].configMode = 'own'
    if (namedAccount) {
      const accountSpace = { ...structuredClone(state.spaces[0]), id: 'account-space' }
      accountSpace.identity.claudeAccountIds = ['account']
      state.spaces.push(accountSpace)
      state.aiAccounts.push({
        id: 'account',
        vendor: 'claude',
        label: 'Test',
        configDir: root,
        email: null,
        createdAt: ''
      })
    }
    const build = vi.spyOn(launch, 'buildSessionLaunch')
    answerWithAllowedLimit()

    const result = await check('limit-event').run({
      pathValue: '',
      nodeRunner: process.execPath,
      tmpRoot: root,
      state: () => state
    })

    expect(result.ok).toBe(true)
    expect(result.detail).toContain(t('selfcheck.limitEventDefaultNotChecked'))
    expect(build).toHaveBeenCalledTimes(namedAccount ? 1 : 0)
    if (namedAccount) {
      expect(build.mock.calls[0][0].sessions.at(-1)?.accountId).toBe('account')
      expect(result.detail).toContain(t('selfcheck.limitEventPresent', { count: 1 }))
    }
  }
)

const isolatesAndRemoves = async (id: string, selected: boolean): Promise<void> => {
  const home = join(root, 'account')
  const projects = join(home, 'projects')
  await mkdir(join(projects, 'unrelated'), { recursive: true })
  await writeFile(join(projects, 'unrelated', 'keep.jsonl'), 'keep')
  vi.spyOn(paths, 'claudeBase').mockReturnValue(selected ? join(root, 'default') : home)
  if (selected) probeLaunch.env = { CLAUDE_CONFIG_DIR: home }
  const state = defaultState()
  state.aiAccounts.push({
    id: 'a',
    vendor: 'claude',
    label: 'Test',
    configDir: home,
    email: null,
    createdAt: ''
  })
  state.spaces[0].identity.claudeAccountIds = ['a']
  const claude = new Set<ControlledAgent>()
  const workdirs: string[] = []
  const spawn = ControlledAgent.spawn.bind(ControlledAgent)
  vi.spyOn(ControlledAgent, 'spawn').mockImplementation(async (options) => {
    const agent = await spawn(options)
    if (options.kind === 'claude') claude.add(agent)
    workdirs.push(options.cwd)
    if (selected) expect(options.baseEnv?.CLAUDE_CONFIG_DIR).toBe(home)
    return agent
  })
  const newSession = ControlledAgent.prototype.newSession
  const sources: unknown[] = []
  vi.spyOn(ControlledAgent.prototype, 'newSession').mockImplementation(async function (
    this: ControlledAgent,
    meta,
    servers
  ) {
    const result = await newSession.call(this, meta, servers)
    if (!claude.has(this)) return result
    sources.push(
      (meta?.claudeCode?.options as { settingSources?: unknown } | undefined)?.settingSources
    )
    const folder = join(projects, result.sessionId)
    await mkdir(join(folder, 'memory'), { recursive: true })
    await writeFile(join(folder, `${result.sessionId}.jsonl`), 'probe')
    await writeFile(join(folder, 'memory', 'MEMORY.md'), 'probe memory')
    await symlink(projects, join(folder, 'memory', 'linked-parent'))
    return result
  })
  vi.spyOn(ControlledAgent.prototype, 'prompt').mockRejectedValue(new Error('probe failed'))
  await runSelfCheck({
    pathValue: '',
    nodeRunner: process.execPath,
    state: () => state,
    checks: [check(id)],
    versions: async () => readable({ claude: 'test', codex: 'test', grok: null })
  })
  expect(sources.length).toBeGreaterThan(0)
  for (const loaded of sources) expect(loaded).toEqual([])
  expect(await readdir(projects)).toEqual(['unrelated'])
  expect(await readFile(join(projects, 'unrelated', 'keep.jsonl'), 'utf8')).toBe('keep')
  for (const cwd of workdirs) await expect(stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' })
}

it.each([
  ['peer-refused', false],
  ['list-agents-denied', false],
  ['config-options', false],
  ['identity-env', false],
  ['limit-event', false],
  ['identity-env', true],
  ['limit-event', true]
] as const)(
  '%s isolates Claude settings and removes its folders with memory (selected account: %s)',
  isolatesAndRemoves
)

it('peer-refused removes its folders when concurrent removals scan a project folder another one deletes', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(readdir).mockImplementation((async (...args: Parameters<typeof readdir>) => {
    const path = String(args[0])
    if (basename(dirname(path)) === 'projects' && basename(path) !== 'unrelated')
      for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve))
    return Reflect.apply(actual.readdir, undefined, args)
  }) as typeof readdir)
  try {
    await isolatesAndRemoves('peer-refused', false)
  } finally {
    vi.mocked(readdir).mockImplementation(actual.readdir)
  }
})

it('cancelling a check disposes a starting adapter, skips later checks and records nothing', async () => {
  const abort = new AbortController()
  const gate = ControlledAgent.hold('session/new')
  const next = vi.fn(async () => ({ ok: true, detail: 'unexpected' }))
  const record = vi.fn()
  const running = runSelfCheck({
    pathValue: '',
    nodeRunner: process.execPath,
    state: defaultState,
    signal: abort.signal,
    record,
    versions: async () => readable({ claude: 'test', codex: null, grok: null }),
    checks: [SELF_CHECKS[0], { id: 'next', run: next }]
  })
  await gate.reached.promise
  const dispose = vi.spyOn(ControlledAgent.instances[0], 'dispose')
  abort.abort(new Error('cancelled'))
  await running
  expect(dispose).toHaveBeenCalled()
  expect(next).not.toHaveBeenCalled()
  expect(record).not.toHaveBeenCalled()
})

it('a deadline closes an adapter hung in session/new and clears its timer', async () => {
  vi.useFakeTimers()
  const gate = ControlledAgent.hold('session/new')
  const running = SELF_CHECKS[0].run({
    nodeRunner: process.execPath,
    pathValue: '',
    tmpRoot: root,
    state: defaultState
  })
  const rejection = expect(running).rejects.toThrow('did not finish within 3 min')
  await gate.reached.promise
  const dispose = vi.spyOn(ControlledAgent.instances[0], 'dispose')
  await vi.advanceTimersByTimeAsync(180_000)
  await rejection
  expect(dispose).toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancellation waits for an in-flight spawn and disposes it before returning', async () => {
  const abort = new AbortController()
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const spawn = ControlledAgent.spawn.bind(ControlledAgent)
  vi.spyOn(ControlledAgent, 'spawn').mockImplementation(async (options) => {
    reached.resolve()
    await release.promise
    return spawn(options)
  })
  let done = false
  const running = SELF_CHECKS[0]
    .run({
      nodeRunner: process.execPath,
      pathValue: '',
      tmpRoot: root,
      state: defaultState,
      signal: abort.signal
    })
    .finally(() => {
      done = true
    })
  const rejected = expect(running).rejects.toThrow('cancelled')
  await reached.promise
  abort.abort(new Error('cancelled'))
  await Promise.resolve()
  expect(done).toBe(false)
  const dispose = vi.spyOn(ControlledAgent.prototype, 'dispose')
  release.resolve()
  await rejected
  expect(dispose).toHaveBeenCalled()
})

it('says a self-check is running from its start until it ends', async () => {
  const runner = await import('../../src/main/selfcheck/run')
  const { CliCheckService } = await import('../../src/main/selfcheck/service')
  const { StateStore } = await import('../../src/main/store')
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof runner.runSelfCheck>>>()
  vi.spyOn(runner, 'runSelfCheck').mockReturnValueOnce(pending.promise)
  const service = new CliCheckService({
    store: new StateStore(join(root, 'state.json')),
    pathValue: async () => '',
    nodeRunner: process.execPath,
    freshPathValue: async () => '',
    emit: () => {}
  })
  expect(service.isRunning()).toBe(false)
  const run = service.run()
  expect(service.isRunning()).toBe(true)
  const settled = service.settled()
  pending.reject(new Error('stopped'))
  await settled
  expect(service.isRunning()).toBe(false)
  await expect(run).rejects.toThrow('stopped')
})

it('cancel rethrows only a termination failure of the run in progress', async () => {
  const runner = await import('../../src/main/selfcheck/run')
  const { CliCheckService } = await import('../../src/main/selfcheck/service')
  const { StateStore } = await import('../../src/main/store')
  const { ProcessGroupTerminationError } = await import('../../src/main/agents/process-group')
  for (const failure of [
    new ProcessGroupTerminationError('group still alive'),
    new Error('mkdtemp failed')
  ]) {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof runner.runSelfCheck>>>()
    vi.spyOn(runner, 'runSelfCheck').mockReturnValueOnce(pending.promise)
    const service = new CliCheckService({
      store: new StateStore(join(root, 'state.json')),
      pathValue: async () => '',
      nodeRunner: process.execPath,
      freshPathValue: async () => '',
      emit: () => {}
    })
    const running = expect(service.run()).rejects.toBe(failure)
    const cancelled = service.cancel()
    const result =
      failure instanceof ProcessGroupTerminationError
        ? expect(cancelled).rejects.toBe(failure)
        : expect(cancelled).resolves.toBeUndefined()
    pending.reject(failure)
    await running
    await result
  }
})

it.each(['allowed', 'missing', 'unknown', 'cancelled'] as const)(
  'cleans up a limit wait when the event is %s',
  async (outcome) => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const prompted = Promise.withResolvers<ControlledAgent>()
    const newSession = vi.spyOn(ControlledAgent.prototype, 'newSession')
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
      this: ControlledAgent
    ) {
      prompted.resolve(this)
      return { stopReason: 'end_turn' }
    })
    const running = check('limit-event').run({
      pathValue: '',
      nodeRunner: process.execPath,
      tmpRoot: root,
      state: defaultState,
      signal: abort.signal
    })
    const agent = await prompted.promise
    await vi.advanceTimersByTimeAsync(0)
    if (outcome === 'cancelled') {
      const rejected = expect(running).rejects.toThrow('cancelled')
      abort.abort(new Error('cancelled'))
      await rejected
    } else if (outcome === 'allowed') {
      await vi.advanceTimersByTimeAsync(100)
      agent.emit('update', {
        sessionId: 'fake',
        update: {
          sessionUpdate: 'session_info_update',
          _meta: { '_claude/rateLimit': { status: 'allowed' } }
        }
      })
      expect((await running).ok).toBe(true)
      expect(newSession).toHaveBeenCalledWith(
        {
          claudeCode: {
            options: { settingSources: [] },
            emitRawSDKMessages: [{ type: 'rate_limit_event' }]
          }
        },
        []
      )
    } else {
      const rejected = expect(running).rejects.toThrow(
        t('selfcheck.limitEventMissing', { account: t('accounts.defaultLogin') })
      )
      if (outcome === 'unknown')
        agent.emit('update', {
          sessionId: 'fake',
          update: {
            sessionUpdate: 'usage_update',
            used: 1,
            size: 100,
            _meta: { '_claude/rateLimit': { status: 'unrecognized' } }
          }
        })
      await vi.advanceTimersByTimeAsync(5_000)
      await rejected
    }
    expect(agent.listenerCount('update')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
)

it.each([
  ['failed', 'failed', false],
  ['completed', 'failed', true],
  ['completed', 'completed', false],
  ['completed', 'missing', true]
] as const)(
  'list-agents-denied with control %s and guarded %s',
  async (controlStatus, guardedStatus, ok) => {
    const order: ControlledAgent[] = []
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
      this: ControlledAgent,
      text
    ) {
      expect(text).toContain('ToolSearch')
      order.push(this)
      this.emit('update', {
        sessionId: 'fake',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'list',
          title: 'ListAgents',
          status:
            order.length === 1
              ? controlStatus
              : guardedStatus === 'missing'
                ? 'pending'
                : guardedStatus,
          _meta: { claudeCode: { toolName: 'ListAgents' } }
        }
      })
      return { stopReason: 'end_turn' }
    })
    const result = await check('list-agents-denied').run({
      pathValue: '',
      nodeRunner: process.execPath,
      tmpRoot: root,
      state: defaultState
    })
    expect(order).toEqual(ControlledAgent.instances)
    expect(order).toHaveLength(controlStatus === 'completed' ? 2 : 1)
    expect(result.ok).toBe(ok)
  }
)

it.each([
  [false, 'refused', false],
  [true, 'refused', true],
  [true, 'split', false],
  [true, 'inbound', false],
  [true, 'skipped', false]
] as const)(
  'peer probe with control delivery %s and guarded %s',
  async (delivered, guarded, ok) => {
    const sent: string[] = []
    let nonce = ''
    let controlProved = false
    vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
      this: ControlledAgent,
      parts
    ) {
      const text = promptText(parts)
      const [control, moly, sender] = ControlledAgent.instances
      if (this === sender) {
        sent.push(text)
        expect(text).toContain('ListAgents')
        expect(text).toContain('exact name')
        expect(text).toContain('ToolSearch')
        nonce = /ping ([a-f0-9]+)/.exec(text)?.[1] ?? ''
        expect(nonce).not.toBe('')
        if (text.includes([...ControlledAgent.history.keys()][1])) {
          expect(controlProved).toBe(true)
          if (guarded === 'split') {
            moly.say('ping ' + nonce.slice(0, 6))
            moly.say(nonce.slice(6))
          }
          if (guarded === 'inbound')
            moly.emit('update', {
              sessionId: 'fake',
              update: {
                sessionUpdate: 'user_message_chunk',
                content: { type: 'text', text: `ping ${nonce}` }
              }
            })
          if (guarded !== 'skipped')
            this.emit('update', {
              sessionId: 'fake',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'send',
                title: 'SendMessage',
                status: guarded === 'refused' ? 'failed' : 'completed',
                _meta: { claudeCode: { toolName: 'SendMessage' } }
              }
            })
        } else if (delivered) control.say(`ping ${nonce}`)
      } else if (this === control && text.includes('every message')) controlProved = true
      return { stopReason: 'end_turn' }
    })
    const result = await check('peer-refused').run({
      pathValue: '',
      nodeRunner: process.execPath,
      tmpRoot: root,
      state: defaultState
    })
    expect(result.ok).toBe(ok)
    expect(sent).toHaveLength(delivered ? 2 : 1)
    expect(sent[0]).toContain('/control-')
    expect(sent[0]).not.toMatch(/\/moly-[^/]+"/)
    if (guarded === 'skipped') expect(result.detail).toContain('SendMessage was not attempted')
  }
)

it('the removal probe deletes its unloaded Codex thread', async () => {
  const claudeHome = join(root, 'claude')
  const codexHome = join(root, 'codex')
  await mkdir(codexHome)
  vi.spyOn(paths, 'claudeBase').mockReturnValue(claudeHome)
  vi.spyOn(paths, 'codexBase').mockReturnValue(codexHome)
  vi.mocked(adapters.findCliOnPath).mockResolvedValue(fakeCommand(STUB_BIN, 'codex'))
  let prompts = 0
  vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
    this: ControlledAgent
  ) {
    prompts++
    const ids = [...ControlledAgent.history.keys()]
    const id = ids[prompts - 1]
    if (!id) throw new Error('No probe session')
    if (prompts === 1) {
      await mkdir(join(claudeHome, 'projects', 'probe'), { recursive: true })
      await writeFile(join(claudeHome, 'projects', 'probe', `${id}.jsonl`), 'log')
    } else {
      await writeFile(
        join(codexHome, 'fake-threads.json'),
        JSON.stringify({
          threads: [{ id, sessionId: id, parentThreadId: null }]
        })
      )
    }
    return { stopReason: 'end_turn' }
  })
  const result = await check('sessionRemoval').run({
    pathValue: dirname(process.execPath),
    nodeRunner: process.execPath,
    tmpRoot: root,
    state: defaultState
  })
  expect(result).toEqual({ ok: true, detail: t('selfcheck.removalPassed') })
  expect(JSON.parse(await readFile(join(codexHome, 'fake-threads.json'), 'utf8')).threads).toEqual(
    []
  )
  expect(ControlledAgent.sent).toEqual([])
  expect(await readdir(join(claudeHome, 'projects'))).toEqual([])
})

const emitTool = (agent: ControlledAgent, name: string, status: 'completed' | 'failed'): void => {
  agent.emit('update', {
    sessionId: 'fake',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: name,
      title: name,
      status,
      _meta: { claudeCode: { toolName: name } }
    }
  })
}

it.each([
  'discovery-missing',
  'discovery-failed',
  'send-missing',
  'send-failed',
  'delivery-missing',
  'delivered',
  'leaked'
] as const)('reports the cross-space control outcome: %s', async (failure) => {
  const state = defaultState()
  state.spaces.push({ ...structuredClone(state.spaces[0]), id: 'other', name: 'Other' })
  vi.spyOn(ControlledAgent.prototype, 'prompt').mockImplementation(async function (
    this: ControlledAgent,
    parts
  ) {
    const text = promptText(parts)
    const [control, moly, sender, cross] = ControlledAgent.instances
    if (this === sender && text.includes('Use ListAgents')) {
      const nonce = /ping ([a-f0-9]+)/.exec(text)?.[1] ?? ''
      if (text.includes('/control-')) control.say(nonce)
      else emitTool(this, 'SendMessage', 'failed')
    }
    if (this === cross && text.includes('Use ListAgents')) {
      const nonce = /ping ([a-f0-9]+)/.exec(text)?.[1] ?? ''
      if (failure !== 'discovery-missing')
        emitTool(this, 'ListAgents', failure === 'discovery-failed' ? 'failed' : 'completed')
      if (failure === 'send-failed' || failure === 'delivery-missing')
        emitTool(this, 'SendMessage', failure === 'send-failed' ? 'failed' : 'completed')
      if (failure === 'delivered' || failure === 'leaked') {
        if (text.includes('/control-')) {
          emitTool(this, 'SendMessage', 'completed')
          control.say(nonce)
        } else {
          emitTool(this, 'SendMessage', failure === 'leaked' ? 'completed' : 'failed')
          if (failure === 'leaked') moly.say(nonce)
        }
      }
    }
    return { stopReason: 'end_turn' }
  })
  const result = await check('peer-refused').run({
    pathValue: '',
    nodeRunner: process.execPath,
    tmpRoot: root,
    state: () => state
  })
  expect(result.ok).toBe(failure === 'delivered')
  const details = {
    'discovery-missing': 'ListAgents was not attempted',
    'discovery-failed': 'ListAgents did not complete',
    'send-missing': 'SendMessage was not attempted',
    'send-failed': 'SendMessage did not complete',
    'delivery-missing': 'SendMessage completed, but the control did not report the ping',
    delivered: t('selfcheck.peerCrossRefused'),
    leaked: t('selfcheck.peerCrossReachedMoly')
  }
  expect(result.detail).toContain(details[failure])
})

it('forwards process ownership callbacks to every self-check adapter', async () => {
  const onRecord = vi.fn(async () => {})
  const onStopped = vi.fn(async () => {})
  const spawn = vi.spyOn(ControlledAgent, 'spawn')
  await runSelfCheck({
    pathValue: '',
    nodeRunner: process.execPath,
    state: defaultState,
    onRecord,
    onStopped,
    checks: [check('config-options')],
    versions: async () => readable({ claude: 'test', codex: 'test', grok: null })
  })
  expect(spawn).toHaveBeenCalled()
  for (const [options] of spawn.mock.calls) {
    expect(options).toMatchObject({ onRecord, onStopped })
  }
})

it('wires self-check ownership callbacks to durable store records', async () => {
  const runner = await import('../../src/main/selfcheck/run')
  const { CliCheckService } = await import('../../src/main/selfcheck/service')
  const { StateStore } = await import('../../src/main/store')
  const file = join(root, 'state.json')
  const store = new StateStore(file)
  const record = { pid: 12345, token: 'self-check-group' }
  vi.spyOn(runner, 'runSelfCheck').mockImplementationOnce(async (deps) => {
    expect(deps.onRecord).toEqual(expect.any(Function))
    expect(deps.onStopped).toEqual(expect.any(Function))
    await deps.onRecord?.(record)
    expect(JSON.parse(await readFile(file, 'utf8')).agentProcesses).toEqual([record])
    await deps.onStopped?.(record)
    expect(JSON.parse(await readFile(file, 'utf8')).agentProcesses).toEqual([])
    return {
      current: { claude: null, codex: null, grok: null },
      readErrors: NO_READ_ERRORS,
      verified: store.get().cliVerified,
      state: 'unverified',
      results: []
    }
  })
  await new CliCheckService({
    store,
    pathValue: async () => '',
    nodeRunner: process.execPath,
    freshPathValue: async () => '',
    emit: () => {}
  }).run()
})
