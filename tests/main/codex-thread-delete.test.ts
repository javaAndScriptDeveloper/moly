import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import {
  deleteCodexThread,
  deletionOrder,
  codexThreadGone,
  codexThreadBusy,
  codexThreadNotLoaded
} from '../../src/main/codex/thread-delete'
import {
  AppServerReplyError,
  openCodexAppServer,
  type AppServerRpc
} from '../../src/main/codex/app-server-rpc'
import { UsageReadError } from '../../src/main/limits/usage'
import { waitForProcessGone } from '../fixtures/process-state'
import { STUB_BIN } from '../fixtures/fake-cli'
import { pathOf } from '../fixtures/platform'

const rootId = '12345678-1234-1234-1234-123456789abc'
const childId = '22345678-1234-1234-1234-123456789abc'
const reviewId = '32345678-1234-1234-1234-123456789abc'
let home: string
const threads = [
  { id: rootId, sessionId: rootId, parentThreadId: null },
  { id: childId, sessionId: rootId, parentThreadId: rootId },
  { id: reviewId, sessionId: rootId, parentThreadId: childId }
]
const pathValue = pathOf(STUB_BIN, dirname(process.execPath))
const remove = (options: Partial<Parameters<typeof deleteCodexThread>[1]> = {}): Promise<void> =>
  deleteCodexThread(
    { agent: 'codex', id: rootId, codexHome: home },
    { codex: { command: 'codex', args: [] }, pathValue, appVersion: '1', cwd: home, ...options }
  )
