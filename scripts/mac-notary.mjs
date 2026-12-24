// @ts-check
// The Developer ID steps package:release and mac-sign-bundle share: finding the certificate,
// signing in to Apple's notary service, notarizing a .dmg, stapling it or its app, and checking the result.
// Imports only Node and this folder, so a signing job can run it without npm.
import {
  gatekeeperAccepts,
  notaryAuth,
  parseIdentities,
  parseSubmission,
  pickIdentity,
  rejectionReport
} from './mac-release-core.mjs'
import { run } from './mac-steps.mjs'

export async function developerIdentity() {
  const found = await run('security', ['find-identity', '-v', '-p', 'codesigning'])
  if (found.code !== 0) throw new Error('`security find-identity` could not list the keychain.')
  return pickIdentity(parseIdentities(found.stdout), process.env['CSC_NAME'])
}

/** @returns {Promise<string[]>} notarytool's sign-in arguments, checked against Apple */
export async function notarySignIn() {
  const { args, source } = notaryAuth(process.env)
  const history = await run('xcrun', ['notarytool', 'history', ...args, '--output-format', 'json'])
  if (history.code !== 0)
    throw new Error(
      `notarytool could not sign in with ${source}. notarytool said:\n${history.stderr || history.stdout}`
    )
  return args
}

/**
 * @param {string} dmg
 * @param {string[]} auth from notarySignIn
 */
export async function notarize(dmg, auth) {
  console.log("Waiting for Apple's notary service; this takes a few minutes.")
  const submitted = await run('xcrun', [
    'notarytool',
    'submit',
    dmg,
    ...auth,
    '--wait',
    '--output-format',
    'json'
  ])
  const submission = parseSubmission(submitted.stdout)
  if (!submission)
    throw new Error(
      `notarytool could not submit the .dmg:\n${submitted.stderr || submitted.stdout}`
    )
  if (submission.status === 'Accepted') return
  const log = await run('xcrun', ['notarytool', 'log', submission.id, ...auth])
  throw new Error(rejectionReport(submission, log.stdout || log.stderr))
}

/**
 * @param {string} item a notarized .dmg, or an app that was notarized inside one
 * @param {string[]} secrets masked in what stapler prints
 */
export async function staple(item, secrets) {
  const stapled = await run('xcrun', ['stapler', 'staple', item], { echo: secrets })
  if (stapled.code !== 0) throw new Error(`stapler exited with code ${stapled.code}.`)
}

/**
 * @param {string} app
 * @param {string[]} secrets
 */
export async function verifySigned(app, secrets) {
  const verified = await run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], {
    echo: secrets
  })
  if (verified.code !== 0) throw new Error(`codesign rejected ${app}.`)
}

/**
 * @param {string} app
 * @param {string} dmg
 * @param {string[]} secrets
 */
export async function checkGatekeeper(app, dmg, secrets) {
  const checks = [
    { item: app, args: ['-a', '-vv', app] },
    { item: dmg, args: ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', dmg] }
  ]
  for (const { item, args } of checks) {
    const assessed = await run('spctl', args, { echo: secrets })
    if (!gatekeeperAccepts(`${assessed.stdout}\n${assessed.stderr}`))
      throw new Error(`Gatekeeper does not accept ${item} as notarized Developer ID software.`)
  }
}
