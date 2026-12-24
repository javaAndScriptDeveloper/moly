import { paths } from '../../src/main/paths'
import { findConnectionByToken } from '../../src/main/outside-apps/connections'
import { LinearAccounts } from '../../src/main/linear/accounts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { registerIpc, type IpcDeps } from '../../src/main/ipc'
import { McpChanges } from '../../src/main/mcp-changes'
import { ThemeService } from '../../src/main/theme'
import { StateStore } from '../../src/main/store'
import { launchKey } from '../../src/main/launch'
import { sessionOf, taskOf } from '../fixtures/session'
import { EMPTY_IDENTITY } from '../../src/shared/types'
import { t } from '../../src/renderer/src/strings/t'

const mocks = vi.hoisted(() => ({
  openExternal: vi.fn<() => Promise<void>>(),
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  write: vi.fn<(service: string, account: string, value: string) => Promise<void>>(),
  read: vi.fn(async () => 'tok-1'),
  del: vi.fn<(service: string, account: string) => Promise<void>>(),
  plugins: vi.fn(async () => [{ id: 'one', enabledInBase: true }]),
  configMode: vi.fn(),
  scopeSkills: vi.fn(async () => ({ changed: 1, skipped: 0, kept: 0, failed: [] })),
  flows: vi.fn(async () => [{ id: 'flow', name: 'Build', skills: [], kind: 'code' }]),
  commandCounts: vi.fn(() => [
    {
      command: 'overview',
      plain: 1,
      orchestrator: 2,
      planner: 3,
      checker: 4,
      errors: 5,
      refusals: 6,
      toolUnavailable: 7
    }
  ]),
  changeSettings: vi.fn(async () => {}),
  deleteSkillFlow: vi.fn(async () => {})
}))
vi.mock('../../src/main/skills/skill-flows', () => ({ readSkillFlows: mocks.flows }))
vi.mock('../../src/main/space-isolation', async (original) => ({
  ...(await original<object>()),
  setConfigMode: mocks.configMode
}))
vi.mock('electron', () => ({
  app: {},
  shell: { openExternal: mocks.openExternal },
  BrowserWindow: {},
  dialog: {},
  ipcMain: {
    handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, handler)
  }
}))
vi.mock('../../src/main/secrets/owned', () => ({
  writeSecret: mocks.write,
  readSecret: mocks.read,
  deleteSecret: mocks.del
}))
vi.mock('../../src/main/plugins', async (original) => ({
  ...(await original<object>()),
  listInstalledPlugins: mocks.plugins
}))
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os')>()
  return { ...actual, homedir: vi.fn(actual.homedir) }
})
const dirs: string[] = []
const stores: StateStore[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) await store.flush().catch(() => undefined)
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  dirs.length = 0
  vi.clearAllMocks()
})
function setup(): {
  store: StateStore
  spaceId: string
  filePath: string
  call: (method: string, ...args: unknown[]) => Promise<unknown>
  refreshIdentities: ReturnType<typeof vi.fn>
  createTask: ReturnType<typeof vi.fn>
  createSession: ReturnType<typeof vi.fn>
  notice: ReturnType<typeof vi.fn>
  snapshot: ReturnType<typeof vi.fn>
  softRestart: ReturnType<typeof vi.fn>
  retryMolyUpdate: ReturnType<typeof vi.fn>
} {
  const dir = mkdtempSync(join(tmpdir(), 'settings-ipc-'))
  dirs.push(dir)
  const filePath = join(dir, 'state.json')
  const store = new StateStore(filePath)
  stores.push(store)
  const spaceId = store.get().spaces[0].id
  store.update((state) => {
    state.projects.push({
      id: 'p',
      name: 'Project',
      slug: 'project',
      repoPath: dir,
      spaceId,
      secrets: [],
      overrides: {}
    })
  })
  const frame = {}
  const refreshIdentities = vi.fn()
  const createTask = vi.fn().mockResolvedValue({ session: sessionOf('new') })
  const createSession = vi.fn().mockResolvedValue({ session: sessionOf('new') })
  const notice = vi.fn()
  const snapshot = vi.fn(() => null)
  const softRestart = vi.fn(async () => {})
  const retryMolyUpdate = vi.fn(async () => {})
  registerIpc({
    softRestart,
    retryMolyUpdate,
    commandStats: { today: mocks.commandCounts },
    installedVersion: () => 'bbbbbbb',
    readyUpdate: () => null,
    skills: {
      api: { saveSkillFlow: async () => {}, deleteSkillFlow: mocks.deleteSkillFlow },
      setScopeSkills: mocks.scopeSkills
    },
    orchestrators: {
      all: () => [
        { projectId: 'p', settings: { planChecks: 'Build', taskChecks: 'Other' } },
        { projectId: 'q', settings: { planChecks: null, taskChecks: 'Build' } },
        { projectId: 'none', settings: { planChecks: null, taskChecks: null } },
        { projectId: 'old', readOnly: true, settings: { planChecks: null, taskChecks: 'Build' } }
      ]
    },
    orchestratorWork: { changeSettings: mocks.changeSettings },
    linearAccounts: new LinearAccounts({ store, refreshIdentities }),
    store,
    mcp: new McpChanges({ store, refreshIdentities }),
    theme: new ThemeService({
      store,
      emit: () => {},
      native: {
        themeSource: 'system',
        shouldUseDarkColors: false,
        on: () => {},
        removeListener: () => {}
      }
    }),
    manager: {
      refreshIdentities,
      createTask,
      createSession,
      notice,
      getPendingAttention: () => ({ requests: [], errors: {}, steering: {}, runningPolicies: {} })
    },
    switchController: {
      pendingOffers: () => ({ s: { fromAccountId: 'a', toAccountId: 'b', usedPct: 99 } })
    },
    limits: { snapshot, exhaustedUntil: () => null },
    window: { isDestroyed: () => false, webContents: { id: 1, mainFrame: frame } }
  } as unknown as IpcDeps)
  const call = async (method: string, ...args: unknown[]): Promise<unknown> => {
    const handler = mocks.handlers.get(`moly:${method}`)
    if (!handler) throw new Error(`Missing handler: ${method}`)
    return handler({ sender: { id: 1, mainFrame: frame }, senderFrame: frame }, ...args)
  }
  return {
    store,
    spaceId,
    filePath,
    call,
    refreshIdentities,
    createTask,
    createSession,
    notice,
    snapshot,
    softRestart,
    retryMolyUpdate
  }
}
it('updates identity, drops inherited overrides and refreshes running identity views', async () => {
  const { call, store, spaceId, refreshIdentities } = setup()
  await call('updateSpaceIdentity', spaceId, { ...EMPTY_IDENTITY, commitEmail: 'pet@example.com' })
  await call('updateProjectOverrides', 'p', {
    commitEmail: null,
    claudeAccountIds: [],
    commitName: 'Pet'
  })
  expect(store.get().spaces[0].identity.commitEmail).toBe('pet@example.com')
  expect(store.get().projects[0].overrides).toEqual({ commitName: 'Pet' })
  expect(refreshIdentities).toHaveBeenCalledTimes(2)
  await expect(
    call('updateSpaceIdentity', spaceId, { ...EMPTY_IDENTITY, claudeAccountIds: ['missing'] })
  ).rejects.toThrow('Unknown Claude account')
})
it('returns only MCP refs and secret presence; removal clears every assignment and its Keychain items', async () => {
  const { call, store, spaceId } = setup()
  const result = await call('saveMcpServer', {
    server: { name: 'linear', transport: 'http', url: 'https://example.com' },
    secrets: { header: 'tok-1' }
  })
  expect(JSON.stringify(result)).not.toContain('tok-1')
  const server = store.get().mcpServers[0]
  if (server.transport !== 'http') throw new Error('Expected HTTP')
  expect(server.headerSecretRef).toBe(`molylab:mcp-server:${server.id}:1`)
  expect(mocks.write).toHaveBeenCalledWith(server.headerSecretRef, 'header', 'tok-1')
  expect(await call('mcpSecretStatus', server.id)).toEqual({ header: true, env: {} })
  await call('assignMcpServer', { spaceId }, server.id, true)
  await call('assignMcpServer', { projectId: 'p' }, server.id, false)
  expect(store.get().spaces[0].mcpServerIds).toEqual([server.id])
  await call('removeMcpServer', server.id)
  expect(store.get().mcpServers).toEqual([])
  expect(store.get().spaces[0].mcpServerIds).toEqual([])
  expect(store.get().projects[0].overrides).toEqual({})
  expect(mocks.del).toHaveBeenCalledWith(server.headerSecretRef, 'header')
})

