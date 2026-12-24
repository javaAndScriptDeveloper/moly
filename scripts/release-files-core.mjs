// @ts-check
// What electron-updater reads from a release, and the files a release holds. Imports only Node and
// this folder, so the release job runs it without npm.
import { PRODUCT, dmgName, zipName } from './mac-sign-core.mjs'

/** @typedef {{ url: string; size: number; sha512: string }} UpdateFile name, bytes and SHA-512 in base64 */
/** @typedef {{ version: string; releaseDate: string; releaseNotes: string }} ReleaseInfo */

/**
 * The signed files of a version: the .dmg people download, and what each platform updates from.
 * @param {string} version
 */
export function signedFiles(version) {
  return {
    dmg: dmgName(version, 'arm64'),
    macUpdate: zipName(version, 'arm64'),
    windowsUpdate: `${PRODUCT}-Setup-${version}-x64.exe`
  }
}

/**
 * A version file such as latest-mac.yml, written as JSON, which is also YAML. The whole changelog
 * goes in it, so a copy that skipped versions can show the changes of each.
 * @param {ReleaseInfo} info
 * @param {UpdateFile} file
 */
export function versionFile({ version, releaseDate, releaseNotes }, file) {
  const content = {
    version,
    files: [file],
    releaseDate,
    releaseNotes
  }
  return `${JSON.stringify(content, null, 2)}\n`
}

/**
 * Reads entries as parseChangelog in the app does, which this script cannot import without npm.
 * @param {string} changelog
 * @param {string} version
 * @returns {string | null} why the app would show no changes for this version; null when it has some
 */
export function changelogProblem(changelog, version) {
  const sections = changelog.split(/^(?=## )/m)
  const entry = sections.find((section) => section.startsWith(`## ${version} · `))
  if (!entry || !/^## \S+ · \d{4}-\d{2}-\d{2}\s*$/m.test(entry))
    return `CHANGELOG.md has no entry for ${version}. Add one headed "## ${version} · <YYYY-MM-DD>".`
  return /^- .*\S/m.test(entry) ? null : `CHANGELOG.md lists no changes for ${version}.`
}
