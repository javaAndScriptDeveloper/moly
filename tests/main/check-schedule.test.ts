import { afterEach, expect, it, vi } from 'vitest'
import { scheduleChecks } from '../../src/main/check-schedule'

const DAY_MS = 24 * 60 * 60 * 1000

afterEach(() => vi.useRealTimers())
it('checks on startup and each 24 hours, re-arms after wake, skips turns that are not allowed and cleans up', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => {}),
    allowed = vi.fn(async () => true)
  const schedule = scheduleChecks({ everyMs: DAY_MS, allowed, check, onError: vi.fn() })
  await vi.advanceTimersByTimeAsync(0)
  expect(check).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
  expect(check).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 48 * 60 * 60 * 1000)
  schedule.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect(check).toHaveBeenCalledTimes(3)
  schedule.stop()
  await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000)
  expect(check).toHaveBeenCalledTimes(3)
  const off = scheduleChecks({
    everyMs: DAY_MS,
    allowed: async () => false,
    check,
    onError: vi.fn()
  })
  await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000)
  expect(check).toHaveBeenCalledTimes(3)
  off.stop()
})
it('re-arms after scheduler errors and prevents overlap or checks after disposal', async () => {
  vi.useFakeTimers()
  const error = vi.fn(),
    check = vi.fn(async () => {})
  const allowed = vi.fn(async () => true).mockRejectedValueOnce(new Error('bad index'))
  const schedule = scheduleChecks({ everyMs: DAY_MS, allowed, check, onError: error })
  await vi.advanceTimersByTimeAsync(0)
  expect(error).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(86400000)
  expect(check).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(3600000)
  schedule.wake()
  await vi.advanceTimersByTimeAsync(23 * 3600000)
  expect(check).toHaveBeenCalledTimes(2)
  schedule.stop()
  schedule.wake()
  expect(vi.getTimerCount()).toBe(0)
})
it('waking during a check starts no second chain of checks', async () => {
  vi.useFakeTimers()
  let finish = (): void => {}
  const check = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
  const schedule = scheduleChecks({ everyMs: DAY_MS, check, onError: vi.fn() })
  await vi.advanceTimersByTimeAsync(0)
  schedule.wake()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(1)
  schedule.stop()
})
