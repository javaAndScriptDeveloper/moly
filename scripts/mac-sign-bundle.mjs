// @ts-check
// Signs a Moly.app built on another machine with Developer ID, packs it into a .dmg, then
// signs, notarizes and staples that. Only Apple's tools touch the app: nothing in it is started
// or loaded. Everything imported here is Node or this folder, so it runs without npm.
// Everything printed once the identity is known goes through redact().
// Usage: node scripts/mac-sign-bundle.mjs <path to Moly.app> <folder for the .dmg>
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { signables } from './mac-bundle-files.mjs'
import { redact, secretsOf } from './mac-release-core.mjs'
import {
  PRODUCT,
  codesignArgs,
  designatedRequirementProblem,
  dmgName,
  dmgSignArgs,
  entitlementsFor,
  entitlementsProblem,
  hdiutilArgs,
  leftUnsigned,
  signingOrder,
  teamIdOf,
  volumeName
} from './mac-sign-core.mjs'
import {
  checkGatekeeper,
  developerIdentity,
  notarize,
  notarySignIn,
  staple,
  verifySigned
} from './mac-notary.mjs'
import { run, stepsOf } from './mac-steps.mjs'

const [appArgument, outArgument] = process.argv.slice(2)
if (process.platform !== 'darwin' || !appArgument || !outArgument) {
  console.error(
    'mac-sign-bundle failed: run it on a Mac as `node scripts/mac-sign-bundle.mjs <path to Moly.app> <folder for the .dmg>`.'
  )
  process.exit(1)
}
const app = resolve(appArgument)
const outDir = resolve(outArgument)

/** @type {string | null} */
let staging = null
const step = stepsOf('mac-sign-bundle', async () => {
  if (staging) await rm(staging, { recursive: true, force: true })
})

const identity = await step('find the Developer ID certificate', [], developerIdentity)
const secrets = secretsOf(identity)
const teamId = teamIdOf(identity.name)

const notary = await step('check the notary sign-in', secrets, notarySignIn)

const info = await step('read the app', secrets, async () => {
  if (basename(app) !== `${PRODUCT}.app` || !(await stat(app)).isDirectory())
    throw new Error(`${app} is not a ${PRODUCT}.app folder.`)
  return {
    bundleId: await plistValue('CFBundleIdentifier'),
    version: await plistValue('CFBundleShortVersionString')
  }
})

await step('sign the app', secrets, async () => {
  const contents = join(app, 'Contents')
  const inside = signingOrder((await signables(contents)).filter((path) => !leftUnsigned(path)))
  for (const path of inside) await sign(join(contents, path), entitlementsFor(false))
  await sign(app, entitlementsFor(true))
  console.log(`Signed ${inside.length} items inside the app, then the app.`)
})

await step('check the signature, entitlements and designated requirement', secrets, async () => {
  await verifySigned(app, secrets)
  const helper = join(app, 'Contents', 'Frameworks', `${PRODUCT} Helper.app`)
  for (const { path, isApp } of [
    { path: app, isApp: true },
    { path: helper, isApp: false }
  ]) {
    const shown = await run('codesign', ['-d', '--entitlements', '-', '--xml', path])
    if (shown.code !== 0) throw new Error(`codesign could not show the entitlements of ${path}.`)
    const problem = entitlementsProblem(
      shown.stdout,
      await readFile(entitlementsFor(isApp), 'utf8'),
      basename(path)
    )
    if (problem) throw new Error(problem)
  }
  if (!teamId) throw new Error('the Developer ID certificate name ends in no Team ID.')
  const requirement = await run('codesign', ['-d', '-r-', app])
  const problem = designatedRequirementProblem(
    `${requirement.stdout}\n${requirement.stderr}`,
    info.bundleId,
    teamId
  )
  if (problem) throw new Error(problem)
})

const dmg = await step('pack the signed app into a .dmg and sign it', secrets, async () => {
  staging = await mkdtemp(join(tmpdir(), 'moly-dmg-'))
  await tool('ditto', [app, join(staging, `${PRODUCT}.app`)])
  await symlink('/Applications', join(staging, 'Applications'))
  await mkdir(outDir, { recursive: true })
  const image = join(outDir, dmgName(info.version, process.arch))
  await tool('hdiutil', hdiutilArgs(staging, volumeName(info.version, process.arch), image))
  await tool('codesign', dmgSignArgs(identity.hash, image))
  return image
})

await step('notarize the .dmg', secrets, () => notarize(dmg, notary))

await step('staple the notarization ticket to the .dmg', secrets, () => staple(dmg, secrets))

await step('check Gatekeeper accepts the app and the .dmg', secrets, async () => {
  await checkGatekeeper(app, dmg, secrets)
  if (staging) await rm(staging, { recursive: true, force: true })
  const megabytes = ((await stat(dmg)).size / 1024 / 1024).toFixed(1)
  console.log(`\nRelease: ${relative('.', dmg)} (${megabytes} MB)`)
})

/** @param {string} key */
async function plistValue(key) {
  const read = await run('plutil', [
    '-extract',
    key,
    'raw',
    '-o',
    '-',
    join(app, 'Contents', 'Info.plist')
  ])
  const value = read.stdout.trim()
  if (read.code !== 0 || !value) throw new Error(`Info.plist has no ${key}.`)
  return value
}

/**
 * @param {string} path
 * @param {string} entitlements
 */
async function sign(path, entitlements) {
  await tool('codesign', codesignArgs(identity.hash, entitlements, path))
}

/**
 * Runs one of Apple's tools quietly: one line per signed file would bury the log. Its output is
 * shown, with the signer masked, only when it fails.
 * @param {string} command
 * @param {string[]} args
 */
async function tool(command, args) {
  const result = await run(command, args)
  if (result.code !== 0)
    throw new Error(
      `${command} exited with code ${result.code}:\n${redact(`${result.stdout}\n${result.stderr}`.trim(), secrets)}`
    )
}
