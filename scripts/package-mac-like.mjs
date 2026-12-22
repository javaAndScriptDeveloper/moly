// @ts-check
// Builds Moly into dist the way the installed copy named on the command line is signed, so a copy
// installed from a release keeps its Developer ID signature, and with it the folder access macOS
// granted it. Everything printed once that signature is read goes through redact().
import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  developerIdConfig,
  identityFor,
  parseIdentities,
  parseSignature,
  sameSigner,
  secretsOf
} from './mac-release-core.mjs'
import { checkBundledDependencies } from './bundle-dependencies.mjs'
import { checkNodeModules, entryAt, packageWith, run, stepsOf } from './mac-steps.mjs'

// app:install copies from this path, as npm run package signs at it.
const APP = join('dist', 'mac-arm64', 'Moly.app')

if (process.platform !== 'darwin') {
  console.error('package:like failed: a macOS build can only be signed on a Mac.')
  process.exit(1)
}

if (process.arch !== 'arm64') {
  console.error('package:like failed: the macOS build is made on Apple silicon only.')
  process.exit(1)
}

const installed = process.argv[2]
if (!installed) {
  console.error(
    'package:like failed: name the installed app, as in `npm run package:like -- "/Applications/Moly.app"`.'
  )
  process.exit(1)
}

// A failed run leaves no app in dist, so nothing unsigned can be taken for the build asked for.
const removeApp = () => rm(APP, { recursive: true, force: true })
const step = stepsOf('package:like', removeApp)

await step('check node_modules', [], checkNodeModules)

const signature = await step("read the installed copy's signature", [], async () => {
  if (!(await entryAt(installed))) return null
  const shown = await run('codesign', ['-dv', '--verbose=2', installed])
  if (/not signed at all/.test(shown.stderr))
    throw new Error(`${installed} is not signed, so there is no build to match.`)
  if (shown.code !== 0)
    throw new Error(`codesign could not read the signature of ${installed}:\n${shown.stderr}`)
  const parsed = parseSignature(shown.stderr)
  if (!parsed)
    throw new Error(
      `${installed} is signed neither ad-hoc nor with a Developer ID Application certificate, so there is no build to match.`
    )
  return parsed
})

if (signature?.kind !== 'developer-id') {
  console.log(
    signature
      ? 'The installed copy is an everyday build: packaging ad-hoc signed.'
      : `No app at ${installed}: packaging ad-hoc signed.`
  )
  const child = spawn('npm', ['run', 'package'], { stdio: 'inherit' })
  child.on('error', async (error) => {
    await removeApp()
    console.error(`package:like failed to start npm: ${error.message}`)
    process.exit(1)
  })
  child.on('close', async (code) => {
    if (code !== 0) await removeApp()
    process.exit(code ?? 1)
  })
} else {
  console.log('The installed copy is a Developer ID release: packaging with the same signature.')
  const installedSecrets = secretsOf({ name: signature.authority })

  const identity = await step(
    "find the installed copy's certificate",
    installedSecrets,
    async () => {
      const found = await run('security', ['find-identity', '-v', '-p', 'codesigning'])
      if (found.code !== 0) throw new Error('`security find-identity` could not list the keychain.')
      return identityFor(parseIdentities(found.stdout), signature)
    }
  )
  const secrets = secretsOf(identity)

  await step('build the app', secrets, async () => {
    const built = await run('npm', ['run', 'build'], { echo: secrets })
    if (built.code !== 0) throw new Error(`npm run build exited with code ${built.code}.`)
  })

  await step('sign and package the app', secrets, () =>
    packageWith((build) => developerIdConfig(build, identity.hash), secrets)
  )

  await step('check the packed dependencies', secrets, () =>
    checkBundledDependencies(join(APP, 'Contents', 'Resources', 'app'))
  )

  await step('verify the signature', secrets, async () => {
    const verified = await run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', APP], {
      echo: secrets
    })
    if (verified.code !== 0) throw new Error(`codesign rejected ${APP}.`)
    const shown = await run('codesign', ['-dv', '--verbose=2', APP])
    if (shown.code !== 0) throw new Error(`codesign could not read the signature of ${APP}.`)
    if (!sameSigner(parseSignature(shown.stderr), signature))
      throw new Error(`${APP} is not signed with the installed copy's Authority and Team ID.`)
    console.log(`\nBuilt: ${APP}, signed like the installed copy.`)
  })
}