it('assigns a server through the serialized MCP queue and marks sessions stale', async () => {
  const { call, store, spaceId, refreshIdentities, filePath } = setup()
  await call('saveMcpServer', { server: { name: 'one', transport: 'stdio', command: 'one' } })
  const id = store.get().mcpServers[0].id
  refreshIdentities.mockClear()
  await call('assignMcpServer', { spaceId }, id, true)
  expect(refreshIdentities).toHaveBeenCalledTimes(1)
  expect(new StateStore(filePath).get().spaces[0].mcpServerIds).toEqual([id])
  await expect(call('assignMcpServer', { spaceId }, 'gone', true)).rejects.toThrow(
    'Unknown MCP server: gone'
  )
  await expect(call('assignMcpServer', { spaceId }, id, 'yes')).rejects.toThrow()
  expect(store.get().spaces[0].mcpServerIds).toEqual([id])
})
it('serializes MCP changes without losing identity updates while Keychain is pending', async () => {
  const { call, store, spaceId } = setup()
  let release = (): void => {}
  const started = Promise.withResolvers<void>()
  mocks.write.mockImplementationOnce(() => {
    started.resolve()
    return new Promise<void>((resolve) => {
      release = resolve
    })
  })
  const first = call('saveMcpServer', {
    server: { name: 'one', transport: 'stdio', command: 'one' },
    secrets: { env: { TOKEN: 'tok-1' } }
  })
  await started.promise
  const second = call('saveMcpServer', {
    server: { name: 'two', transport: 'stdio', command: 'two' }
  })
  await call('updateSpaceIdentity', spaceId, { ...EMPTY_IDENTITY, commitName: 'Pet' })
  release()
  await Promise.all([first, second])
  expect(store.get().mcpServers.map(({ name }) => name)).toEqual(['one', 'two'])
  expect(store.get().spaces[0].identity.commitName).toBe('Pet')
})
it('lists plugins and rejects unknown overlay ids', async () => {
  const { call, store, spaceId } = setup()
  expect(await call('listPlugins')).toEqual([{ id: 'one', enabledInBase: true }])
  await call('setSpacePlugins', spaceId, { enabled: [], disabled: ['one'] })
  expect(store.get().spaces[0].plugins.disabled).toEqual(['one'])
  await expect(
    call('setSpacePlugins', spaceId, { enabled: ['typo'], disabled: [] })
  ).rejects.toThrow('Unknown plugin id')
})

