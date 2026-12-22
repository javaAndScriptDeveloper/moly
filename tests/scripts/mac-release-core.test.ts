import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import manifest from '../../package.json'
import {
  ENTITLEMENTS,
  HELPER_ENTITLEMENTS,
  NOTARY_PROFILE_VAR,
  RELEASE_DIR,
  developerIdConfig,
  developerIdSecrets,
  gatekeeperAccepts,
  identityFor,
  notaryAuth,
  parseIdentities,
  parseSignature,
  parseSubmission,
  pickIdentity,
  redact,
  rejectionReport,
  releaseConfig,
  releaseEnv,
  sameSigner,
  secretsOf
} from '../../scripts/mac-release-core.mjs'
import { fakeBin } from '../fixtures/fake-launchers'
import { onMac, pathOf, systemPath } from '../fixtures/platform'

const HASH_A = 'A'.repeat(40)
const HASH_B = 'B'.repeat(40)
const HASH_DEV = 'C'.repeat(40)
const developerId = { hash: HASH_A, name: 'Developer ID Application: Jane Roe (ABCDE12345)' }
const secondDeveloperId = { hash: HASH_B, name: 'Developer ID Application: Side Co (ZYXWV98765)' }
const appleDevelopment = {
  hash: HASH_DEV,
  name: 'Apple Development: jane@example.test (QWERT12345)'
}

describe('parseIdentities', () => {
  it('reads each valid identity and skips the count line', () => {
    const output = [
      `  1) ${HASH_DEV} "${appleDevelopment.name}"`,
      `  2) ${HASH_A} "${developerId.name}"`,
      '     2 valid identities found'
    ].join('\n')
    expect(parseIdentities(output)).toEqual([appleDevelopment, developerId])
  })

  it('finds nothing in an empty keychain', () => {
    expect(parseIdentities('     0 valid identities found\n')).toEqual([])
  })
})

describe('developerIdSecrets', () => {
  it("gives each Developer ID certificate's hash, name, holder and Team ID, and nothing else", () => {
    const output = [
      `  1) ${HASH_DEV} "${appleDevelopment.name}"`,
      `  2) ${HASH_A} "${developerId.name}"`,
      `  3) ${HASH_B} "${secondDeveloperId.name}"`,
      '     3 valid identities found'
    ].join('\n')
    expect(developerIdSecrets(output)).toEqual([
      ...secretsOf(developerId),
      ...secretsOf(secondDeveloperId)
    ])
  })
})

describe('pickIdentity', () => {
  it('picks the only Developer ID Application identity', () => {
    expect(pickIdentity([appleDevelopment, developerId], undefined)).toBe(developerId)
  })

  it('stops when no identity is installed', () => {
    expect(() => pickIdentity([], undefined)).toThrow(
      /^no Developer ID Application certificate is in the keychain\. Download it/
    )
  })

  it('stops when only identities that cannot sign a release are installed', () => {
    expect(() => pickIdentity([appleDevelopment], undefined)).toThrow(
      /only 1 other kind of code-signing identity, which cannot sign a release/
    )
  })

  it('asks for CSC_NAME when several Developer ID identities are installed', () => {
    expect(() => pickIdentity([developerId, secondDeveloperId], undefined)).toThrow(
      /2 Developer ID Application certificates .* Set CSC_NAME/
    )
  })

  it.each([['Side Co'], [HASH_B], [HASH_B.toLowerCase()], [`  ${secondDeveloperId.name}  `]])(
    'picks the one CSC_NAME %s names',
    (wanted) => {
      expect(pickIdentity([developerId, secondDeveloperId], wanted)).toBe(secondDeveloperId)
    }
  )

  it('stops when CSC_NAME matches no Developer ID identity', () => {
    expect(() => pickIdentity([developerId, appleDevelopment], 'jane@example.test')).toThrow(
      /^CSC_NAME matches no Developer ID Application certificate/
    )
  })

  it('never names an identity in its messages', () => {
    const cases: [(typeof developerId)[], string | undefined][] = [
      [[appleDevelopment], undefined],
      [[developerId, secondDeveloperId], undefined],
      [[developerId, secondDeveloperId], 'Developer ID'],
      [[developerId], 'Nobody']
    ]
    for (const [identities, wanted] of cases) {
      const message = (() => {
        try {
          pickIdentity(identities, wanted)
          return ''
        } catch (error) {
          return (error as Error).message
        }
      })()
      expect(message).not.toBe('')
      for (const secret of [
        'Jane Roe',
        'Side Co',
        'jane@example.test',
        'ABCDE12345',
        'ZYXWV98765',
        'QWERT12345',
        HASH_A,
        HASH_B,
        HASH_DEV
      ])
        expect(message).not.toContain(secret)
    }
  })
})

