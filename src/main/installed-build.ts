import type { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { shortCommit } from '../shared/commit'
import { t } from '../renderer/src/strings/t'

export interface BuildIdentity {
  builtAt: string
  // Both are absent from stamps and build.json files written before builds carried them.
  version?: string
  release?: boolean
}

export type BuildWithCommit = BuildIdentity & { commit: string }

export function newerBuild(running: BuildIdentity, installed: BuildIdentity): boolean {
  return Date.parse(installed.builtAt) > Date.parse(running.builtAt)
}

export async function readBuild(file: string): Promise<BuildWithCommit | null> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(file, 'utf8'))
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return null
    throw new Error(t('quit.checkFailed'), { cause })
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    !('builtAt' in value) ||
    typeof value.builtAt !== 'string' ||
    !('commit' in value) ||
    typeof value.commit !== 'string'
  )
    throw new Error(t('quit.checkFailed'))
  return {
    builtAt: value.builtAt,
    commit: value.commit,
    ...('version' in value && typeof value.version === 'string' && { version: value.version })
  }
}

const CHECK_INTERVAL_MS = 180_000

export class InstalledBuild {
  private checkedAt = -Infinity
  private disposed = false
  // Names a newer build installed over the running one: its version over a release, else its commit.
  version: string | null = null
  constructor(
    private readonly deps: {
      running: BuildIdentity
      read: () => Promise<BuildWithCommit | null>
      changed: () => void
      report: (error: unknown) => void
    }
  ) {}

  async check(now = Date.now()): Promise<void> {
    if (this.disposed || now - this.checkedAt < CHECK_INTERVAL_MS) return
    this.checkedAt = now
    try {
      const installed = await this.deps.read()
      if (this.disposed) return
      const { running } = this.deps
      const newer =
        installed && newerBuild(running, installed)
          ? (running.release && installed.version) || shortCommit(installed.commit)
          : null
      if (newer !== this.version) {
        this.version = newer
        this.deps.changed()
      }
    } catch (error) {
      if (!this.disposed) this.deps.report(error)
    }
  }

  watch(window: Pick<EventEmitter, 'on' | 'removeListener'>): () => void {
    const check = (): void => {
      void this.check()
    }
    window.on('focus', check)
    const timer = setInterval(check, CHECK_INTERVAL_MS)
    check()
    return () => {
      clearInterval(timer)
      window.removeListener('focus', check)
      this.dispose()
    }
  }

  dispose(): void {
    this.disposed = true
  }
}
