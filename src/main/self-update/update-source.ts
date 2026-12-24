export type UpdateSource = 'release' | 'source' | 'none'

// Only the build can tell the two apart: a source build may carry a release's signature.
export function updateSource(copy: {
  packaged: boolean
  release: boolean
  selfUpdate: boolean
}): UpdateSource {
  if (!copy.packaged) return 'none'
  if (copy.release) return 'release'
  return copy.selfUpdate ? 'source' : 'none'
}