const developerIdSigned = [
  'Executable=/Applications/Moly.app/Contents/MacOS/Moly',
  'Identifier=dev.molylab.app',
  'CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=27+7 location=embedded',
  `Authority=${developerId.name}`,
  'Authority=Developer ID Certification Authority',
  'Authority=Apple Root CA',
  'TeamIdentifier=ABCDE12345'
].join('\n')
const adhocSigned = [
  'Executable=/Applications/Moly.app/Contents/MacOS/Moly',
  'CodeDirectory v=20400 size=1234 flags=0x2(adhoc) hashes=27+7 location=embedded',
  'Signature=adhoc',
  'TeamIdentifier=not set'
].join('\n')
const installedSignature = {
  kind: 'developer-id',
  authority: developerId.name,
  teamId: 'ABCDE12345'
} as const

describe('parseSignature', () => {
  it('reads an ad-hoc signature', () => {
    expect(parseSignature(adhocSigned)).toEqual({ kind: 'adhoc' })
  })

  it("reads a Developer ID signature's leaf Authority and Team ID", () => {
    expect(parseSignature(developerIdSigned)).toEqual(installedSignature)
  })

  it('gives null for any other signature', () => {
    const appleDevelopmentSigned = developerIdSigned
      .replace(developerId.name, appleDevelopment.name)
      .replace('Developer ID Certification Authority', 'Apple Worldwide Developer Relations')
    expect(parseSignature(appleDevelopmentSigned)).toBeNull()
    expect(parseSignature(developerIdSigned.replace('ABCDE12345', 'ZYXWV98765'))).toBeNull()
    expect(parseSignature('')).toBeNull()
  })
})

