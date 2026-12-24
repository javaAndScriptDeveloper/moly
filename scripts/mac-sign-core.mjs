// @ts-check
// How a Moly.app built elsewhere is signed with Developer ID, kept to what electron-builder
// does for package:release so the result signs the same way: every Mach-O file and every .app and
// .framework bundle in Contents, deepest first, then the app itself; each with --force, a secure
// timestamp and the hardened runtime; the app with ENTITLEMENTS and everything in it with
// HELPER_ENTITLEMENTS. Neither --identifier nor --requirements is passed, so codesign derives the
// identifier and the designated requirement as it does there.
import { ENTITLEMENTS, HELPER_ENTITLEMENTS } from './mac-release-core.mjs'

export const PRODUCT = 'Moly'

const BUNDLES = ['.app', '.framework']

/**
 * @param {string} name of a folder
 */
export function isBundle(name) {
  return BUNDLES.some((extension) => name.endsWith(extension))
}

/**
 * What electron-builder leaves unsigned: kernel extensions, plug-ins and the browsers that browser
 * automation libraries download, which cannot be signed.
 * @param {string} path from the app's Contents folder, with / between parts
 */
export function leftUnsigned(path) {
  return (
    path.endsWith('.kext') ||
    path === 'PlugIns' ||
    path.startsWith('PlugIns/') ||
    path.includes('node_modules/puppeteer/.local-chromium') ||
    path.includes('node_modules/playwright-firefox/.local-browsers') ||
    path.includes('node_modules/playwright/.local-browsers')
  )
}

/**
 * Deepest first, as Apple expects nested code signed before what contains it; equal depths in
 * name order, so every run signs in the same order.
 * @param {string[]} paths from the app's Contents folder, with / between parts
 */
export function signingOrder(paths) {
  /** @param {string} path */
  const depth = (path) => path.split('/').length
  return [...paths].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b))
}

/**
 * @param {boolean} isApp the app itself rather than something inside it
 */
export function entitlementsFor(isApp) {
  return isApp ? ENTITLEMENTS : HELPER_ENTITLEMENTS
}

/**
 * @param {string} identityHash
 * @param {string} entitlements path of the .plist
 * @param {string} path to sign
 */
export function codesignArgs(identityHash, entitlements, path) {
  return [
    '--sign',
    identityHash,
    '--force',
    '--timestamp',
    '--options',
    'runtime',
    '--entitlements',
    entitlements,
    path
  ]
}

/**
 * The entitlements in a property list, each with its value: true, false or other.
 * @param {string} xml
 * @returns {Map<string, string>}
 */
export function entitlementsIn(xml) {
  const found = new Map()
  for (const match of xml.matchAll(/<key>([^<]+)<\/key>\s*<(true|false|[a-z]+)\s*\/?>/g)) {
    const [, key = '', value = ''] = match
    found.set(key, value === 'true' || value === 'false' ? value : 'other')
  }
  return found
}

/**
 * @param {string} signedXml what codesign shows for the signed code
 * @param {string} expectedXml the entitlements file it was signed with
 * @param {string} what names the signed code in the message
 * @returns {string | null} how they differ; null when they hold the same entitlements
 */
export function entitlementsProblem(signedXml, expectedXml, what) {
  const signed = entitlementsIn(signedXml)
  const expected = entitlementsIn(expectedXml)
  if (expected.size === 0) return `the entitlements file for ${what} lists no entitlements.`
  const missing = [...expected]
    .filter(([key, value]) => signed.get(key) !== value)
    .map(([key]) => key)
  const extra = [...signed.keys()].filter((key) => !expected.has(key))
  if (missing.length === 0 && extra.length === 0) return null
  return [
    `${what} is not signed with the expected entitlements.`,
    missing.length > 0 ? `Missing or different: ${missing.join(', ')}.` : '',
    extra.length > 0 ? `Not expected: ${extra.join(', ')}.` : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * @param {string} identityName a Developer ID Application certificate's name
 * @returns {string | null} the Team ID it ends in
 */
export function teamIdOf(identityName) {
  return /\(([A-Z0-9]{10})\)$/.exec(identityName)?.[1] ?? null
}

/**
 * Checks the designated requirement codesign derived holds what a Developer ID app's does: the
 * bundle identifier, Apple's anchor, the Developer ID marks and the certificate's team. macOS ties
 * granted folder access to it, so a different one would ask for access again. The message never
 * names the team.
 * @param {string} shown output of `codesign -d -r-`
 * @param {string} bundleId
 * @param {string} teamId
 * @returns {string | null}
 */
export function designatedRequirementProblem(shown, bundleId, teamId) {
  const requirement = /designated => (.+)$/m.exec(shown)?.[1]
  if (!requirement) return 'codesign showed no designated requirement for the app.'
  const parts = [
    { text: `identifier "${bundleId}"`, says: 'the bundle identifier' },
    { text: 'anchor apple generic', says: "Apple's anchor" },
    {
      text: 'certificate 1[field.1.2.840.113635.100.6.2.6]',
      says: 'the Developer ID intermediate'
    },
    {
      text: 'certificate leaf[field.1.2.840.113635.100.6.1.13]',
      says: 'the Developer ID Application leaf'
    }
  ]
  const lacking = parts.filter(({ text }) => !requirement.includes(text)).map(({ says }) => says)
  if (!new RegExp(`certificate leaf\\[subject\\.OU\\] = "?${teamId}"?(?:\\s|$)`).test(requirement))
    lacking.push("the certificate's team")
  return lacking.length === 0
    ? null
    : `the app's designated requirement does not hold ${lacking.join(', ')}.`
}

/**
 * The .dmg's file name, as electron-builder names it.
 * @param {string} version
 * @param {string} arch
 */
export function dmgName(version, arch) {
  return `${PRODUCT}-${version}-${arch}.dmg`
}

/**
 * The update .zip's file name, as electron-builder names it. electron-updater takes a
 * file without arm64 in its name for an Intel build.
 * @param {string} version
 * @param {string} arch
 */
export function zipName(version, arch) {
  return `${PRODUCT}-${version}-${arch}-mac.zip`
}

/**
 * The .dmg's volume name, as electron-builder names it: x64, its default architecture, has no
 * suffix.
 * @param {string} version
 * @param {string} arch
 */
export function volumeName(version, arch) {
  return `${PRODUCT} ${version}${arch === 'x64' ? '' : `-${arch}`}`
}

/**
 * A compressed HFS+ image of `folder`, as electron-builder makes it, without its window layout,
 * background and volume icon.
 * @param {string} folder holding the app and a link to /Applications
 * @param {string} volume
 * @param {string} dmg
 */
export function hdiutilArgs(folder, volume, dmg) {
  return [
    'create',
    '-volname',
    volume,
    '-srcfolder',
    folder,
    '-fs',
    'HFS+',
    '-format',
    'UDZO',
    '-imagekey',
    'zlib-level=9',
    '-ov',
    dmg
  ]
}

/**
 * The .dmg is signed as electron-builder signs it: the identity alone.
 * @param {string} identityHash
 * @param {string} dmg
 */
export function dmgSignArgs(identityHash, dmg) {
  return ['--sign', identityHash, dmg]
}
