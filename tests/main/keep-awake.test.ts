import { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  blockerHold,
  caffeinateHold,
  KeepAwake,
  sessionsKeepAwake
} from '../../src/main/keep-awake'
import type { spawnProcess } from '../../src/main/process/spawn'

const services: KeepAwake[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  services.splice(0).forEach((service) => service.dispose())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture(): {
  awake: KeepAwake
  start: ReturnType<typeof vi.fn<typeof spawnProcess>>
  child: ChildProcess
  onError: ReturnType<typeof vi.fn<(message: string) => void>>
} {
  const child = new ChildProcess()
  vi.spyOn(child, 'kill').mockReturnValue(true)
  const start = vi.fn<typeof spawnProcess>().mockReturnValue(child)
  const onError = vi.fn<(message: string) => void>()
  const awake = new KeepAwake({ hold: caffeinateHold(start), onError })
  services.push(awake)
  return { awake, start, child, onError }
}

it('agent holds caffeinate while a session runs and releases two minutes after the last one', () => {
  const { awake, start, child } = fixture()
  awake.setMode('agent')
  awake.onSessionsChanged(false)
  expect(start).not.toHaveBeenCalled()
  awake.onSessionsChanged(true)
  awake.onSessionsChanged(true)
  expect(start).toHaveBeenCalledExactlyOnceWith(
    '/usr/bin/caffeinate',
    ['-i', '-s', '-w', String(process.pid)],
    { stdio: 'ignore' }
  )
  vi.advanceTimersByTime(180_000)
  expect(child.kill).not.toHaveBeenCalled()
  awake.onSessionsChanged(false)
  vi.advanceTimersByTime(119_999)
  awake.onSessionsChanged(false)
  awake.setMode('agent')
  expect(child.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(child.kill).toHaveBeenCalledOnce()
})

it('new work cancels the grace period; off releases immediately and never starts', () => {
  const { awake, start, child } = fixture()
  awake.setMode('off')
  awake.onSessionsChanged(true)
  expect(start).not.toHaveBeenCalled()
  awake.setMode('agent')
  awake.onSessionsChanged(false)
  vi.advanceTimersByTime(60_000)
  awake.onSessionsChanged(true)
  vi.advanceTimersByTime(120_000)
  expect(child.kill).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledOnce()
  awake.setMode('off')
  expect(child.kill).toHaveBeenCalledOnce()
  awake.onSessionsChanged(true)
  vi.advanceTimersByTime(120_000)
  expect(start).toHaveBeenCalledOnce()
})

it('on always holds with no sessions; disposal clears timers and stops the child', () => {
  const { awake, start, child } = fixture()
  awake.setMode('on')
  awake.onSessionsChanged(false)
  vi.advanceTimersByTime(240_000)
  expect(start).toHaveBeenCalledOnce()
  expect(child.kill).not.toHaveBeenCalled()
  awake.setMode('agent')
  awake.dispose()
  vi.runAllTimers()
  awake.setMode('on')
  awake.onSessionsChanged(true)
  expect(child.kill).toHaveBeenCalledOnce()
  expect(start).toHaveBeenCalledOnce()
  expect(child.listenerCount('exit')).toBe(0)
  expect(child.listenerCount('error')).toBe(0)
})

it('switching to on cancels a pending release', () => {
  const { awake, start, child } = fixture()
  awake.setMode('on')
  awake.setMode('agent')
  vi.advanceTimersByTime(60_000)
  awake.setMode('on')
  vi.advanceTimersByTime(120_000)
  expect(start).toHaveBeenCalledOnce()
  expect(child.kill).not.toHaveBeenCalled()
})

it.each(['error', 'exit'] as const)(
  'reports an unexpected child %s and clears its listeners and grace timer',
  (event) => {
    const { awake, child, onError } = fixture()
    awake.setMode('on')
    awake.setMode('agent')
    if (event === 'error') child.emit('error', new Error('spawn failed'))
    else child.emit('exit', 1, null)
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      'Could not keep the computer awake. Moly will try again.'
    )
    expect(child.listenerCount('error')).toBe(0)
    expect(child.listenerCount('exit')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    awake.dispose()
    expect(child.kill).not.toHaveBeenCalled()
  }
)

it('reports a synchronous spawn failure', () => {
  const { awake, start, onError } = fixture()
  start.mockImplementationOnce(() => {
    throw new Error('spawn failed')
  })
  awake.setMode('on')
  expect(onError).toHaveBeenCalledOnce()
})

it('queued sessions keep the computer awake along with running sessions', () => {
  expect(sessionsKeepAwake([{ status: 'queued' }])).toBe(true)
  expect(sessionsKeepAwake([{ status: 'running' }])).toBe(true)
  expect(sessionsKeepAwake([{ status: 'idle' }, { status: 'stopped' }, { status: 'error' }])).toBe(
    false
  )
  expect(sessionsKeepAwake([])).toBe(false)
})

function blockerFixture(): {
  awake: KeepAwake
  blocker: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }
  onError: ReturnType<typeof vi.fn<(message: string) => void>>
} {
  const blocker = { start: vi.fn(() => 7), stop: vi.fn() }
  const onError = vi.fn<(message: string) => void>()
  const awake = new KeepAwake({ hold: blockerHold(blocker), onError })
  services.push(awake)
  return { awake, blocker, onError }
}

it('the power blocker holds once while work runs and stops two minutes after the last session', () => {
  const { awake, blocker } = blockerFixture()
  awake.setMode('agent')
  awake.onSessionsChanged(true)
  awake.onSessionsChanged(true)
  expect(blocker.start).toHaveBeenCalledExactlyOnceWith('prevent-app-suspension')
  awake.onSessionsChanged(false)
  vi.advanceTimersByTime(119_999)
  expect(blocker.stop).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(7)
})

it('off and dispose stop the power blocker at once', () => {
  const { awake, blocker } = blockerFixture()
  awake.setMode('on')
  awake.setMode('off')
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(7)
  awake.setMode('on')
  awake.dispose()
  expect(blocker.stop).toHaveBeenCalledTimes(2)
  expect(blocker.start).toHaveBeenCalledTimes(2)
})

it('a power blocker that cannot start is reported and tried again on the next change', () => {
  const { awake, blocker, onError } = blockerFixture()
  blocker.start.mockImplementationOnce(() => {
    throw new Error('blocked')
  })
  awake.setMode('on')
  expect(onError).toHaveBeenCalledExactlyOnceWith(
    'Could not keep the computer awake. Moly will try again.'
  )
  awake.onSessionsChanged(true)
  expect(blocker.start).toHaveBeenCalledTimes(2)
  expect(onError).toHaveBeenCalledOnce()
})
