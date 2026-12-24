import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { t } from '../../renderer/src/strings/t'
import { splitLines } from '../../shared/lines'
import { atPath, deleteFailed, unlessCode } from '../errno'

export interface InstallFailure {
  update: string
  reason: string
}

// The update that could not be installed, kept on disk so that no later start installs it unasked.
// The file holds the update's commit, or a release's version, on its first line and the reason after it.
export class FailedInstall {
  private failed: InstallFailure | null = null
  private retrying = false

  constructor(private readonly file: string) {}

  // The update no install may take up.
  get held(): string | null {
    return this.retrying ? null : (this.failed?.update ?? null)
  }

  get failure(): InstallFailure | null {
    if (!this.failed) return null
    const { update, reason } = this.failed
    return { update, reason: reason || t('orchestrator.update.install.noReason') }
  }

  reasonFor(update: string): string | null {
    return this.failure?.update === update ? this.failure.reason : null
  }

  async load(): Promise<void> {
    const saved = await atPath(this.file, unlessCode('ENOENT', null, readFile(this.file, 'utf8')))
    if (saved === null) return
    const [update = '', ...reason] = splitLines(saved)
    this.failed = { update, reason: reason.join('\n') }
  }

  async record(update: string, reason: string): Promise<void> {
    this.failed = { update, reason }
    const folder = dirname(this.file)
    await atPath(folder, mkdir(folder, { recursive: true }))
    await atPath(this.file, writeFile(this.file, `${update}\n${reason}`))
  }

  async clear(): Promise<void> {
    await atPath(this.file, rm(this.file, { force: true }), deleteFailed)
    this.failed = null
  }

  // Lifts the hold only while the restart runs: one the author cancels leaves it, and the reason,
  // as they were.
  async retry(restart: () => Promise<void>): Promise<void> {
    if (this.retrying) return restart()
    this.retrying = true
    try {
      await restart()
    } finally {
      this.retrying = false
    }
  }
}