const fixture = async (patch: Record<string, unknown> = {}): Promise<void> => {
  await writeFile(join(home, 'fake-threads.json'), JSON.stringify({ threads, ...patch }))
}
const calls = async (): Promise<{ method: string; params: Record<string, unknown> }[]> =>
  JSON.parse(await readFile(join(home, 'thread-calls.json'), 'utf8'))
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-remove-'))
  await fixture()
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(home, { force: true, recursive: true })
})
it("deletes the session's subagent and review threads before the root, in its CODEX_HOME", async () => {
  await fixture({
    threads: threads.map((thread) => ({ ...thread, cwd: thread.id === childId ? '/other' : home }))
  })
  const deleted = vi.fn()
  await remove({ deleted })
  const log = await calls()
  expect(
    log.filter(({ method }) => method === 'thread/delete').map(({ params }) => params.threadId)
  ).toEqual([reviewId, childId, rootId])
  const lists = log.filter(({ method }) => method === 'thread/list')
  expect(lists).toHaveLength(4)
  for (const { params } of lists) {
    expect(params).not.toHaveProperty('cwd')
    expect(params.modelProviders).toEqual([])
    expect(params.limit).toBe(100)
    expect(params.sourceKinds).toContain('subAgentReview')
  }
  const marker = JSON.parse(await readFile(join(home, 'probe-ran'), 'utf8'))
  expect(marker.env.CODEX_HOME).toBe(home)
  await waitForProcessGone(marker.pid)
  expect(deleted).toHaveBeenCalledTimes(3)
})
it('a root Codex never persisted, and threads already gone, count as deleted', async () => {
  await fixture({ threads: [] })
  const deleted = vi.fn()
  await remove({ deleted })
  expect(deleted).not.toHaveBeenCalled()
  for (const text of [
    'no rollout found for thread id x',
    'thread not found: x',
    'invalid thread id: x',
    'not persisted'
  ])
    expect(codexThreadGone(text)).toBe(true)
  expect(codexThreadBusy('thread x already has an active writer')).toBe(true)
  expect(codexThreadNotLoaded('thread not loaded: x')).toBe(true)
  expect(codexThreadNotLoaded('cannot load thread')).toBe(false)
})
it('busy on the first thread deletes nothing and reports no delete; busy after a delete stops there and reports it', async () => {
  const deleted = vi.fn()
  await fixture({ errors: { [reviewId]: 'thread x already has an active writer' } })
  await expect(remove({ deleted })).rejects.toThrow('open in another')
  expect(deleted).not.toHaveBeenCalled()
  await fixture({ errors: { [childId]: 'thread x already has an active writer' } })
  const folder = join(home, 'shell_snapshots')
  await mkdir(folder)
  await writeFile(join(folder, `${reviewId}.1.sh`), '')
  await writeFile(join(folder, `${rootId}.1.sh`), '')
  await expect(remove({ deleted })).rejects.toThrow('open in another')
  expect(deleted).toHaveBeenCalledTimes(2)
  expect(await readdir(folder)).toEqual([`${rootId}.1.sh`])
})
it("any other reply fails with Codex's message cut to 300 characters", async () => {
  await fixture({ errors: { [reviewId]: 'x'.repeat(400) } })
  const deleted = vi.fn()
  await expect(remove({ deleted })).rejects.toThrow('x'.repeat(300))
  expect(deleted).toHaveBeenCalledTimes(1)
})
it.each(['root', 'child'])(
  'fails with stillThere when the root or a thread of its tree is still listed after the deletes: %s',
  async (keep) => {
    await fixture({ keep: keep === 'root' ? rootId : childId })
    await expect(remove()).rejects.toThrow('still lists')
  }
)
it("removes the tree's shell snapshots by exact name and keeps another thread's", async () => {
  const folder = join(home, 'shell_snapshots')
  await mkdir(folder)
  for (const name of [
    `${rootId}.1.sh`,
    `${childId}.2.sh`,
    `${reviewId}.3.sh`,
    'other.1.sh',
    `${rootId}.x.sh`
  ])
    await writeFile(join(folder, name), '')
  await remove()
  expect(await readdir(folder)).toEqual([`${rootId}.x.sh`, 'other.1.sh'].sort())
})
it('a CODEX_HOME that no longer exists counts as removed without starting codex', async () => {
  await rm(home, { recursive: true })
  const open = vi.fn()
  await remove({ open })
  expect(open).not.toHaveBeenCalled()
})
it('a missing codex, an early exit and no answer map to their messages, and the app-server is closed every time', async () => {
  const open = vi.fn()
  await expect(remove({ codex: null, open })).rejects.toThrow('not found')
  expect(open).not.toHaveBeenCalled()
  for (const [kind, message] of [
    ['probeClosed', 'closed'],
    ['probeTimeout', 'did not answer']
  ] as const) {
    const close = vi.fn(async () => {})
    const request = vi.fn(async () => {
      throw new UsageReadError(kind)
    })
    await expect(remove({ open: async () => ({ request, close }) })).rejects.toThrow(message)
    expect(close).toHaveBeenCalledTimes(1)
  }
})
it('an aborted signal stops between deletes and closes the app-server', async () => {
  const controller = new AbortController()
  const close = vi.fn(async () => {})
  const deleted = vi.fn()
  const request: AppServerRpc['request'] = async <T>(method: string): Promise<T> => {
    if (method === 'thread/read') return { thread: threads[0] } as T
    if (method === 'thread/list') return { data: threads, nextCursor: null } as T
    controller.abort(new Error('quit'))
    return {} as T
  }
  await expect(
    remove({ open: async () => ({ request, close }), signal: controller.signal, deleted })
  ).rejects.toThrow('quit')
  expect(deleted).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
})
it('a lost delete reply reports a possible deletion; a lost read reply does not', async () => {
  for (const step of ['thread/read', 'thread/delete']) {
    const deleted = vi.fn()
    const request: AppServerRpc['request'] = async <T>(method: string): Promise<T> => {
      if (method === step) throw new UsageReadError('probeClosed')
      if (method === 'thread/read') return { thread: threads[0] } as T
      return { data: threads, nextCursor: null } as T
    }
    await expect(
      remove({ deleted, open: async () => ({ request, close: async () => {} }) })
    ).rejects.toThrow('closed')
    expect(deleted).toHaveBeenCalledTimes(step === 'thread/delete' ? 1 : 0)
  }
})
it('deletionOrder puts children before parents and the root last; a parent outside the list counts as the root', () => {
  expect(
    deletionOrder(
      [...threads, { id: 'orphan', sessionId: rootId, parentThreadId: 'outside' }],
      rootId
    )
  ).toEqual([reviewId, childId, 'orphan', rootId])
  expect(
    deletionOrder(
      [
        { id: childId, sessionId: rootId, parentThreadId: reviewId },
        { id: reviewId, sessionId: rootId, parentThreadId: childId }
      ],
      rootId
    )
  ).toContain(rootId)
  expect(codexThreadGone(new AppServerReplyError('permission denied').serverMessage)).toBe(false)
})

