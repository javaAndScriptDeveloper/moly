import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import manifest from '../package.json'
import {
  APP_ROOT,
  REQUIRED_APP_FILES,
  bundleProblems,
  checksumLine,
  fuseState,
  installerChecksum,
  isMachO
} from '../scripts/windows-bundle.mjs'

const goodListing = [
  'Moly.exe',
  'resources/app/package.json',
  ...REQUIRED_APP_FILES.map((file) => `${APP_ROOT}/${file}`),
  'resources/app/resources/codex/molylab.rules',
  'resources/app/resources/git-hooks/molylab-hook'
]

describe('bundleProblems', () => {
  it('finds nothing wrong in a correct bundle', () => {
    expect(bundleProblems(goodListing, [], 'on')).toEqual([])
  })

  it.each([
    ['Moly.exe', 'Moly.exe'],
    ['resources/app/out/main/build.json', 'resources/app/out/main/build.json'],
    [
      'resources/app/node_modules/@agentclientprotocol/codex-acp/dist/index.js',
      'resources/app/node_modules/@agentclientprotocol/codex-acp/dist/index.js'
    ],
    ['resources/app/resources/git-hooks/molylab-hook', 'resources/app/resources/git-hooks/']
  ])('reports a bundle without %s', (removed, named) => {
    const problems = bundleProblems(
      goodListing.filter((file) => file !== removed),
      [],
      'on'
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(named)
  })

  it.each([
    [
      'resources/app/node_modules/@openai/codex-win32-x64/vendor/codex.exe',
      'node_modules/@openai/codex-win32-x64/'
    ],
    [
      'resources/app/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
      'node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/'
    ],
    ['resources/app/node_modules/fsevents/fsevents.node', 'node_modules/fsevents/']
  ])('reports a packed %s', (extra, named) => {
    const problems = bundleProblems([...goodListing, extra, `${extra}.sig`], [], 'on')
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(named)
  })

  it('reports each macOS binary by its path', () => {
    const dylib = 'resources/app/node_modules/sharp/lib/libvips.dylib'
    expect(bundleProblems([...goodListing, dylib], [dylib], 'on')).toEqual([
      `macOS binary: ${dylib}`
    ])
  })

  it('keeps vendor packages that are not a platform CLI', () => {
    const packages = [
      'resources/app/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
      'resources/app/node_modules/@openai/codex/bin/codex.js',
      'resources/app/node_modules/@openai/codex-sdk-node/index.js'
    ]
    expect(bundleProblems([...goodListing, ...packages], [], 'on')).toEqual([])
  })

  it.each(['off', 'missing'] as const)('reports a RunAsNode fuse that is %s', (fuse) => {
    expect(bundleProblems(goodListing, [], fuse)).toEqual([
      `RunAsNode fuse is ${fuse}, expected on`
    ])
  })
})

it('reads a fuse from its byte in the fuse wire', () => {
  expect([0x31, 0x30, 0x72, undefined].map(fuseState)).toEqual(['on', 'off', 'missing', 'missing'])
})

it('tells Mach-O files from Windows executables by their first bytes', () => {
  expect(isMachO(Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe))).toBe(true)
  expect(isMachO(Uint8Array.of(0xca, 0xfe, 0xba, 0xbe))).toBe(true)
  expect(isMachO(Uint8Array.of(0x4d, 0x5a, 0x90, 0x00))).toBe(false)
  expect(isMachO(Uint8Array.of(0xcf, 0xfa))).toBe(false)
})

it('writes a checksum line sha256sum and Get-FileHash users can compare', () => {
  const hex = 'ab'.repeat(32)
  expect(checksumLine(hex, 'Moly-Setup-0.1.0-x64.exe')).toBe(`${hex}  Moly-Setup-0.1.0-x64.exe\n`)
})

it('reads the installer and its checksum back from SHA256SUMS', () => {
  const hex = 'ab'.repeat(32)
  expect(installerChecksum(checksumLine(hex, 'Moly-Setup-0.1.0-x64.exe'))).toEqual({
    sha256: hex,
    installer: 'Moly-Setup-0.1.0-x64.exe'
  })
  expect(() => installerChecksum('')).toThrow('SHA256SUMS names no installer')
})

it('builds a per-user one-click x64 installer without touching the macOS build', () => {
  const { build } = manifest
  expect(build.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }])
  expect(build.nsis).toMatchObject({
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: false
  })
  expect('electronFuses' in build).toBe(false)
  expect(build.mac).toMatchObject({ target: 'dir', identity: null, icon: 'build/icon.icns' })
})

it('ships an icon with a 256 px entry among at least six sizes', () => {
  const icon = readFileSync(new URL('../build/icon.ico', import.meta.url))
  expect([...icon.subarray(0, 4)]).toEqual([0x00, 0x00, 0x01, 0x00])
  const count = icon.readUInt16LE(4)
  expect(count).toBeGreaterThanOrEqual(6)
  const widths = Array.from({ length: count }, (_, entry) => icon[6 + entry * 16])
  expect(widths).toContain(0)
})
