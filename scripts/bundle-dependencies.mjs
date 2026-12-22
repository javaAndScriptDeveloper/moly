// @ts-check
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * @typedef {{ dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }} Manifest
 * @typedef {{ dir: string; manifest: Manifest }} PackedPackage dir is '/'-separated under the app
 *   folder: '' for the app itself, 'node_modules/a/node_modules/b' for a nested package
 */

/**
 * Dependencies that `require` could not find from inside the packed app, as
 * 'dependent -> name'. Peer dependencies are left out: electron-builder does not pack them, and
 * the app runs without the ones its dependencies declare.
 * @param {readonly PackedPackage[]} packages every package in the app, the app itself included
 * @returns {string[]}
 */
export function unresolvedDependencies(packages) {
  const packed = new Set(packages.map((pkg) => pkg.dir))
  const missing = []
  for (const { dir, manifest } of packages) {
    const optional = manifest.optionalDependencies ?? {}
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (Object.hasOwn(optional, name)) continue
      if (!lookupDirs(dir).some((from) => packed.has(`${from}node_modules/${name}`)))
        missing.push(`${dir || 'the app'} -> ${name}`)
    }
  }
  return missing
}

/**
 * The folders Node searches for a dependency of the package at `dir`, each as a prefix ending in
 * '/' ('' for the app folder): the package's own folder, then each enclosing package's, up to the
 * app's.
 * @param {string} dir
 */
function lookupDirs(dir) {
  const dirs = []
  let rest = dir
  while (rest !== '') {
    dirs.push(`${rest}/`)
    const cut = rest.lastIndexOf('/node_modules/')
    rest = cut === -1 ? '' : rest.slice(0, cut)
  }
  dirs.push('')
  return dirs
}

/**
 * Throws, naming them, when dependencies are missing from the packed app.
 * @param {string} appRoot the packed app's folder holding package.json and node_modules
 */
export async function checkBundledDependencies(appRoot) {
  const missing = unresolvedDependencies(await packedPackages(appRoot))
  if (missing.length > 0)
    throw new Error(
      `${appRoot} is missing dependencies it needs to start:${missing.map((line) => `\n  ${line}`).join('')}\nPackage from this checkout's own node_modules folder (not a link) after \`npm ci\`.`
    )
}

/**
 * @param {string} appRoot
 * @param {string} [dir]
 * @returns {Promise<PackedPackage[]>}
 */
async function packedPackages(appRoot, dir = '') {
  const reading = readFile(join(appRoot, dir, 'package.json'), 'utf8')
  // A folder without a manifest is no package to `require`, so it leaves its dependents unresolved.
  // The app's own manifest must be there: without it the check would pass a wrong folder.
  const text = dir === '' ? await reading : await orNothing(reading)
  if (text === null) return []
  const found = [{ dir, manifest: JSON.parse(text) }]
  for (const name of (await orNothing(readdir(join(appRoot, dir, 'node_modules')))) ?? []) {
    const names = name.startsWith('@')
      ? ((await orNothing(readdir(join(appRoot, dir, 'node_modules', name)))) ?? []).map(
          (inner) => `${name}/${inner}`
        )
      : [name]
    for (const each of names)
      found.push(...(await packedPackages(appRoot, `${dir && `${dir}/`}node_modules/${each}`)))
  }
  return found
}

/**
 * @template T
 * @param {Promise<T>} reading
 * @returns {Promise<T | null>} null when the path is not there or not a folder
 */
function orNothing(reading) {
  return reading.catch((error) => {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  })
}