it('reads plugins for a space with its own set from that set, not from All spaces', async () => {
  const { call, store, spaceId } = setup()
  expect(await call('listPlugins', spaceId)).toEqual([{ id: 'one', enabledInBase: true }])
  expect(mocks.plugins).toHaveBeenLastCalledWith()
  store.update((draft) => {
    draft.spaces[0].configMode = 'own'
  })
  await expect(call('listPlugins', spaceId)).rejects.toThrow(t('isolatedSpace.noOwnSet'))
  store.update((draft) => {
    draft.spaces[0].ownConfigDir = '/sets/pet'
  })
  await call('listPlugins', spaceId)
  expect(mocks.plugins).toHaveBeenLastCalledWith('/sets/pet/claude')
})

it('gives a following space its own set first, then switches the pack’s plugin and skills there', async () => {
  const { call, store, spaceId } = setup()
  const note = t('ownSet.skippedEntry', { path: 'claude/skills/loop' })
  mocks.configMode.mockImplementation(async (_deps, id: string) => ({
    state: store.update((draft) => {
      const space = draft.spaces.find((candidate) => candidate.id === id)
      if (space) Object.assign(space, { configMode: 'own', ownConfigDir: '/sets/pet' })
    }),
    notes: [note]
  }))
  const scope = { kind: 'space', spaceId }
  expect(await call('setPlaceSkills', scope, ['alpha'], 'one', false)).toEqual({
    changed: 1,
    skipped: 0,
    kept: 0,
    failed: [],
    notes: [note]
  })
  expect(mocks.configMode).toHaveBeenCalledWith(expect.anything(), spaceId, {
    mode: 'own',
    from: 'base'
  })
  expect(store.get().spaces[0].plugins).toEqual({ enabled: [], disabled: ['one'] })
  expect(mocks.scopeSkills).toHaveBeenCalledWith(scope, ['alpha'], false)
  expect(await call('setPlaceSkills', scope, [], 'one', true)).toMatchObject({ notes: [] })
  expect(mocks.configMode).toHaveBeenCalledOnce()
  expect(store.get().spaces[0].plugins).toEqual({ enabled: ['one'], disabled: [] })
  await expect(call('setPlaceSkills', { kind: 'base' }, [], 'one', true)).rejects.toThrow(
    t('skills.pluginPerSpace')
  )
  await call('setPlaceSkills', { kind: 'project', projectId: 'p' }, ['alpha'], null, true)
  expect(mocks.scopeSkills).toHaveBeenLastCalledWith(
    { kind: 'project', projectId: 'p' },
    ['alpha'],
    true
  )
})

it('rejects MCP choices in identity overrides and preserves the project ones', async () => {
  const { call, store } = setup()
  await call('saveMcpServer', {
    server: { name: 'project', transport: 'stdio', command: 'server' }
  })
  await call('assignMcpServer', { projectId: 'p' }, store.get().mcpServers[0].id, true)
  const mcpOverlay = store.get().projects[0].overrides.mcpOverlay
  await expect(
    call('updateProjectOverrides', 'p', { mcpOverlay: { enabled: [], disabled: [] } })
  ).rejects.toThrow('overrides.mcpOverlay')
  await call('updateProjectOverrides', 'p', { commitName: 'Pet' })
  expect(store.get().projects[0].overrides).toEqual({ commitName: 'Pet', mcpOverlay })
})

it('does not publish failed secret writes and allows the next save to proceed', async () => {
  const { call, store } = setup()
  const published = vi.fn()
  store.onChange(published)
  mocks.write.mockRejectedValueOnce(new Error('Keychain did not answer'))
  const input = {
    server: { name: 'one', transport: 'http', url: 'https://example.com' },
    secrets: { header: 'tok-1' }
  }
  await expect(call('saveMcpServer', input)).rejects.toThrow('Keychain did not answer')
  expect(published).not.toHaveBeenCalled()
  expect(store.get().mcpServers).toEqual([])
  await call('saveMcpServer', input)
  expect(published).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(published.mock.calls)).not.toContain('tok-1')
})

