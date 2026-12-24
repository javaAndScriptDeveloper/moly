// @ts-check
// Stops a release whose build is not marked as one: installed, it would never update itself.
// Usage: node scripts/check-release-build.mjs <path to build.json>
import { readFile } from 'node:fs/promises'
import { stepsOf } from './mac-steps.mjs'

const [path] = process.argv.slice(2)
if (!path) {
  console.error(
    'check-release-build failed: run it as `node scripts/check-release-build.mjs <path to build.json>`.'
  )
  process.exit(1)
}

await stepsOf('check-release-build')('check the build is marked as a release', [], async () => {
  const { release } = JSON.parse(await readFile(path, 'utf8'))
  if (release !== true)
    throw new Error(`${path} has no release flag. Build with MOLY_RELEASE_BUILD=1.`)
})
