import type { ReleaseUpdate } from './types'

// One check or download at a time.
export function mayCheckReleases({ check, found }: ReleaseUpdate): boolean {
  return check.state !== 'running' && found?.state !== 'downloading'
}
