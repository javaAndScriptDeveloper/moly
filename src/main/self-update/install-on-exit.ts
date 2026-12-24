import type { ExitKind, StopProblem } from '../soft-restart'

// The update to install as the app leaves, a commit or a release's version, or null. A system
// shutdown must not start an app; a save that reported problems must not be copied as the state to
// go back to; an update that failed to install is not tried again unasked.
export function installOnExit(o: {
  kind: ExitKind
  ready: string | null
  failed: string | null
  problems: readonly StopProblem[]
}): string | null {
  if (o.kind === 'shutdown' || o.problems.length > 0 || o.ready === o.failed) return null
  return o.ready
}
