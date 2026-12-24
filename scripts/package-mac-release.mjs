// @ts-check
// Everything printed once the identity is known, electron-builder's log included, goes through
// redact(): the certificate name and Team ID must never reach a terminal or a log.
import { readdir, rm, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { RELEASE_DIR, releaseConfig, secretsOf } from './mac-release-core.mjs'
import {
  checkGatekeeper,
  developerIdentity,
  notarize,
  notarySignIn,
  staple,
  verifySigned
} from './mac-notary.mjs'
import { checkBundledDependencies } from './bundle-dependencies.mjs'
import { checkNodeModules, packageWith, run, stepsOf } from './mac-steps.mjs'

const APP = join(RELEASE_DIR, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Moly.app')

if (process.platform !== 'darwin') {
  console.error('package:release failed: a macOS release can only be signed on a Mac.')
  process.exit(1)
}

const step = stepsOf('package:release')

await step('check node_modules', [], checkNodeModules)

const identity = await step('find the Developer ID certificate', [], developerIdentity)
const secrets = secretsOf(identity)

const notary = await step('check the notary sign-in', secrets, notarySignIn)

await step('build the app', secrets, async () => {
  const env = { ...process.env, MOLY_RELEASE_BUILD: '1' }
  const built = await run('npm', ['run', 'build'], { env, echo: secrets })
  if (built.code !== 0) throw new Error(`npm run build exited with code ${built.code}.`)
})

const dmg = await step('sign the app and package the .dmg', secrets, async () => {
  await rm(RELEASE_DIR, { recursive: true, force: true })
  await packageWith((build) => releaseConfig(build, identity.hash), secrets)
  const images = (await readdir(RELEASE_DIR)).filter((name) => name.endsWith('.dmg'))
  const [only] = images
  if (images.length !== 1 || !only)
    throw new Error(`expected one .dmg in ${RELEASE_DIR}, found ${images.length}.`)
  return join(RELEASE_DIR, only)
})

await step('check the packed dependencies', secrets, () =>
  checkBundledDependencies(join(APP, 'Contents', 'Resources', 'app'))
)

await step('notarize the .dmg', secrets, () => notarize(dmg, notary))

await step('staple the notarization ticket to the .dmg', secrets, () => staple(dmg, secrets))

await step('verify the signature', secrets, () => verifySigned(APP, secrets))

await step('check Gatekeeper accepts the app and the .dmg', secrets, async () => {
  await checkGatekeeper(APP, dmg, secrets)
  const megabytes = ((await stat(dmg)).size / 1024 / 1024).toFixed(1)
  console.log(`\nRelease: ${relative('.', dmg)} (${megabytes} MB)`)
})
