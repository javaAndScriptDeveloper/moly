import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { messageOf } from '../../shared/errors'
import type {
  AppState,
  CliCheck,
  CliVersions,
  MolyEvent,
  SelfCheckResult
} from '../../shared/types'
import type { StartOptions } from '../agents/acp-session'
import { ProcessGroupTerminationError } from '../agents/process-group'
import { verifiedReadErrors } from '../../shared/cli-versions'
import { readCliVersions, type CliReading } from '../agents/cli-check'
import { SELF_CHECKS, type SelfCheck, type SelfCheckContext } from './checks'

export interface SelfCheckDeps {
  onRecord?: StartOptions['onRecord']
  onStopped?: StartOptions['onStopped']
  signal?: AbortSignal
  pathValue: string
  nodeRunner: string
  state: () => AppState
  record?: (versions: CliVersions) => void
  emit?: (event: MolyEvent) => void
  checks?: SelfCheck[]
  versions?: (pathValue: string) => Promise<CliReading>
  molylabMcp?: SelfCheckContext['molylabMcp']
}

// Every check runs, so one run lists every failure.
export async function runSelfCheck(deps: SelfCheckDeps): Promise<CliCheck> {
  const { pathValue, state, record, emit } = deps
  const { current, readErrors } = await (deps.versions ?? readCliVersions)(pathValue)
  const tmpRoot = await mkdtemp(join(tmpdir(), 'moly-selfcheck-'))
  let check: CliCheck = {
    current,
    readErrors,
    verified: state().cliVerified,
    state: 'unverified',
    results: []
  }
  emit?.({ type: 'cli-check', check: { ...check, state: 'running' } })
  try {
    const results: SelfCheckResult[] = []
    for (const selfCheck of deps.checks ?? SELF_CHECKS) {
      if (deps.signal?.aborted) break
      results.push(
        await runOne(selfCheck, {
          pathValue,
          nodeRunner: deps.nodeRunner,
          state,
          tmpRoot,
          signal: deps.signal,
          onRecord: deps.onRecord,
          onStopped: deps.onStopped,
          molylabMcp: deps.molylabMcp
        })
      )
    }
    const passed =
      !deps.signal?.aborted &&
      results.every(({ ok }) => ok) &&
      verifiedReadErrors(readErrors).length === 0
    if (passed) record?.(current)
    check = passed
      ? { current, readErrors, verified: current, state: 'verified', results }
      : { ...check, results }
    return check
  } finally {
    emit?.({ type: 'cli-check', check })
    await rm(tmpRoot, { recursive: true, force: true })
  }
}

async function runOne(check: SelfCheck, ctx: SelfCheckContext): Promise<SelfCheckResult> {
  try {
    return { id: check.id, ...(await check.run(ctx)) }
  } catch (error) {
    if (error instanceof ProcessGroupTerminationError) throw error
    return { id: check.id, ok: false, detail: messageOf(error) }
  }
}