it('reads secret presence from the server’s own item even if stored refs were edited', async () => {
  const { call, store } = setup()
  store.update((draft) => {
    draft.mcpServers.push({
      id: 'm',
      name: 'one',
      transport: 'stdio',
      command: 'server',
      envSecretRefs: { TOKEN: 'foreign-service' }
    })
  })
  expect(await call('mcpSecretStatus', 'm')).toEqual({
    header: null,
    env: { TOKEN: true }
  })
  expect(mocks.read).toHaveBeenCalledWith('molylab:mcp-server:m', 'env:TOKEN')
})

it('rejects settings requests from another frame before Keychain access', () => {
  setup()
  const handler = mocks.handlers.get('moly:saveMcpServer')
  expect(handler).toBeDefined()
  expect(() =>
    handler?.(
      { sender: { id: 1, mainFrame: {} }, senderFrame: {} },
      { server: { name: 'one', transport: 'stdio', command: 'server' } }
    )
  ).toThrow('IPC from an untrusted frame')
  expect(mocks.write).not.toHaveBeenCalled()
})

it('commits appearance and the remaining settings in one publication', async () => {
  const { call, store } = setup()
  const changed = vi.fn()
  store.onChange(changed)
  await call('updateSettings', { appearance: 'dark', keepAwake: 'off' })
  expect(changed).toHaveBeenCalledTimes(1)
  expect(changed.mock.calls[0][0].settings).toMatchObject({ appearance: 'dark', keepAwake: 'off' })
  changed.mockClear()
  await call('updateSettings', { appearance: 'light' })
  expect(changed).toHaveBeenCalledTimes(1)
})

function fakeKeychain(): Map<string, string> {
  const items = new Map<string, string>()
  mocks.write.mockImplementation(async (service: string, account: string, value: string) => {
    items.set(`${service}|${account}`, value)
  })
  mocks.del.mockImplementation(async (service: string, account: string) => {
    items.delete(`${service}|${account}`)
  })
  return items
}

it('secret replacement changes the launch key, retires only replaced credentials and keeps blank secrets', async () => {
  const items = fakeKeychain()
  const { call, store, spaceId } = setup()
  store.update((state) => {
    state.tasks.push(taskOf('t', { projectId: 'p' }))
    state.sessions.push(sessionOf('s', { taskId: 't' }))
  })
  await call('saveMcpServer', {
    server: { name: 'one', transport: 'stdio', command: 'node' },
    secrets: { env: { REPLACED: 'tok-1', TOKEN: 'tok-2' } }
  })
  const original = store.get().mcpServers[0]
  if (original.transport !== 'stdio') throw new Error('Expected stdio')
  await call('assignMcpServer', { spaceId }, original.id, true)
  const key = launchKey(store.get(), 's', () => true)
  await call('saveMcpServer', {
    server: { id: original.id, name: 'one', transport: 'stdio', command: 'node' },
    secrets: { env: { REPLACED: 'tok-3', TOKEN: '' } }
  })
  const saved = store.get().mcpServers[0]
  if (saved.transport !== 'stdio') throw new Error('Expected stdio')
  expect(launchKey(store.get(), 's', () => true)).not.toBe(key)
  expect(items.get(`${saved.envSecretRefs?.REPLACED}|env:REPLACED`)).toBe('tok-3')
  expect(items.has(`${original.envSecretRefs?.REPLACED}|env:REPLACED`)).toBe(false)
  expect(items.get(`${saved.envSecretRefs?.TOKEN}|env:TOKEN`)).toBe('tok-2')
})

it.each(['save', 'remove', 'partial-write'] as const)(
  '%s failure preserves the old configuration and credentials',
  async (mode) => {
    const items = fakeKeychain()
    const { call, store, filePath } = setup()
    await call('saveMcpServer', {
      server: { name: 'one', transport: 'stdio', command: 'node' },
      secrets: { env: { REPLACED: 'tok-1', TOKEN: 'tok-2' } }
    })
    const before = store.get()
    const oldItems = new Map(items)
    const server = before.mcpServers[0]
    if (mode === 'partial-write') {
      mocks.write.mockImplementationOnce(
        async (service: string, account: string, value: string) => {
          items.set(`${service}|${account}`, value)
        }
      )
      mocks.write.mockRejectedValueOnce(new Error('write failed'))
    } else mkdirSync(`${filePath}.tmp`)
    const operation =
      mode === 'remove'
        ? call('removeMcpServer', server.id)
        : call('saveMcpServer', {
            server: { id: server.id, name: 'one', transport: 'stdio', command: 'node' },
            secrets: { env: { REPLACED: 'tok-3', TOKEN: 'tok-4' } }
          })
    await expect(operation).rejects.toThrow()
    expect(store.get()).toEqual(before)
    expect(items).toEqual(oldItems)
    expect(new StateStore(filePath).get()).toEqual(before)
  }
)

