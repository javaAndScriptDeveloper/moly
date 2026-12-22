import { join } from 'node:path'
import { t } from '../renderer/src/strings/t'
import { paths } from './paths'
import { appendRotating } from './rotating-log'

export const startLogPath = (): string => join(paths.userData(), 'start.log')

// Synchronous, so the line of a lid restore on Quit is written before Moly exits. A failed write goes to the
// console only: no caller may fail or wait because of its log line.
export function appendStartLog(line: string): void {
  try {
    appendRotating(startLogPath(), `${line}\n`, 0o600)
  } catch (error) {
    console.error(t('errors.startLogFailed'), error)
  }
}
