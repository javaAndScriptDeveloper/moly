import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { scripts } from '../package.json'
import { onMac } from './fixtures/platform'

const lsregister =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const unregisterCopy = '-u dist/mac-arm64/Moly.app'

it.runIf(onMac).each([
  { testStatus: 1, unregisterStatus: 0, status: 1 },
  { testStatus: 0, unregisterStatus: 1, status: 0 }
])(
  'unregisters the test copy after the tests and keeps their exit code (tests=$testStatus, unregister=$unregisterStatus)',
  ({ testStatus, unregisterStatus, status }) => {
    const result = runScript({
      packageStatus: 0,
      runTests: `return ${testStatus}`,
      unregisterStatus
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(status)
    expect(result.calls).toEqual(['package', 'test', unregisterCopy])
  }
)

it.runIf(onMac)('unregisters the test copy when the tests are interrupted', () => {
  const result = runScript({
    packageStatus: 0,
    runTests: 'kill -INT $$; return 130',
    unregisterStatus: 0
  })

  expect(result.error).toBeUndefined()
  expect(result.status).toBe(130)
  expect(result.calls).toEqual(['package', 'test', unregisterCopy])
})

it.runIf(onMac)('neither tests nor unregisters when packaging fails', () => {
  const result = runScript({ packageStatus: 1, runTests: 'return 0', unregisterStatus: 0 })

  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  expect(result.calls).toEqual(['package'])
})

function runScript(stubs: { packageStatus: number; runTests: string; unregisterStatus: number }): {
  error: Error | undefined
  status: number | null
  calls: string[]
} {
  const command = scripts['e2e:packaged']
    .replace('npm run package', 'package_app')
    .replace('playwright test --project=packaged', 'run_tests')
    .replaceAll(lsregister, 'unregister_app')

  // Guards the spawn below from running the real build or test suite.
  expect(command).not.toMatch(/npm |playwright /)

  const result = spawnSync(
    '/bin/sh',
    [
      '-c',
      `
package_app() { echo package; return ${stubs.packageStatus}; }
run_tests() { echo test; ${stubs.runTests}; }
unregister_app() { echo "$@"; return ${stubs.unregisterStatus}; }
${command}
`
    ],
    { encoding: 'utf8' }
  )

  return { error: result.error, status: result.status, calls: result.stdout.trim().split('\n') }
}