it('commits removal before cleanup and reports cleanup failure explicitly', async () => {
  fakeKeychain()
  const { call, store, refreshIdentities } = setup()
  await call('saveMcpServer', {
    server: { name: 'one', transport: 'http', url: 'https://example.com' },
    secrets: { header: 'tok-1' }
  })
  const server = store.get().mcpServers[0]
  const locked = new Error('locked')
  mocks.del.mockImplementationOnce(async () => {
    expect(store.get().mcpServers).toEqual([])
    throw locked
  })
  const removal = call('removeMcpServer', server.id)
  await expect(removal).rejects.toThrow(
    'MCP settings were saved, but unused credentials could not be removed from Keychain'
  )
  await expect(removal).rejects.toHaveProperty('cause.errors', [locked])
  expect(store.get().mcpServers).toEqual([])
  expect(refreshIdentities).toHaveBeenCalledTimes(2)
})

it('removal deletes the server’s own item when a stored ref names another server', async () => {
  const { call, store } = setup()
  const base = 'molylab:mcp-server:m'
  store.update((state) => {
    state.mcpServers = [
      {
        id: 'm',
        name: 'one',
        transport: 'http',
        url: 'https://example.com',
        headerSecretRef: 'molylab:mcp:foreign:m'
      }
    ]
  })
  await call('removeMcpServer', 'm')
  expect(mocks.del).toHaveBeenCalledExactlyOnceWith(base, 'header')
})

it('reports rollback cleanup failure and a retry saves the replacement', async () => {
  const items = fakeKeychain()
  const { call, store, filePath } = setup()
  const server = { name: 'one', transport: 'http', url: 'https://example.com' }
  await call('saveMcpServer', { server, secrets: { header: 'tok-1' } })
  const before = store.get().mcpServers[0]
  mkdirSync(`${filePath}.tmp`)
  mocks.del.mockRejectedValueOnce(new Error('locked'))
  const input = { server: { ...server, id: before.id }, secrets: { header: 'tok-2' } }
  await expect(call('saveMcpServer', input)).rejects.toThrow(
    'Existing credentials are intact, but staged credentials could not be removed'
  )
  expect(store.get().mcpServers[0]).toEqual(before)
  if (before.transport !== 'http') throw new Error('Expected HTTP')
  expect(items.get(`${before.headerSecretRef}|header`)).toBe('tok-1')
  rmSync(`${filePath}.tmp`, { recursive: true })
  await call('saveMcpServer', input)
  const saved = store.get().mcpServers[0]
  if (saved.transport !== 'http') throw new Error('Expected HTTP')
  expect(new StateStore(filePath).get().mcpServers[0]).toEqual(saved)
  expect(items.get(`${saved.headerSecretRef}|header`)).toBe('tok-2')
})

it('a subscriber failure after commit still marks sessions stale and retires the replaced credential', async () => {
  const items = fakeKeychain()
  const { call, store, filePath, refreshIdentities } = setup()
  const server = { name: 'one', transport: 'http', url: 'https://example.com' }
  await call('saveMcpServer', { server, secrets: { header: 'tok-1' } })
  const original = store.get().mcpServers[0]
  if (original.transport !== 'http') throw new Error('Expected HTTP')
  store.onChange(() => {
    throw new Error('subscriber failed')
  })
  await expect(
    call('saveMcpServer', {
      server: { ...server, id: original.id },
      secrets: { header: 'tok-2' }
    })
  ).rejects.toThrow('subscriber failed')
  const saved = store.get().mcpServers[0]
  if (saved.transport !== 'http') throw new Error('Expected HTTP')
  expect(refreshIdentities).toHaveBeenCalledTimes(2)
  expect(items.has(`${original.headerSecretRef}|header`)).toBe(false)
  expect(items.get(`${saved.headerSecretRef}|header`)).toBe('tok-2')
  expect(new StateStore(filePath).get().mcpServers[0]).toEqual(saved)
})

it.each(['space', 'project'] as const)(
  'stores an expanded SSH file path and refuses directories in %s identity',
  async (scope) => {
    const { call, store, spaceId, filePath } = setup()
    const home = dirname(filePath)
    const key = join(home, 'key')
    writeFileSync(key, '')
    const method = scope === 'space' ? 'updateSpaceIdentity' : 'updateProjectOverrides'
    const id = scope === 'space' ? spaceId : 'p'
    const identity = { ...EMPTY_IDENTITY }
    if (scope === 'project')
      for (const field of ['linearAccountId', 'jiraAccountId', 'higgsfieldAccountId'])
        Reflect.deleteProperty(identity, field)
    vi.mocked(homedir).mockReturnValueOnce(home)
    await call(method, id, { ...identity, sshKeyPath: '~/key' })
    await store.flush()
    const saved = new StateStore(filePath).get()
    expect(
      scope === 'space'
        ? saved.spaces[0].identity.sshKeyPath
        : saved.projects[0].overrides.sshKeyPath
    ).toBe(key)
    const before = store.get()
    await expect(call(method, id, { ...identity, sshKeyPath: home })).rejects.toThrow(
      'SSH key is not a file'
    )
    expect(store.get()).toEqual(before)
  }
)

