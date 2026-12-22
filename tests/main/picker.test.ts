import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { fakePreviewWebContents, type FakePreviewWebContents } from '../fixtures/fake-preview'
import { PICKER_DISPOSE_MS, PICKER_IDLE_MS, Picker } from '../../src/main/preview/picker/picker'
import type { PagePoll } from '../../src/main/preview/picker/page-events'

type Script = 'install' | 'poll' | 'command' | 'dispose'

function scriptKind(script: string): Script {
  for (const kind of ['install', 'poll', 'command', 'dispose'] as const)
    if (script.includes(`return ${kind}Picker(`)) return kind
  throw new Error(`Unexpected script ${script.slice(-80)}`)
}

interface Setup {
  wc: FakePreviewWebContents & {
    executeJavaScript: Mock<(script: string) => Promise<unknown>>
    isLoading: Mock<() => boolean>
  }
  picker: Picker
  onPoll: Mock<(taskId: string, poll: PagePoll, dropped: number) => void>
  onReset: Mock<(taskId: string, generation: string) => void>
  onStall: Mock<(taskId: string) => void>
  onClosed: Mock<(taskId: string) => void>
  count(kind: Script): number
}

function setup(answer: (kind: Script) => Promise<unknown>): Setup {
  const wc = Object.assign(fakePreviewWebContents(), {
    executeJavaScript: vi.fn((script: string) => answer(scriptKind(script))),
    isLoading: vi.fn(() => false)
  })
  const onPoll = vi.fn<(taskId: string, poll: PagePoll, dropped: number) => void>()
  const onReset = vi.fn<(taskId: string, generation: string) => void>()
  const onStall = vi.fn<(taskId: string) => void>()
  const onClosed = vi.fn<(taskId: string) => void>()
  const picker = new Picker({
    webContentsFor: () => wc,
    onPoll,
    onPatched: vi.fn(),
    onReset,
    onStall,
    onClosed
  })
  const count = (kind: Script): number =>
    wc.executeJavaScript.mock.calls.filter(([script]) => scriptKind(script) === kind).length
  return { wc, picker, onPoll, onReset, onStall, onClosed, count }
}

const never = (): Promise<unknown> => new Promise(() => {})
const json = (value: unknown): Promise<unknown> => Promise.resolve(JSON.stringify(value))

