// @ts-check
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'

export const UNPACKED_DIR = 'dist/win-unpacked'
export const APP_ROOT = 'resources/app'
export const EXECUTABLE = 'Moly.exe'

/** Paths under APP_ROOT that a working app cannot start without. */
export const REQUIRED_APP_FILES = [
  'out/main/index.js',
  'out/preload/index.js',
  'out/renderer/index.html',
  'out/main/build.json',
  'out/main/guard-policy.js',
  'out/main/lid-watchdog.js',
  'resources/app-update.yml',
  'node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js',
  'node_modules/@agentclientprotocol/codex-acp/dist/index.js'
]

const REQUIRED_APP_FOLDERS = ['resources/codex/', 'resources/git-hooks/']

// The vendors' bundled CLI binaries: Moly runs the CLI the user installed, never these.
const FORBIDDEN_FOLDERS = [
  /^(?:.*\/)?node_modules\/@anthropic-ai\/claude-agent-sdk-(?:darwin|linux|win32)-[^/]+\//,
  /^(?:.*\/)?node_modules\/@openai\/codex-(?:darwin|linux|win32)-[^/]+\//,
  /^(?:.*\/)?node_modules\/fsevents\//
]

/** @typedef {'on' | 'off' | 'missing'} FuseState */

/**
 * The state of one fuse from its byte in Electron's fuse wire: ASCII '1' is on, '0' is off;
 * anything else, or no byte at all, means this Electron has no such fuse.
 * @param {number | undefined} wireByte
 * @returns {FuseState}
 */
export function fuseState(wireByte) {
  if (wireByte === 0x31) return 'on'
  if (wireByte === 0x30) return 'off'
  return 'missing'
}

/**
 * Problems found in the unpacked app; empty when it is good.
 * @param {readonly string[]} files '/'-separated paths under UNPACKED_DIR
 * @param {readonly string[]} machOFiles those of `files` that are Mach-O binaries
 * @param {FuseState} runAsNodeFuse
 * @returns {string[]}
 */
export function bundleProblems(files, machOFiles, runAsNodeFuse) {
  const present = new Set(files)
  const problems = []
  if (!present.has(EXECUTABLE)) problems.push(`missing ${EXECUTABLE}`)
  for (const file of REQUIRED_APP_FILES) {
    const path = `${APP_ROOT}/${file}`
    if (!present.has(path)) problems.push(`missing ${path}`)
  }
  for (const folder of REQUIRED_APP_FOLDERS) {
    const path = `${APP_ROOT}/${folder}`
    if (!files.some((file) => file.startsWith(path))) problems.push(`empty ${path}`)
  }
  const forbidden = new Set()
  for (const file of files) {
    for (const pattern of FORBIDDEN_FOLDERS) {
      const match = pattern.exec(file)
      if (match) forbidden.add(match[0])
    }
  }
  for (const path of forbidden) problems.push(`must not be packed: ${path}`)
  for (const file of machOFiles) problems.push(`macOS binary: ${file}`)
  if (runAsNodeFuse !== 'on') problems.push(`RunAsNode fuse is ${runAsNodeFuse}, expected on`)
  return problems
}

/**
 * One line in the format `sha256sum -c` reads; PowerShell's Get-FileHash prints the same hex.
 * @param {string} sha256Hex
 * @param {string} fileName
 */
export function checksumLine(sha256Hex, fileName) {
  return `${sha256Hex}  ${fileName}\n`
}

/**
 * The installer's name and SHA-256 from a SHA256SUMS file `checksumLine` wrote.
 * @param {string} sums
 */
export function installerChecksum(sums) {
  const match = /^([0-9a-f]{64}) {2}(\S+\.exe)$/m.exec(sums)
  if (!match?.[1] || !match[2]) throw new Error('SHA256SUMS names no installer')
  return { sha256: match[1], installer: match[2] }
}

/** @param {string} path @returns {Promise<string>} the file's SHA-256 in hex */
export async function fileSha256(path) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

const MACH_O_MAGICS = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]

/**
 * True for a Mach-O file, thin or fat, from its first four bytes.
 * @param {Uint8Array} head
 */
export function isMachO(head) {
  if (head.length < 4) return false
  const magic = new DataView(head.buffer, head.byteOffset, 4).getUint32(0)
  return MACH_O_MAGICS.includes(magic)
}
