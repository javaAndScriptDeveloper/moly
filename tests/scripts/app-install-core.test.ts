import { describe, expect, it } from 'vitest'
import { installSteps, runSteps, type Step } from '../../scripts/app-install-core.mjs'

const APP = '/Applications/Moly.app'
const LEGACY = '/Applications/Moly Lab.app'
const BUILT = 'dist/mac-arm64/Moly.app'

function shown(steps: Step[]): string[] {
  return steps.map(
    (step) =>
      `${step.command.split('/').at(-1)} ${step.args.join(' ')}${step.mayFail ? ' (may fail)' : ''}`
  )
}

const installTail = [
  `ditto ${BUILT} ${APP}`,
  `lsregister -u ${BUILT} (may fail)`,
  `lsregister -u ${LEGACY} (may fail)`,
  `lsregister -f ${APP}`
]

describe('installSteps', () => {
  it.each([
    { installed: [], like: APP, removed: [] },
    { installed: [APP], like: APP, removed: [APP] },
    { installed: [LEGACY], like: LEGACY, removed: [LEGACY] },
    { installed: [LEGACY, APP], like: APP, removed: [APP, LEGACY] }
  ])('signs like $like and removes $removed when $installed is installed', (o) => {
    const steps = installSteps((path) => o.installed.includes(path))
    expect(shown(steps)).toEqual([
      `npm run package:like -- ${o.like}`,
      ...o.removed.map((app) => `rm -rf ${app}`),
      ...installTail
    ])
  })
})

describe('runSteps', () => {
  const steps = installSteps(() => true)

  function runWith(fail: Partial<Record<string, { status: number | null; signal?: string }>>): {
    ran: string[]
    outcome: { code: number; problem?: string }
  } {
    const ran: string[] = []
    const outcome = runSteps(steps, (step) => {
      const line = shown([step])[0] ?? ''
      ran.push(line)
      const failure = fail[line]
      return failure
        ? { status: failure.status, signal: failure.signal ?? null }
        : { status: 0, signal: null }
    })
    return { ran, outcome }
  }

  it('runs every step and succeeds', () => {
    expect(runWith({})).toEqual({ ran: shown(steps), outcome: { code: 0 } })
  })

  it('removes nothing when packaging fails', () => {
    const { ran, outcome } = runWith({ [`npm run package:like -- ${APP}`]: { status: 2 } })
    expect(ran).toEqual([`npm run package:like -- ${APP}`])
    expect(outcome.code).toBe(2)
  })

  it('registers nothing when the copy fails', () => {
    const { ran, outcome } = runWith({ [`ditto ${BUILT} ${APP}`]: { status: 1 } })
    expect(ran.at(-1)).toBe(`ditto ${BUILT} ${APP}`)
    expect(outcome).toEqual({
      code: 1,
      problem: `app:install failed: ditto ${BUILT} ${APP} exited with code 1.`
    })
  })

  it('goes on when unregistering fails', () => {
    const { ran, outcome } = runWith({
      [`lsregister -u ${BUILT} (may fail)`]: { status: 1 },
      [`lsregister -u ${LEGACY} (may fail)`]: { status: 1 }
    })
    expect(ran).toEqual(shown(steps))
    expect(outcome.code).toBe(0)
  })

  it('names the signal that stopped a step', () => {
    const { outcome } = runWith({ [`ditto ${BUILT} ${APP}`]: { status: null, signal: 'SIGINT' } })
    expect(outcome).toEqual({
      code: 1,
      problem: `app:install failed: ditto ${BUILT} ${APP} was stopped by SIGINT.`
    })
  })
})