it('a real fake app-server exit and a hung read close their process groups before rejecting', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  for (const mode of ['exit', 'hang']) {
    await fixture({ readMode: mode })
    const order: string[] = []
    await expect(
      remove({
        open: async (options) => {
          const rpc = await openCodexAppServer(options)
          return {
            request: <T>(method: string, params?: unknown) => {
              const pending = rpc.request<T>(method, params, 20)
              if (mode === 'hang') void vi.advanceTimersByTimeAsync(20)
              return pending
            },
            close: async () => {
              await rpc.close()
              // A turn of the event loop: a caller that does not await close settles first.
              await new Promise((resolve) => setImmediate(resolve))
              order.push('closed')
            }
          }
        }
      }).catch((error: unknown) => {
        order.push('rejected')
        throw error
      })
    ).rejects.toThrow(mode === 'exit' ? 'closed' : 'did not answer')
    expect(order).toEqual(['closed', 'rejected'])
    const marker = JSON.parse(await readFile(join(home, 'probe-ran'), 'utf8'))
    await waitForProcessGone(marker.pid)
  }
})
it('checks a foreign shell snapshot root before deleting any thread', async () => {
  const { symlink } = await import('node:fs/promises')
  await symlink(home, join(home, 'shell_snapshots'))
  const deleted = vi.fn()
  await expect(remove({ deleted })).rejects.toThrow('link Moly did not make')
  expect(deleted).not.toHaveBeenCalled()
  expect((await calls()).filter(({ method }) => method === 'thread/delete')).toEqual([])
})
it('keeps another session tree and pages both active and archived threads', async () => {
  await fixture({
    pageSize: 1,
    threads: [
      ...threads,
      { id: 'other', sessionId: 'other', parentThreadId: null, archived: true },
      {
        id: '42345678-1234-1234-1234-123456789abc',
        sessionId: rootId,
        parentThreadId: rootId,
        archived: true
      }
    ]
  })
  await remove()
  const log = await calls()
  expect(
    log.filter(({ method }) => method === 'thread/delete').map(({ params }) => params.threadId)
  ).not.toContain('other')
  expect(log.some(({ method, params }) => method === 'thread/list' && params.cursor === '1')).toBe(
    true
  )
})

it('deletes unloaded threads cold, without resuming or starting a turn', async () => {
  await remove()
  const log = await calls()
  expect(log.some(({ method }) => method === 'thread/resume' || method.startsWith('turn/'))).toBe(
    false
  )
  expect(JSON.parse(await readFile(join(home, 'fake-threads.json'), 'utf8')).threads).toEqual([])
})

it('deletes a review thread that outlived its deleted root, found by its parent', async () => {
  const survivor = { id: reviewId, sessionId: 'review-session', parentThreadId: rootId }
  await fixture({ threads: [survivor, { id: 'other', sessionId: 'other', parentThreadId: null }] })
  const deleted = vi.fn()
  await remove({ deleted })
  const log = await calls()
  expect(
    log.filter(({ method }) => method === 'thread/delete').map(({ params }) => params.threadId)
  ).toEqual([reviewId, rootId])
  expect(
    JSON.parse(await readFile(join(home, 'fake-threads.json'), 'utf8')).threads.map(
      (thread: { id: string }) => thread.id
    )
  ).toEqual(['other'])
  expect(deleted).toHaveBeenCalledTimes(1)
})

it('a deleted thread answers read with thread not loaded and delete with no rollout found, and counts as gone', async () => {
  const request: AppServerRpc['request'] = async <T>(method: string): Promise<T> => {
    if (method === 'thread/read') throw new AppServerReplyError(`thread not loaded: ${rootId}`)
    if (method === 'thread/delete')
      throw new AppServerReplyError(`no rollout found for thread id ${rootId}`)
    return { data: [], nextCursor: null } as T
  }
  await expect(
    remove({ open: async () => ({ request, close: async () => {} }) })
  ).resolves.toBeUndefined()
})
