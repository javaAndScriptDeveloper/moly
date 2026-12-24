import { compareVersions } from '../../shared/cli-versions'
import type { RanRelease } from '../../shared/types'

// Without a saved release nothing says what ran before, so a first start is never an update.
export function ranRelease(saved: RanRelease | null, running: string): RanRelease {
  if (saved?.version === running) return saved
  const updated = saved !== null && compareVersions(running, saved.version) > 0
  return { version: running, updatedFrom: updated ? saved.version : null }
}
