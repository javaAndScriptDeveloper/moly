import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PromptImageStash } from '../../src/main/agents/prompt-images'
import { CANCEL_GRACE_MS, SessionManager } from '../../src/main/agents/session-manager'
import { StateStore } from '../../src/main/store'
import { textOf } from '../../src/shared/content'
import type { TurnEnd } from '../../src/shared/types'
import { fakeAgentCommand } from '../fixtures/fake-agent-command'
import { withSpaceMcpServers } from '../fixtures/mcp'
import { isProcessRunning, waitForProcessGone } from '../fixtures/process-state'
import { sessionOf, taskOf } from '../fixtures/session'
import { PROCESS_STATE_TIMEOUT_MS } from '../fixtures/timeouts'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))

const HELPER_SERVER = join(__dirname, '../fixtures/helper-server.mjs')

interface Moly {
  manager: SessionManager
  store: StateStore
}

let root: string
let seen: number[]
const molys: Moly[] = []

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'session-end-')))
  seen = []
  vi.stubEnv('MOLY_AGENT_COMMAND', fakeAgentCommand())
  vi.stubEnv('MOLY_CLAUDE_BASE', join(root, 'shared'))
  for (const dir of ['a', 'b', 'account-a', 'account-b']) await mkdir(join(root, dir))
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.allSettled(molys.splice(0).map(({ manager }) => manager.shutdown()))
  for (const pid of seen) if (isProcessRunning(pid)) process.kill(pid, 'SIGKILL')
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

// One Moly run with its own state; each session works in its own folder under root, on account A.
function startMoly(name: string, sessionIds: string[]): Moly {
  const store = new StateStore(join(root, `${name}.json`))
  store.update((draft) => {
    draft.projects.push({
      id: 'project',
      spaceId: draft.spaces[0].id,
      name: 'Repo',
      slug: 'repo',
      repoPath: root,
      secrets: [],
      overrides: {}
    })
    draft.spaces[0].identity.claudeAccountIds = ['A', 'B']
    for (const id of ['A', 'B'])
      draft.aiAccounts.push({
        id,
        label: id,
        vendor: 'claude',
        configDir: join(root, `account-${id.toLowerCase()}`),
        email: null,
        createdAt: ''
      })
    withSpaceMcpServers(draft, [
      {
        id: 'helpers',
        name: 'helpers',
        transport: 'stdio',
        command: process.execPath,
        args: [HELPER_SERVER]
      }
    ])
    for (const id of sessionIds) {
      draft.tasks.push(taskOf(id, { worktreePath: join(root, id) }))
      draft.sessions.push(sessionOf(id, { taskId: id, accountId: 'A' }))
    }
  })
  const manager = new SessionManager({
    nodeRunner: process.execPath,
    agentLogs: { target: async () => null, remove: async () => {} },
    images: new PromptImageStash(join(root, name, 'prompt-images')),
    isOnline: () => true,
    memoryUsedPct: async () => 0,
    store,
    worktreeRoot: root,
    handoffsDir: join(root, name, 'handoffs'),
    notifier: { notify: () => {} },
    pathValue: async () => process.env['PATH'] ?? '',
    emit: () => {},
    gitEnv: async () => ({}),
    launchDeps: {
      baseEnv: {},
      provision: async () => {},
      hasRemote: async () => true,
      repoBaseRef: async () => 'refs/heads/main',
      worktreeGitDirs: async () => null
    }
  })
  const moly = { manager, store }
  molys.push(moly)
  return moly
}

function turnEnd(manager: SessionManager, sessionId: string): Promise<TurnEnd> {
  const ended = Promise.withResolvers<TurnEnd>()
  const off = manager.onTurnEnd((event) => {
    if (event.sessionId !== sessionId) return
    off()
    ended.resolve(event)
  })
  return ended.promise
}

// The pids of the session's helper started as its MCP server, and of the helper's marked and unmarked
// children outside the session's process group.
async function startHelpers(manager: SessionManager, sessionId: string): Promise<number[]> {
  const ended = turnEnd(manager, sessionId)
  await manager.sendPrompt(sessionId, 'HELPERS helpers')
  const { finalMessage } = await ended
  const pids = finalMessage.replace('helpers:', '').split(',').map(Number)
  seen.push(...pids)
  await manager.transition(sessionId, async () => {})
  expect(pids).toHaveLength(3)
  expect(pids.every(isProcessRunning)).toBe(true)
  return pids
}

