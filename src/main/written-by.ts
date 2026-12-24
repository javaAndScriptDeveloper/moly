import { isRecord } from '../shared/record'
import { newerBuild, type BuildIdentity, type BuildWithCommit } from './installed-build'

declare const __BUILD_ID__: BuildWithCommit

export const RUNNING_BUILD: BuildIdentity = __BUILD_ID__
// The commit the running app was built from; self-update compares it with green batch runs.
export const RUNNING_COMMIT: string = __BUILD_ID__.commit

// The stamp is the build time: package.json's version is the same for every build. It goes after
// the data so a stamp the data still carries never outlives this write.
export function stamped<T extends object>(data: T): T & { writtenBy: BuildIdentity } {
  return { ...data, writtenBy: RUNNING_BUILD }
}

// A file without a readable stamp counts as written by an older build.
export function writtenByNewer(file: unknown, running: BuildIdentity = RUNNING_BUILD): boolean {
  if (!isRecord(file) || !isRecord(file['writtenBy'])) return false
  const builtAt = file['writtenBy']['builtAt']
  return typeof builtAt === 'string' && newerBuild(running, { builtAt })
}
