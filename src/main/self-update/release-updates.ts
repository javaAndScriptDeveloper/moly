import { messageOf } from '../../shared/errors'
import { mayCheckReleases } from '../../shared/release-update'
import type { OfferedRelease, ReleaseUpdate } from '../../shared/types'
import type { FailedInstall } from './failed-install'
import { UnusableRelease, type ReleaseFeed } from './release-feed'
import type { AcceptedRelease, ReleaseInstaller } from './release-installer'
import {
  nextReleaseUpdate,
  releaseUpdateAtLaunch,
  type ReleaseUpdateStep
} from './release-update-state'

export const RELEASE_CHECK_INTERVAL_MS = 60 * 60_000

// Looks for a newer release, downloads it in the background and has its signature checked. Failures
// end up in the state.
export class ReleaseUpdates {
  private update: ReleaseUpdate
  private accepted: AcceptedRelease | null = null

  constructor(
    private readonly deps: {
      feed: ReleaseFeed
      installer: ReleaseInstaller
      failed: Pick<FailedInstall, 'failure' | 'clear'>
      changed: (update: ReleaseUpdate) => void
    }
  ) {
    this.update = releaseUpdateAtLaunch(deps.failed.failure)
  }

  get current(): ReleaseUpdate {
    return this.update
  }

  // The release that installs when Moly leaves.
  get ready(): AcceptedRelease | null {
    const { found } = this.update
    return (
      this.deps.installer.takenBySystem ?? (found?.state === 'downloaded' ? this.accepted : null)
    )
  }

  // Ends with the check; a download it starts goes on by itself.
  async check(by: 'schedule' | 'author'): Promise<void> {
    if (!mayCheckReleases(this.update)) return
    this.take({ type: 'check-started' })
    let newer: OfferedRelease | null
    try {
      newer = await this.deps.feed.newer()
    } catch (error) {
      this.take({ type: 'check-failed', reason: messageOf(error) })
      return
    }
    const { failure } = this.deps.failed
    if (failure && failure.update === newer?.version) {
      this.take({ type: 'install-held', failure })
      return
    }
    this.take({ type: 'checked', newer, retry: by === 'author' })
    const { found } = this.update
    if (found?.state === 'downloading') void this.download(found)
  }

  // The author asks for another try after a failed download or install.
  async retry(): Promise<void> {
    await this.deps.failed.clear()
    await this.check('author')
  }

  private async download({ version, changelog }: OfferedRelease): Promise<void> {
    try {
      const file = await this.deps.feed.download()
      this.accepted = await this.deps.installer.accept(version, file)
    } catch (error) {
      this.take({
        type: 'download-failed',
        version,
        reason: messageOf(error),
        lasting: error instanceof UnusableRelease
      })
      return
    }
    this.take({ type: 'downloaded', release: { version, changelog } })
  }

  private take(step: ReleaseUpdateStep): void {
    this.update = nextReleaseUpdate(this.update, step)
    this.deps.changed(this.update)
  }
}
