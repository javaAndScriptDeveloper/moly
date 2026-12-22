// @ts-check
const APP = '/Applications/Moly.app'
const LEGACY_APP = '/Applications/Moly Lab.app'
const BUILT = 'dist/mac-arm64/Moly.app'
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

/**
 * @typedef {{ command: string, args: string[], mayFail?: boolean }} Step
 * @typedef {{ status: number | null, signal: string | null, error?: Error }} StepResult
 */

/**
 * The commands app:install runs, in order. The build is signed like the installed copy, Moly.app
 * first; both the build and the legacy path are unregistered so launching Moly by name opens APP.
 * @param {(path: string) => boolean} exists
 * @returns {Step[]}
 */
export function installSteps(exists) {
  const installed = [APP, LEGACY_APP].filter(exists)
  return [
    { command: 'npm', args: ['run', 'package:like', '--', installed[0] ?? APP] },
    ...installed.map((app) => ({ command: 'rm', args: ['-rf', app] })),
    { command: 'ditto', args: [BUILT, APP] },
    { command: LSREGISTER, args: ['-u', BUILT], mayFail: true },
    { command: LSREGISTER, args: ['-u', LEGACY_APP], mayFail: true },
    { command: LSREGISTER, args: ['-f', APP] }
  ]
}

/**
 * Runs the steps until one that may not fail does; returns the exit code and the failure message.
 * @param {Step[]} steps
 * @param {(step: Step) => StepResult} run
 * @returns {{ code: number, problem?: string }}
 */
export function runSteps(steps, run) {
  for (const step of steps) {
    const result = run(step)
    if (result.error)
      return {
        code: 1,
        problem: `app:install failed to start ${step.command}: ${result.error.message}`
      }
    if (result.status === 0 || step.mayFail) continue
    const shown = `${step.command} ${step.args.join(' ')}`
    return result.signal
      ? { code: 1, problem: `app:install failed: ${shown} was stopped by ${result.signal}.` }
      : {
          code: result.status ?? 1,
          problem: `app:install failed: ${shown} exited with code ${result.status}.`
        }
  }
  return { code: 0 }
}