function waitForReply(manager: SessionManager, sessionId: string, text: string): Promise<void> {
  return vi.waitFor(
    () =>
      expect(
        manager
          .transcriptSnapshot(sessionId)
          .flatMap((item) => (item.kind === 'agent' ? [textOf(item.content)] : []))
      ).toContain(text),
    { timeout: PROCESS_STATE_TIMEOUT_MS }
  )
}

// Advances fake time in steps until `work` settles; real processes keep running between the steps.
async function advanceUntilSettled(work: Promise<void>, stepMs: number): Promise<void> {
  let settled = false
  work.then(
    () => (settled = true),
    () => (settled = true)
  )
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(stepMs)
      expect(settled).toBe(true)
    },
    { timeout: PROCESS_STATE_TIMEOUT_MS }
  )
  await work
}

interface EndEvent {
  event: string
  // The idle reaper and the cancel grace run on setTimeout; only it is faked, so process polling stays real.
  fakeTimers?: true
  // Quit ends every session of its run, so the session kept working belongs to another run.
  endsRun?: true
  // A CLI update releases every process of the agent once idle, so the other session's goes after its turn.
  endsOtherAfterTurn?: true
  end: (moly: Moly) => Promise<void>
}

const END_EVENTS: EndEvent[] = [
  {
    event: 'stop of a turn that ignores the cancel',
    fakeTimers: true,
    end: async ({ manager }) => {
      await manager.sendPrompt('a', 'IGNORE_CANCEL')
      await waitForReply(manager, 'a', 'ignoring cancel')
      await advanceUntilSettled(manager.cancel('a'), CANCEL_GRACE_MS)
    }
  },
  { event: 'remove', end: ({ manager }) => manager.removeSession('a') },
  { event: 'archive', end: ({ manager }) => manager.archiveSession('a') },
  {
    event: 'idle reaper',
    fakeTimers: true,
    end: async ({ store }) => {
      await vi.advanceTimersByTimeAsync(store.get().settings.idleReaperMinutes * 60_000)
    }
  },
  {
    event: 'idle release after a CLI update',
    endsOtherAfterTurn: true,
    end: async ({ manager }) => manager.releaseAtIdle('claude')
  },
  {
    event: 'account switch restart',
    end: async ({ manager }) => {
      expect(await manager.switchAccount('a', 'B')).toEqual({ mode: 'load', sessionId: 'a' })
    }
  },
  {
    event: 'Quit, with the other session in another run,',
    endsRun: true,
    end: async ({ manager }) => {
      expect(await manager.shutdown()).toEqual({})
    }
  }
]

describe.runIf(process.platform === 'darwin')('a session ending with another one at work', () => {
  it.each(END_EVENTS)(
    "$event ends the session's helpers and their children outside its group, and leaves the other session's running",
    async ({ fakeTimers, endsRun, endsOtherAfterTurn, end }) => {
      if (fakeTimers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const ending = startMoly('ending', endsRun ? ['a'] : ['a', 'b'])
      const { manager: working } = endsRun ? startMoly('working', ['b']) : ending
      const endingPids = await startHelpers(ending.manager, 'a')
      const workingPids = await startHelpers(working, 'b')
      const held = turnEnd(working, 'b')
      await working.sendPrompt('b', 'HOLD')
      await waitForReply(working, 'b', 'echo: ')

      await end(ending)

      await Promise.all(endingPids.map(waitForProcessGone))
      expect(workingPids.filter((pid) => !isProcessRunning(pid))).toEqual([])
      await writeFile(join(root, 'b', 'fake-release'), '')
      expect(await held).toMatchObject({ stopReason: 'end_turn', finalMessage: 'echo: HOLD' })
      if (!endsOtherAfterTurn)
        expect(workingPids.filter((pid) => !isProcessRunning(pid))).toEqual([])
    }
  )
})
