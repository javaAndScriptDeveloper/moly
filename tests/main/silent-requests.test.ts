import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { limitSilence, SILENCE_LIMIT_MS } from '../../src/main/self-update/silent-requests'

class FakeRequest extends EventEmitter {
  abort = vi.fn()
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function limited(): { request: FakeRequest; failed: ReturnType<typeof vi.fn> } {
  const request = new FakeRequest()
  const failed = vi.fn()
  limitSilence(request as unknown as Parameters<typeof limitSilence>[0])
  request.on('error', failed)
  return { request, failed }
}

it('fails and aborts a request that is never answered', () => {
  const { request, failed } = limited()
  // Electron's request closes once written, while its answer is still to come.
  request.emit('close')
  vi.advanceTimersByTime(SILENCE_LIMIT_MS)
  expect(failed).toHaveBeenCalledOnce()
  expect(request.abort).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('lets a slow answer go on while data comes, and fails it once it stops', () => {
  const { request, failed } = limited()
  const response = new EventEmitter()
  request.emit('response', response)
  for (let chunk = 0; chunk < 3; chunk++) {
    vi.advanceTimersByTime(SILENCE_LIMIT_MS - 1)
    response.emit('data')
  }
  expect(failed).not.toHaveBeenCalled()
  vi.advanceTimersByTime(SILENCE_LIMIT_MS)
  expect(failed).toHaveBeenCalledOnce()
})

it('leaves no timer behind an aborted request', () => {
  const { request } = limited()
  request.emit('abort')
  expect(vi.getTimerCount()).toBe(0)
})

it('leaves no timer behind a finished answer', () => {
  const { request } = limited()
  const response = new EventEmitter()
  request.emit('response', response)
  response.emit('end')
  expect(vi.getTimerCount()).toBe(0)
})