it('deleting the flow chosen for new sessions clears the choice; deleting another keeps it', async () => {
  const { call, store } = setup()
  await call('updateSettings', { newSessionSkillFlowId: 'flow' })
  await call('deleteSkillFlow', 'other')
  expect(store.get().settings.newSessionSkillFlowId).toBe('flow')
  await call('deleteSkillFlow', 'flow')
  expect(store.get().settings.newSessionSkillFlowId).toBeNull()
})

it('deleting a flow sets the orchestrator checks that named it back to None', async () => {
  const { call } = setup()
  await call('deleteSkillFlow', 'flow')
  expect(mocks.changeSettings.mock.calls).toEqual([
    ['p', { planChecks: null }],
    ['q', { taskChecks: null }]
  ])
  await call('deleteSkillFlow', 'other')
  expect(mocks.changeSettings).toHaveBeenCalledTimes(2)
})

it('renaming a flow points the orchestrator checks at the new name; saving it unrenamed changes none', async () => {
  const { call } = setup()
  await call('saveSkillFlow', { id: 'flow', name: 'Build', skills: [] })
  expect(mocks.changeSettings).not.toHaveBeenCalled()
  await call('saveSkillFlow', { id: 'flow', name: ' Ship ', skills: [], kind: 'plan' })
  expect(mocks.changeSettings.mock.calls).toEqual([
    ['p', { planChecks: 'Ship' }],
    ['q', { taskChecks: 'Ship' }]
  ])
  await call('saveSkillFlow', { id: 'new', name: 'Fresh', skills: [] })
  expect(mocks.changeSettings).toHaveBeenCalledTimes(2)
})

it('a project whose checks cannot change does not stop the others, and the preset stays', async () => {
  const { call } = setup()
  mocks.changeSettings.mockRejectedValueOnce(new Error('board is busy'))
  await expect(call('deleteSkillFlow', 'flow')).rejects.toThrow('board is busy')
  expect(mocks.changeSettings).toHaveBeenCalledTimes(2)
  expect(mocks.deleteSkillFlow).not.toHaveBeenCalled()
})

it('saves the default merge policy and flow for new sessions and refuses per-space ones or agent cap', async () => {
  const { call, store, spaceId } = setup()
  await call('updateSettings', { mergePolicy: 'manual', newSessionSkillFlowId: 'flow' })
  expect(store.get().settings).toMatchObject({
    mergePolicy: 'manual',
    newSessionSkillFlowId: 'flow'
  })
  await expect(call('updateSpace', spaceId, { skillFlowId: 'flow' })).rejects.toThrow()
  expect(store.get().spaces[0]).not.toHaveProperty('skillFlowId')
  await expect(call('updateSpace', spaceId, { mergePolicy: 'direct' })).rejects.toThrow()
  expect(store.get().spaces[0]).not.toHaveProperty('mergePolicy')
  await expect(call('updateSpace', spaceId, { maxConcurrentAgents: 1 })).rejects.toThrow()
  expect(store.get().spaces[0]).not.toHaveProperty('maxConcurrentAgents')
})

it('saves and resets the project merge policy without losing identity or MCP overrides', async () => {
  const { store, call } = setup()
  const mcpOverlay = { enabled: ['m'], disabled: [] }
  store.update((state) => {
    state.projects[0].overrides = { commitName: 'Pet', mcpOverlay }
  })
  await call('updateProjectOverrides', 'p', { mergePolicy: 'manual' })
  expect(store.get().projects[0].overrides).toEqual({
    commitName: 'Pet',
    mcpOverlay,
    mergePolicy: 'manual'
  })
  await call('updateProjectOverrides', 'p', { commitName: 'Work' })
  expect(store.get().projects[0].overrides.mergePolicy).toBe('manual')
  await call('updateProjectOverrides', 'p', { mergePolicy: null })
  expect(store.get().projects[0].overrides).toEqual({ commitName: 'Work', mcpOverlay })
})

it('saves and resets the local merge choice without losing other overrides', async () => {
  const { store, call } = setup()
  store.update((state) => {
    state.projects[0].overrides = { commitName: 'Pet', mergePolicy: 'manual' }
  })
  await call('updateProjectOverrides', 'p', { localMerge: 'merge' })
  expect(store.get().projects[0].overrides).toEqual({
    commitName: 'Pet',
    mergePolicy: 'manual',
    localMerge: 'merge'
  })
  await call('updateProjectOverrides', 'p', { commitName: 'Work' })
  expect(store.get().projects[0].overrides.localMerge).toBe('merge')
  await call('updateProjectOverrides', 'p', { localMerge: null })
  expect(store.get().projects[0].overrides).toEqual({ commitName: 'Work', mergePolicy: 'manual' })
})

it('checks the sender of every handler before parsing arguments or invoking services', () => {
  setup()
  const mainFrame = {}
  for (const [channel, handler] of mocks.handlers) {
    expect(channel).toMatch(/^moly:/)
    expect(() => handler({ sender: { id: 2, mainFrame }, senderFrame: mainFrame })).toThrow(
      'IPC from an untrusted frame'
    )
  }
})