describe('identityFor', () => {
  it("picks the identity with the installed copy's Authority and Team ID", () => {
    expect(
      identityFor([appleDevelopment, secondDeveloperId, developerId], installedSignature)
    ).toBe(developerId)
  })

  it('stops without naming anyone when no identity signs like the installed copy', () => {
    const message = (() => {
      try {
        identityFor([appleDevelopment, secondDeveloperId], installedSignature)
        return ''
      } catch (error) {
        return (error as Error).message
      }
    })()
    expect(message).toMatch(/^no certificate in this Mac's keychain signs like the installed copy/)
    expect(message).not.toMatch(/Jane Roe|Side Co|ABCDE12345|ZYXWV98765/)
  })
})

describe('sameSigner', () => {
  it('holds only for the same Developer ID Authority and Team ID', () => {
    expect(sameSigner(installedSignature, installedSignature)).toBe(true)
    expect(sameSigner({ kind: 'adhoc' }, installedSignature)).toBe(false)
    expect(sameSigner(null, installedSignature)).toBe(false)
    expect(
      sameSigner({ ...installedSignature, authority: secondDeveloperId.name }, installedSignature)
    ).toBe(false)
    expect(sameSigner({ ...installedSignature, teamId: 'ZYXWV98765' }, installedSignature)).toBe(
      false
    )
  })
})

describe('notaryAuth', () => {
  const apiKey = {
    MOLY_NOTARY_KEY: '/tmp/key.p8',
    MOLY_NOTARY_KEY_ID: 'KEY123',
    MOLY_NOTARY_ISSUER: 'issuer-uuid'
  }

  it.each([[undefined], [''], ['   ']])(
    'stops when neither is set and the profile is %j',
    (value) => {
      expect(() => notaryAuth({ [NOTARY_PROFILE_VAR]: value })).toThrow(
        /^MOLY_NOTARY_PROFILE is not set\. .*xcrun notarytool store-credentials.*App Store Connect API key/
      )
    }
  )

  it('signs in with the keychain profile, which wins over an API key', () => {
    expect(notaryAuth({ ...apiKey, [NOTARY_PROFILE_VAR]: ' moly-notary ' }).args).toEqual([
      '--keychain-profile',
      'moly-notary'
    ])
  })

  it('signs in with an App Store Connect API key', () => {
    expect(notaryAuth(apiKey).args).toEqual([
      '--key',
      '/tmp/key.p8',
      '--key-id',
      'KEY123',
      '--issuer',
      'issuer-uuid'
    ])
  })

  it('names what an incomplete API key lacks', () => {
    expect(() =>
      notaryAuth({ ...apiKey, MOLY_NOTARY_KEY_ID: ' ', MOLY_NOTARY_ISSUER: undefined })
    ).toThrow(/^MOLY_NOTARY_KEY_ID, MOLY_NOTARY_ISSUER not set\./)
  })
})

describe('redact', () => {
  const secrets = secretsOf(developerId)

  it('masks the certificate name, its holder, Team ID and hash in any case', () => {
    const output = [
      `signing identityName=${developerId.name} identityHash=${HASH_A}`,
      'TeamIdentifier=ABCDE12345',
      'Authority=Jane Roe',
      `cdhash ${HASH_A.toLowerCase()}`
    ].join('\n')
    expect(redact(output, secrets)).toBe(
      [
        'signing identityName=[signing identity] identityHash=[signing identity]',
        'TeamIdentifier=[signing identity]',
        'Authority=[signing identity]',
        'cdhash [signing identity]'
      ].join('\n')
    )
  })

  it('leaves words that only contain a secret alone', () => {
    const short = secretsOf({ hash: HASH_A, name: 'Developer ID Application: Moly (ABCDE12345)' })
    expect(redact('dist/release/mac-arm64/Moly Lab.app MolyLab', short)).toBe(
      'dist/release/mac-arm64/[signing identity] Lab.app MolyLab'
    )
  })
})

describe('developerIdConfig', () => {
  it('signs the usual app folder in dist with the identity and hardened runtime', () => {
    const config = developerIdConfig(manifest.build, HASH_A)
    expect(config.mac).toMatchObject({
      target: 'dir',
      identity: HASH_A,
      hardenedRuntime: true,
      entitlements: ENTITLEMENTS,
      entitlementsInherit: HELPER_ENTITLEMENTS,
      notarize: false,
      extendInfo: manifest.build.mac.extendInfo
    })
    expect(config.forceCodeSigning).toBe(true)
    expect(config).not.toHaveProperty('directories')
  })
})

describe('releaseConfig', () => {
  const config = releaseConfig(manifest.build, HASH_A)

  it('signs with the identity, hardened runtime and entitlements, and notarizes', () => {
    expect(config.mac).toMatchObject({
      target: 'dmg',
      identity: HASH_A,
      hardenedRuntime: true,
      entitlements: ENTITLEMENTS,
      entitlementsInherit: HELPER_ENTITLEMENTS,
      notarize: false,
      icon: manifest.build.mac.icon,
      extendInfo: manifest.build.mac.extendInfo
    })
    expect(config.forceCodeSigning).toBe(true)
    expect(config.dmg).toEqual({ sign: true })
  })

  it('writes to dist/release and leaves the ad-hoc build config as it is', () => {
    expect(config.directories.output).toBe(RELEASE_DIR)
    expect(config.files).toEqual(manifest.build.files)
    expect(manifest.build.mac.identity).toBeNull()
    expect(manifest.build.mac.target).toBe('dir')
  })
})

describe('releaseEnv', () => {
  it('drops a certificate file so signing uses the identity from the keychain', () => {
    const env = releaseEnv({
      LANG: 'en_US.UTF-8',
      APPLE_KEYCHAIN: 'notary.keychain-db',
      CSC_LINK: 'cert.p12',
      CSC_KEY_PASSWORD: 'secret'
    })
    expect(env).toEqual({ LANG: 'en_US.UTF-8', APPLE_KEYCHAIN: 'notary.keychain-db' })
  })
})

describe('parseSubmission', () => {
  it('reads the submission id and status', () => {
    expect(
      parseSubmission('{"id":"0f1e","status":"Invalid","message":"Processing complete"}')
    ).toEqual({ id: '0f1e', status: 'Invalid', message: 'Processing complete' })
  })

  it.each([[''], ['Error: HTTP status code: 401'], ['{"status":"Accepted"}']])(
    'gives null for %j',
    (output) => {
      expect(parseSubmission(output)).toBeNull()
    }
  )
})

describe('rejectionReport', () => {
  it("quotes the outcome and notarytool's log", () => {
    const submission = { id: '0f1e', status: 'Invalid', message: 'Processing complete' }
    const log = '{\n  "status": "Invalid",\n  "issues": [{ "path": "Moly.dmg" }]\n}\n'
    expect(rejectionReport(submission, log)).toBe(
      `Apple did not accept the .dmg (Invalid: Processing complete).\nnotarytool log:\n${log.trim()}`
    )
  })
})

describe('gatekeeperAccepts', () => {
  it('accepts a notarized Developer ID app', () => {
    expect(
      gatekeeperAccepts(
        'dist/release/mac-arm64/Moly.app: accepted\nsource=Notarized Developer ID\norigin=[signing identity]\n'
      )
    ).toBe(true)
  })

  it.each([
    ['an app that is only Developer ID signed', 'Moly.app: accepted\nsource=Developer ID\n'],
    ['a rejected app', 'Moly.app: rejected\nsource=Unnotarized Developer ID\n'],
    ['an ad-hoc app', 'Moly.app: rejected\nsource=no usable signature\n']
  ])('refuses %s', (_, output) => {
    expect(gatekeeperAccepts(output)).toBe(false)
  })
})

describe('package-mac-release', () => {
  const SCRIPT = fileURLToPath(new URL('../../scripts/package-mac-release.mjs', import.meta.url))

  it.runIf(onMac)('stops before building when no notary sign-in is set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'moly-release-test-'))
    try {
      mkdirSync(join(dir, 'node_modules'))
      const built = join(dir, 'built')
      const security = join(dir, 'security.mjs')
      const npm = join(dir, 'npm.mjs')
      writeFileSync(
        security,
        `console.log(${JSON.stringify(`  1) ${HASH_A} "${developerId.name}"`)})\n`
      )
      writeFileSync(
        npm,
        `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(built)}, '')\n`
      )
      const bin = await fakeBin(join(dir, 'bin'), { security, npm })
      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: pathOf(bin, systemPath()), HOME: dir }
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(
        'package:release failed to check the notary sign-in: MOLY_NOTARY_PROFILE is not set.'
      )
      expect(existsSync(built)).toBe(false)
      expect(`${result.stdout}${result.stderr}`).not.toMatch(/Jane Roe|ABCDE12345|AAAAAAAA/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('package-mac-like', () => {
  const SCRIPT = fileURLToPath(new URL('../../scripts/package-mac-like.mjs', import.meta.url))
  const APP = join('dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Moly.app')
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  interface Installed {
    // What `codesign -dv` writes to stderr for the installed copy; null when there is none.
    signature: string | null
    codesignExit?: number
    identities?: string
    npmExit?: number
  }

  interface LikeRun {
    result: SpawnSyncReturns<string>
    calls: string
    appLeft: boolean
  }

  async function packageLike(o: Installed): Promise<LikeRun> {
    const dir = mkdtempSync(join(tmpdir(), 'moly-like-test-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'node_modules'))
    mkdirSync(join(dir, APP), { recursive: true })
    const installed = join(dir, 'installed', 'Moly.app')
    if (o.signature !== null) mkdirSync(installed, { recursive: true })
    const npmCalls = join(dir, 'npm-calls')
    const fakes = {
      codesign: join(dir, 'codesign.mjs'),
      security: join(dir, 'security.mjs'),
      npm: join(dir, 'npm.mjs')
    }
    writeFileSync(
      fakes.codesign,
      `console.error(${JSON.stringify(o.signature ?? '')})\nprocess.exitCode = ${o.codesignExit ?? 0}\n`
    )
    writeFileSync(fakes.security, `console.log(${JSON.stringify(o.identities ?? '')})\n`)
    writeFileSync(
      fakes.npm,
      `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(npmCalls)}, process.argv.slice(2).join(' ') + '\\n')\nprocess.exitCode = ${o.npmExit ?? 0}\n`
    )
    const bin = await fakeBin(join(dir, 'bin'), fakes)
    const result = spawnSync(process.execPath, [SCRIPT, installed], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: pathOf(bin, systemPath()), HOME: dir }
    })
    const calls = existsSync(npmCalls) ? readFileSync(npmCalls, 'utf8') : ''
    return { result, calls, appLeft: existsSync(join(dir, APP)) }
  }

  it.runIf(onMac).each([
    ['the installed copy is an everyday build', adhocSigned],
    ['there is no installed copy', null]
  ])('packages ad-hoc when %s', async (_, signature) => {
    const { result, calls } = await packageLike({ signature })
    expect(result.status).toBe(0)
    expect(calls).toBe('run package\n')
  })

  it.runIf(onMac)('leaves no app when the ad-hoc build fails', async () => {
    const { result, appLeft } = await packageLike({ signature: adhocSigned, npmExit: 2 })
    expect(result.status).toBe(2)
    expect(appLeft).toBe(false)
  })

  it.runIf(onMac).each([
    [
      'an Apple Development copy',
      { signature: developerIdSigned.replace(developerId.name, appleDevelopment.name) },
      'is signed neither ad-hoc nor with a Developer ID Application certificate'
    ],
    [
      'an unsigned copy',
      { signature: 'Moly.app: code object is not signed at all', codesignExit: 1 },
      'is not signed, so there is no build to match.'
    ]
  ])('refuses %s and leaves no app', async (_, installed, reason) => {
    const { result, calls, appLeft } = await packageLike(installed)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("package:like failed to read the installed copy's signature")
    expect(result.stderr).toContain(reason)
    expect(calls).toBe('')
    expect(appLeft).toBe(false)
  })

  it.runIf(onMac)(
    "stops before building and leaves no app when this Mac lacks the installed copy's certificate",
    async () => {
      const { result, calls, appLeft } = await packageLike({
        signature: developerIdSigned,
        identities: `  1) ${HASH_B} "${secondDeveloperId.name}"`
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(
        "package:like failed to find the installed copy's certificate: no certificate in this Mac's keychain signs like the installed copy"
      )
      expect(calls).toBe('')
      expect(appLeft).toBe(false)
      expect(`${result.stdout}${result.stderr}`).not.toMatch(/Jane Roe|ABCDE12345/)
    }
  )
})
