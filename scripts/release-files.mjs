// @ts-check
// Writes latest-mac.yml, latest.yml and SHA256SUMS beside the signed files of a release, then checks
// the version files against those files. Runs without npm, after signing, notarizing and stapling:
// each of those changes the bytes.
// Usage: node scripts/release-files.mjs <folder with the signed .dmg, .zip and .exe>
import { hash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stepsOf } from './mac-steps.mjs'
import { signedFiles, versionFile } from './release-files-core.mjs'
import { checksumLine, fileSha256 } from './windows-bundle.mjs'

const [folder] = process.argv.slice(2)
if (!folder) {
  console.error(
    'release-files failed: run it as `node scripts/release-files.mjs <folder with the signed files>`.'
  )
  process.exit(1)
}

const step = stepsOf('release-files')
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const { dmg, macUpdate, windowsUpdate } = signedFiles(version)
const signedNames = [dmg, macUpdate, windowsUpdate]
const versionFiles = [
  { name: 'latest-mac.yml', updateName: macUpdate },
  { name: 'latest.yml', updateName: windowsUpdate }
]
const info = {
  version,
  releaseDate: new Date().toISOString(),
  releaseNotes: await readFile('CHANGELOG.md', 'utf8')
}

await step('find the signed files', [], async () => {
  const found = (await readdir(folder)).sort()
  if (found.join('\n') !== [...signedNames].sort().join('\n'))
    throw new Error(
      `${folder} must hold ${signedNames.join(', ')} and nothing else; it holds ${found.join(', ') || 'nothing'}.`
    )
})

await step('write the version files', [], async () => {
  for (const { name, updateName } of versionFiles)
    await writeFile(join(folder, name), await versionFileFor(updateName))
})

await step('write SHA256SUMS', [], async () => {
  const lines = []
  for (const name of [...signedNames, ...versionFiles.map((file) => file.name)])
    lines.push(checksumLine(await fileSha256(join(folder, name)), name))
  await writeFile(join(folder, 'SHA256SUMS'), lines.join(''))
  console.log(lines.join(''))
})

await step('check the version files against the signed files', [], async () => {
  for (const { name, updateName } of versionFiles)
    if ((await readFile(join(folder, name), 'utf8')) !== (await versionFileFor(updateName)))
      throw new Error(`${name} does not hold the size and SHA-512 of the signed ${updateName}.`)
})

/** @param {string} updateName */
async function versionFileFor(updateName) {
  const bytes = await readFile(join(folder, updateName))
  return versionFile(info, {
    url: updateName,
    size: bytes.length,
    sha512: hash('sha512', bytes, 'base64')
  })
}