it('Linear IPC reports setup and rejects malformed account operations without writing secrets', async () => {
  const { call, spaceId } = setup()
  expect(await call('linearSetup', spaceId)).toMatchObject({ account: null, ready: false })
  await expect(call('linearSetup', 'unknown')).rejects.toThrow('Unknown space')
  await expect(call('addLinearAccount', 'x'.repeat(1025))).rejects.toThrow('Invalid key')
  await expect(call('removeLinearAccount', 'unknown')).rejects.toThrow('Unknown Linear account')
  expect(mocks.write).not.toHaveBeenCalled()
})

it('merges partial switching and notification edits against current settings', async () => {
  const { call, store } = setup()
  await call('updateSettings', { switching: { thresholdPct: 15 } })
  await call('updateSettings', { switching: { autoSwitchSameVendor: true } })
  await call('updateSettings', { notifications: { waiting: false } })
  await call('updateSettings', { notifications: { finished: false } })
  expect(store.get().settings.switching).toEqual({
    thresholdPct: 15,
    autoSwitchSameVendor: true,
    autoContinueAtReset: true
  })
  expect(store.get().settings.notifications).toEqual({
    waiting: false,
    finished: false,
    limits: true,
    spawned: true,
    scheduled: true
  })
  for (const switching of [
    { thresholdPct: 101 },
    { thresholdPct: null },
    { autoSwitchSameVendor: 1 },
    { unknown: true }
  ])
    await expect(call('updateSettings', { switching })).rejects.toThrow()
  await expect(call('updateSettings', { notifications: { waiting: 1 } })).rejects.toThrow()
})

it('includes undismissed switch offers in the startup attention snapshot', async () => {
  const { call } = setup()
  expect(await call('getPendingAttention')).toMatchObject({
    switchOffers: { s: { fromAccountId: 'a', toAccountId: 'b', usedPct: 99 } }
  })
})

it('rejects an invalid strictHomeLinks entry with its error and saves a valid list', async () => {
  const { call, store } = setup()
  await expect(call('updateSettings', { strictHomeLinks: ['.nvm', '.zshrc'] })).rejects.toThrow(
    'Shell startup files are never shared in strict mode'
  )
  await expect(call('updateSettings', { strictHomeLinks: ['../etc'] })).rejects.toThrow(
    'Enter a path inside your home folder'
  )
  await call('updateSettings', { strictHomeLinks: ['.nvm', '.deno'] })
  expect(store.get().settings.strictHomeLinks).toEqual(['.nvm', '.deno'])
})

it('remembers selection without broadcasting state and persists it after flush', async () => {
  const { store, call, filePath, spaceId } = setup()
  const published = vi.fn()
  store.onChange(published)
  const selection = { spaceId, sessionId: 'session', taskId: 'task' }
  expect(await call('rememberSelection', selection)).toBeUndefined()
  expect(store.get().settings).toMatchObject({ spaceId, boardSelected: false })
  await store.flush()
  expect(published).not.toHaveBeenCalled()
  expect(new StateStore(filePath).get().settings).toMatchObject({ spaceId, boardSelected: false })
})

it('saves name, icon and color together and preserves the old look on an invalid name', async () => {
  const { store, spaceId, filePath, call } = setup()
  const slug = store.get().spaces[0].slug
  await call('updateSpace', spaceId, { name: 'Personal', icon: 'paw', color: 8 })
  expect(store.get().spaces[0]).toMatchObject({ name: 'Personal', icon: 'paw', color: 8, slug })
  await expect(
    call('updateSpace', spaceId, { name: ' ', icon: 'moon', color: 2 })
  ).rejects.toThrow()
  expect(store.get().spaces[0]).toMatchObject({ name: 'Personal', icon: 'paw', color: 8 })
  await store.flush()
  expect(new StateStore(filePath).get().spaces[0]).toMatchObject({
    name: 'Personal',
    icon: 'paw',
    color: 8
  })
})

it('reports a localized browser error when opening an external link fails', async () => {
  const { call } = setup()
  mocks.openExternal.mockRejectedValueOnce(new Error('raw Electron failure'))
  await expect(call('openExternal', 'https://linear.app/team/issue/ENG-1')).rejects.toThrow(
    t('chat.openLinkFailed')
  )
})

it('routes the installed-version banner to the shared restart action through validated IPC', async () => {
  const { call, softRestart } = setup()
  expect(await call('installedVersion')).toBe('bbbbbbb')
  await call('softRestart')
  expect(softRestart).toHaveBeenCalledOnce()
  await expect(call('softRestart', 'unexpected')).rejects.toThrow()
  expect(softRestart).toHaveBeenCalledOnce()
})