describe('picker', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps the live picker channel and routes its pending poll and listeners to the successor', async () => {
    const polls: PromiseWithResolvers<unknown>[] = []
    const s = setup(async (kind) => {
      if (kind !== 'poll') return true
      const poll = Promise.withResolvers<unknown>()
      polls.push(poll)
      return poll.promise
    })
    await s.picker.attach('old')
    const generation = s.picker.generation('old')
    s.picker.moveSession('old', 'next')
    expect(s.picker.generation('next')).toBe(generation)
    expect(s.picker.attached('old')).toBe(false)
    polls[0].resolve(JSON.stringify({ generation, events: [{ kind: 'exit' }], servedFrom: [] }))
    await vi.advanceTimersByTimeAsync(200)
    expect(s.onPoll).toHaveBeenCalledWith('next', expect.objectContaining({ generation }), 0)
    expect(s.count('install')).toBe(1)
    s.wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(0)
    expect(s.onReset).toHaveBeenCalledWith('next', expect.any(String))
    s.wc.emit('destroyed')
    expect(s.onClosed).toHaveBeenCalledWith('next')
    expect(s.picker.attached('next')).toBe(false)
  })

  it('injects once, polls under the current generation and stops on detach', async () => {
    const polls: PromiseWithResolvers<unknown>[] = []
    const { picker, onPoll, count } = setup(async (kind) => {
      if (kind !== 'poll') return true
      const poll = Promise.withResolvers<unknown>()
      polls.push(poll)
      return poll.promise
    })
    await picker.attach('t')
    await vi.advanceTimersByTimeAsync(0)
    expect(picker.attached('t')).toBe(true)
    expect(count('install')).toBe(1)
    expect(polls).toHaveLength(1)
    const generation = picker.generation('t')
    polls[0].resolve(JSON.stringify({ generation, events: [{ kind: 'exit' }], servedFrom: [] }))
    await vi.advanceTimersByTimeAsync(200)
    expect(onPoll).toHaveBeenCalledWith(
      't',
      { generation, events: [{ kind: 'exit' }], servedFrom: [] },
      0
    )
    expect(polls).toHaveLength(2)
    await picker.detach('t')
    expect(count('dispose')).toBe(1)
    polls[1].resolve(JSON.stringify({ generation, events: [], servedFrom: [] }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(polls).toHaveLength(2)
    expect(onPoll).toHaveBeenCalledTimes(1)
    expect(picker.attached('t')).toBe(false)
  })

  it('waits for a load after a poll that never settles and bounds dispose', async () => {
    const { wc, picker, onStall, count } = setup(async (kind) =>
      kind === 'install' ? true : never()
    )
    await picker.attach('t')
    await vi.advanceTimersByTimeAsync(PICKER_IDLE_MS + 5000)
    expect(count('poll')).toBe(1)
    expect(onStall).toHaveBeenCalledWith('t')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(count('poll')).toBe(1)
    wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(0)
    expect(count('install')).toBe(2)
    expect(count('poll')).toBe(2)
    const detached = picker.detach('t')
    await vi.advanceTimersByTimeAsync(PICKER_DISPOSE_MS)
    await expect(detached).resolves.toBeUndefined()
    expect(count('poll')).toBe(2)
  })

  it('pauses after three empty polls answered at once', async () => {
    const { picker, count } = setup(async (kind) =>
      kind === 'poll'
        ? json({ generation: picker.generation('t'), events: [], servedFrom: [] })
        : true
    )
    await picker.attach('t')
    await vi.advanceTimersByTimeAsync(0)
    expect(count('poll')).toBe(3)
    await vi.advanceTimersByTimeAsync(999)
    expect(count('poll')).toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(count('poll')).toBeGreaterThanOrEqual(4)
    await picker.detach('t')
  })

  it('drops a malformed poll with a notice and keeps polling', async () => {
    const { picker, onPoll, onStall, count } = setup(async (kind) =>
      kind === 'poll' ? json({ generation: 1 }) : true
    )
    await picker.attach('t')
    await vi.advanceTimersByTimeAsync(0)
    expect(onPoll).toHaveBeenCalledWith(
      't',
      { generation: picker.generation('t'), events: [], servedFrom: [] },
      1
    )
    await vi.advanceTimersByTimeAsync(1000)
    expect(count('poll')).toBeGreaterThan(3)
    expect(onStall).not.toHaveBeenCalled()
    await picker.detach('t')
  })

  it('re-injects under a new generation on load and ends on destroy', async () => {
    const { wc, picker, onReset, onClosed, count } = setup(async (kind) =>
      kind === 'poll' ? never() : true
    )
    await picker.attach('t')
    const first = picker.generation('t')
    wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(0)
    const second = picker.generation('t')
    expect(second).not.toBe(first)
    expect(onReset).toHaveBeenCalledWith('t', second)
    expect(count('install')).toBe(2)
    await picker.detach('t')
    wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(0)
    expect(count('install')).toBe(2)

    await picker.attach('t')
    expect(count('install')).toBe(3)
    wc.isDestroyed.mockReturnValue(true)
    wc.emit('destroyed')
    expect(picker.attached('t')).toBe(false)
    expect(onClosed).toHaveBeenCalledWith('t')
    wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(PICKER_IDLE_MS + 5000)
    expect(count('install')).toBe(3)
    expect(wc.listenerCount('did-finish-load')).toBe(0)
    expect(wc.listenerCount('destroyed')).toBe(0)
    expect(wc.debugger.attach).not.toHaveBeenCalled()
  })

  it('validates command replies', async () => {
    let reply: unknown = { ok: true }
    const { picker } = setup(async (kind) => {
      if (kind === 'poll') return never()
      return kind === 'command' ? JSON.stringify(reply) : true
    })
    await picker.attach('t')
    await expect(picker.send('t', { type: 'mode', mode: 'element' })).resolves.toEqual({ ok: true })
    reply = { ok: 1 }
    await expect(picker.send('t', { type: 'mode', mode: null })).rejects.toThrow(
      'The page sent a reply Moly could not read'
    )
    await picker.detach('t')
  })

  it('refuses a command reply that arrives after the page reloaded', async () => {
    const reply = Promise.withResolvers<unknown>()
    const { wc, picker } = setup(async (kind) => {
      if (kind === 'poll') return never()
      return kind === 'command' ? reply.promise : true
    })
    await picker.attach('t')
    const sent = picker.send('t', { type: 'mode', mode: 'element' })
    wc.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(0)
    reply.resolve(JSON.stringify({ ok: true }))
    await expect(sent).rejects.toThrow('The page changed before it answered. Try again.')
    await picker.detach('t')
  })
})
