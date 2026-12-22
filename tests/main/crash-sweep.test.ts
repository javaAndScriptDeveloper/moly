import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionUpdate } from '@agentclientprotocol/sdk'
import { isAirUpdate } from '../../src/main/agents/air'
import { AcpSession } from '../../src/main/agents/acp-session'
import { rememberAgentProcess, sweepAgentProcesses } from '../../src/main/agents/agent-processes'
import { AGENT_GROUP_MARKER } from '../../src/main/agents/process-snapshot'
import { StateStore } from '../../src/main/store'
import { fakeAgentCommand } from '../fixtures/fake-agent-command'
import { running } from '../fixtures/running'

const idle = ['-e', 'setInterval(() => {}, 1 << 30)']
let directory: string
const pids: number[] = []
let session: AcpSession | undefined

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'moly-crash-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('MOLY_AGENT_COMMAND', fakeAgentCommand())
})

afterEach(async () => {
  vi.useRealTimers()
  await session?.dispose()
  session = undefined
  vi.unstubAllEnvs()
  for (const pid of pids.splice(0)) if (running(pid)) process.kill(pid, 'SIGKILL')
  rmSync(directory, { recursive: true, force: true })
})

function startBystander(token: string | null): number {
  const env = { ...process.env }
  delete env[AGENT_GROUP_MARKER]
  if (token) env[AGENT_GROUP_MARKER] = token
  const child = spawn(process.execPath, idle, { detached: true, stdio: 'ignore', env })
  if (child.pid === undefined) throw new Error('bystander did not start')
  pids.push(child.pid)
  return child.pid
}

it.runIf(process.platform === 'darwin')(
  'after a crash, the next start ends the helper and its descendants in other groups, and nothing else',
  async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const file = join(directory, 'state.json')
    const crashed = new StateStore(file)
    let dead = false
    session = await AcpSession.spawn({
      kind: 'claude',
      cwd: directory,
      pathValue: process.env['PATH'] ?? '',
      nodeRunner: process.execPath,
      baseEnv: process.env,
      // A crashed Moly writes nothing more, though the abandoned session object still sees its child die.
      onRecord: (record) => (dead ? Promise.resolve() : rememberAgentProcess(crashed, record)),
      onPermission: () => Promise.reject(new Error('Unexpected permission request'))
    })
    await session.initialize()
    await session.newSession()
    const updates: SessionUpdate[] = []
    session.on('update', ({ update }) => {
      if (!isAirUpdate(update)) updates.push(update)
    })
    await session.prompt('HELPERS')
    const text = updates.flatMap((update) =>
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
        ? [update.content.text]
        : []
    )[0]
    expect(text).toBeDefined()
    const helpers = text.replace('helpers:', '').split(',').map(Number)
    pids.push(...helpers)
    const [helper, marked, scrubbed] = helpers

    vi.advanceTimersByTime(15_000)
    await vi.waitFor(() =>
      expect(
        crashed
          .get()
          .agentProcesses[0]?.outside?.map(({ pid }) => pid)
          .sort()
      ).toEqual([marked, scrubbed].sort())
    )
    // The helper dies first, so the scrubbed child is tied to the session only by its recorded pid.
    process.kill(helper, 'SIGKILL')
    await vi.waitFor(() => expect(running(helper)).toBe(false))

    const unmarked = startBystander(null)
    const newRun = startBystander('new-run-token')

    dead = true
    await crashed.flush()
    const next = new StateStore(file)
    await sweepAgentProcesses(next, 'mac')

    expect(next.get().agentProcesses).toEqual([])
    expect(helpers.filter(running)).toEqual([])
    expect(running(unmarked)).toBe(true)
    expect(running(newRun)).toBe(true)
    await next.flush()
  }
)