it('saves Later for a Moly update and retries a failed install through validated IPC', async () => {
  const { call, store, retryMolyUpdate } = setup()
  await call('postponeMolyUpdate', 'bbbbbbb')
  expect(store.get().molyUpdateLater).toBe('bbbbbbb')
  await expect(call('postponeMolyUpdate', '')).rejects.toThrow()
  await call('retryMolyUpdate')
  expect(retryMolyUpdate).toHaveBeenCalledOnce()
  await expect(call('retryMolyUpdate', 'unexpected')).rejects.toThrow()
  expect(retryMolyUpdate).toHaveBeenCalledOnce()
})

it('closes the updated card for good and keeps the release that ran', async () => {
  const { call, store } = setup()
  await call('closeMolyUpdatedCard')
  expect(store.get().ranRelease).toBeNull()
  store.update((state) => {
    state.ranRelease = { version: '0.1.4', updatedFrom: '0.1.3' }
  })
  await call('closeMolyUpdatedCard')
  expect(store.get().ranRelease).toEqual({ version: '0.1.4', updatedFrom: null })
})

it('saves plugin choices against the set the space launches with', async () => {
  const { call, store, spaceId } = setup()
  store.update((draft) => {
    draft.spaces[0].configMode = 'own'
    draft.spaces[0].ownConfigDir = '/sets/pet'
  })
  await call('setSpacePlugins', spaceId, { enabled: [], disabled: ['one'] })
  expect(mocks.plugins).toHaveBeenLastCalledWith('/sets/pet/claude')
})

it('connects an app once, persists only its hash and revokes it through IPC', async () => {
  const { call, store, spaceId } = setup()
  const userData = vi.spyOn(paths, 'userData').mockReturnValue('/test data')
  try {
    await expect(call('connectOutsideApp', 'claude', spaceId)).rejects.toThrow(
      t('apps.disabledError')
    )
    await call('setOutsideAppsEnabled', true)
    await expect(call('connectOutsideApp', 'claude', 'gone')).rejects.toThrow(
      t('apps.spaceMissing')
    )
    const result = (await call('connectOutsideApp', 'claude', spaceId)) as {
      id: string
      snippet: string
    }
    const config = JSON.parse(result.snippet).mcpServers.moly
    const token = config.env.MOLY_OUTSIDE_APPS_TOKEN
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    expect(findConnectionByToken(store.get().outsideApps.connections, token)?.id).toBe(result.id)
    expect(JSON.stringify(store.get())).not.toContain(token)
    expect(store.get().outsideApps.connections[0].spaceId).toBe(spaceId)
    await call('disconnectOutsideApp', result.id)
    expect(findConnectionByToken(store.get().outsideApps.connections, token)).toBeUndefined()
    await expect(call('setOutsideAppsEnabled', 'true')).rejects.toThrow()
    await expect(call('connectOutsideApp', 'other', spaceId)).rejects.toThrow()
  } finally {
    userData.mockRestore()
  }
})

it('restores outside-app controls when saving fails so the user can retry', async () => {
  const { call, store, filePath, spaceId } = setup()
  store.update((state) => {
    state.outsideApps.enabled = true
    state.outsideApps.connections.push({
      id: 'app',
      label: 'Claude app',
      spaceId,
      tokenHash: 'a'.repeat(64),
      createdAt: new Date().toISOString(),
      lastCalledAt: null
    })
  })
  await store.flush()
  rmSync(filePath)
  mkdirSync(filePath)
  try {
    await expect(call('setOutsideAppsEnabled', false)).rejects.toThrow(t('apps.saveFailed'))
    expect(store.get().outsideApps.enabled).toBe(true)
    await expect(call('disconnectOutsideApp', 'app')).rejects.toThrow(t('apps.disconnectFailed'))
    expect(store.get().outsideApps.connections.map(({ id }) => id)).toEqual(['app'])
  } finally {
    await store.flush().catch(() => undefined)
    rmSync(filePath, { recursive: true })
  }
  await call('setOutsideAppsEnabled', false)
  await call('disconnectOutsideApp', 'app')
  const reloaded = new StateStore(filePath)
  stores.push(reloaded)
  expect(reloaded.get().outsideApps).toEqual({ enabled: false, connections: [] })
})

it('serializes outside-app switch changes when persistence fails', async () => {
  const { call, store, filePath } = setup()
  await call('setOutsideAppsEnabled', true)
  mkdirSync(`${filePath}.tmp`)
  try {
    const results = await Promise.allSettled([
      call('setOutsideAppsEnabled', false),
      call('setOutsideAppsEnabled', true)
    ])
    expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    expect(store.get().outsideApps.enabled).toBe(true)
    const reloaded = new StateStore(filePath)
    stores.push(reloaded)
    expect(reloaded.get().outsideApps.enabled).toBe(true)
  } finally {
    await store.flush().catch(() => undefined)
    rmSync(`${filePath}.tmp`, { recursive: true })
  }
  await call('setOutsideAppsEnabled', false)
  expect(store.get().outsideApps.enabled).toBe(false)
})

it('reads today’s command counts through the validated renderer IPC', async () => {
  const { call } = setup()
  expect(await call('readCommandCounts')).toEqual(mocks.commandCounts())
  await expect(call('readCommandCounts', '2026-12-09')).rejects.toThrow()
})
