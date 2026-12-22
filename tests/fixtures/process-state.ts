import { execFileSync } from 'node:child_process'
import { expect, vi } from 'vitest'
import { PROCESS_STATE_TIMEOUT_MS } from './timeouts'

const stateOf = (pid: number): string => {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return ''
  }
}

// An exited child can stay an unreaped zombie for a moment; it holds nothing and counts as gone.
export const isProcessRunning = (pid: number): boolean => {
  const state = stateOf(pid)
  return state !== '' && !state.startsWith('Z')
}

export const expectProcessGone = (pid: number): void => {
  expect(isProcessRunning(pid)).toBe(false)
}

export const waitForProcessGone = (pid: number): Promise<void> =>
  vi.waitFor(() => expectProcessGone(pid), { timeout: PROCESS_STATE_TIMEOUT_MS })

// Mirrors how the app decides a process group is gone: signal 0 to it fails with ESRCH, or with
// EPERM on macOS when only unreaped zombies remain.
export const groupAnswers = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ESRCH' || code === 'EPERM') return false
    throw error
  }
}
