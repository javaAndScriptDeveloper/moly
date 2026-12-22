import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { signables } from '../../scripts/mac-bundle-files.mjs'
import { ENTITLEMENTS, HELPER_ENTITLEMENTS } from '../../scripts/mac-release-core.mjs'
import {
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
} from '../../scripts/mac-sign-core.mjs'

const TEAM = 'ABCDE12345'
const developerIdRequirement = (identifier: string, team: string): string =>
  `Executable=/x\ndesignated => identifier "${identifier}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = ${team}\n`

// What `codesign -d --entitlements - --xml` prints: one line, no indentation.
const signedXml = (file: string): string => readFileSync(file, 'utf8').replace(/\n\s*/g, '')

describe('signingOrder', () => {
  it('signs nested code first, the same depth in name order', () => {
    expect(
      signingOrder([
        'Frameworks/Electron Framework.framework',
        'MacOS/Moly',
        'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
        'Frameworks/Moly Helper.app/Contents/MacOS/Moly Helper',
        'Frameworks/Moly Helper.app',
        'Frameworks/Mantle.framework'
      ])
    ).toEqual([
      'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
      'Frameworks/Moly Helper.app/Contents/MacOS/Moly Helper',
      'Frameworks/Electron Framework.framework',
      'Frameworks/Mantle.framework',
      'Frameworks/Moly Helper.app',
      'MacOS/Moly'
    ])
  })
})

describe('leftUnsigned', () => {
  it.each([
    ['PlugIns', true],
    ['PlugIns/Thing.bundle/Contents/MacOS/Thing', true],
    ['Library/Extensions/Driver.kext', true],
    ['Resources/app/node_modules/playwright/.local-browsers/chromium/x', true],
    ['Resources/app/node_modules/puppeteer/.local-chromium/x', true],
    ['MacOS/Moly', false],
    ['Resources/app/node_modules/better/build/Release/addon.node', false]
  ])('%s → %s', (path, unsigned) => {
    expect(leftUnsigned(path)).toBe(unsigned)
  })
})

describe('codesignArgs and entitlementsFor', () => {
  it('signs the app with its entitlements and the rest with the helpers', () => {
    expect(entitlementsFor(true)).toBe(ENTITLEMENTS)
    expect(entitlementsFor(false)).toBe(HELPER_ENTITLEMENTS)
  })

  it('forces, timestamps and hardens every signature, with no identifier or requirement', () => {
    expect(codesignArgs('HASH', HELPER_ENTITLEMENTS, '/a/Moly.app/Contents/MacOS/x')).toEqual([
      '--sign',
      'HASH',
      '--force',
      '--timestamp',
      '--options',
      'runtime',
      '--entitlements',
      HELPER_ENTITLEMENTS,
      '/a/Moly.app/Contents/MacOS/x'
    ])
  })
})

describe('entitlementsProblem', () => {
  const app = readFileSync(ENTITLEMENTS, 'utf8')
  const helper = readFileSync(HELPER_ENTITLEMENTS, 'utf8')

  it.each([
    ['the app', ENTITLEMENTS, app],
    ['a helper', HELPER_ENTITLEMENTS, helper]
  ])('accepts %s signed with exactly its entitlements file', (_what, file, expected) => {
    expect(entitlementsProblem(signedXml(file), expected, 'x')).toBeNull()
  })

  it('names what the app lacks when it got the helper entitlements', () => {
    expect(entitlementsProblem(signedXml(HELPER_ENTITLEMENTS), app, 'Moly.app')).toMatch(
      /^Moly\.app is not signed with the expected entitlements\. Missing or different: com\.apple\.security\.device\.camera, /
    )
  })

  it('names entitlements a helper should not have', () => {
    expect(entitlementsProblem(signedXml(ENTITLEMENTS), helper, 'Moly Helper.app')).toMatch(
      /Not expected: com\.apple\.security\.device\.camera, .*automation\.apple-events\.$/
    )
  })

  it('counts a value turned false as different', () => {
    expect(
      entitlementsProblem(
        signedXml(HELPER_ENTITLEMENTS).replace('<true/>', '<false/>'),
        helper,
        'x'
      )
    ).toMatch(/Missing or different: com\.apple\.security\.cs\.allow-jit\./)
  })

  it('refuses an entitlements file with none in it', () => {
    expect(entitlementsProblem('<dict/>', '<plist><dict/></plist>', 'x')).toMatch(
      /lists no entitlements/
    )
  })
})

describe('designatedRequirementProblem', () => {
  it("accepts a Developer ID app's requirement", () => {
    expect(
      designatedRequirementProblem(
        developerIdRequirement('dev.molylab.app', TEAM),
        'dev.molylab.app',
        TEAM
      )
    ).toBeNull()
  })

  it('accepts the team quoted', () => {
    expect(
      designatedRequirementProblem(
        developerIdRequirement('dev.molylab.app', `"${TEAM}"`),
        'dev.molylab.app',
        TEAM
      )
    ).toBeNull()
  })

  it('names what differs, never the team', () => {
    const problem = designatedRequirementProblem(
      developerIdRequirement('dev.other.app', 'ZYXWV98765'),
      'dev.molylab.app',
      TEAM
    )
    expect(problem).toBe(
      "the app's designated requirement does not hold the bundle identifier, the certificate's team."
    )
    expect(problem).not.toMatch(new RegExp(`${TEAM}|ZYXWV98765`))
  })

  it('does not take a longer team that starts with this one', () => {
    expect(
      designatedRequirementProblem(
        developerIdRequirement('dev.molylab.app', `${TEAM}9`),
        'dev.molylab.app',
        TEAM
      )
    ).toMatch(/the certificate's team/)
  })

  it('refuses an ad-hoc requirement', () => {
    expect(
      designatedRequirementProblem('designated => cdhash H"0123"\n', 'dev.molylab.app', TEAM)
    ).toMatch(/does not hold the bundle identifier, Apple's anchor, .*the certificate's team\.$/)
    expect(designatedRequirementProblem('', 'dev.molylab.app', TEAM)).toMatch(/no designated/)
  })
})

describe('teamIdOf', () => {
  it('reads the Team ID at the end of the certificate name', () => {
    expect(teamIdOf(`Developer ID Application: Jane Roe (${TEAM})`)).toBe(TEAM)
    expect(teamIdOf('Developer ID Application: Jane Roe')).toBeNull()
  })
})

describe('the .dmg', () => {
  it('is named and labelled as electron-builder names it', () => {
    expect(dmgName('0.2.0', 'arm64')).toBe('Moly-0.2.0-arm64.dmg')
    expect(volumeName('0.2.0', 'arm64')).toBe('Moly 0.2.0-arm64')
    expect(volumeName('0.2.0', 'x64')).toBe('Moly 0.2.0')
  })

  it('is a compressed HFS+ image signed with the identity alone', () => {
    expect(hdiutilArgs('/tmp/s', 'Moly 0.2.0-arm64', '/out/x.dmg')).toEqual([
      'create',
      '-volname',
      'Moly 0.2.0-arm64',
      '-srcfolder',
      '/tmp/s',
      '-fs',
      'HFS+',
      '-format',
      'UDZO',
      '-imagekey',
      'zlib-level=9',
      '-ov',
      '/out/x.dmg'
    ])
    expect(dmgSignArgs('HASH', '/out/x.dmg')).toEqual(['--sign', 'HASH', '/out/x.dmg'])
  })
})

describe('signables', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const file = (path: string, bytes: number[]): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), Buffer.from(bytes))
  }
  const thin = [0xcf, 0xfa, 0xed, 0xfe, 0, 0]
  const fat = [0xca, 0xfe, 0xba, 0xbe, 0, 0]

  it('finds Mach-O files and bundles, not other files or links', async () => {
    root = mkdtempSync(join(tmpdir(), 'moly-bundle-'))
    file('MacOS/Moly', thin)
    file('Frameworks/Electron Framework.framework/Versions/A/Electron Framework', thin)
    symlinkSync('A', join(root, 'Frameworks/Electron Framework.framework/Versions/Current'))
    symlinkSync(
      'Versions/Current/Electron Framework',
      join(root, 'Frameworks/Electron Framework.framework/Electron Framework')
    )
    file('Frameworks/Moly Helper.app/Contents/MacOS/Moly Helper', thin)
    file('Resources/app/node_modules/addon/build/Release/addon.node', fat)
    file('Resources/icon.icns', [0x69, 0x63, 0x6e, 0x73, 0, 0])
    file('Resources/tiny', [0xcf, 0xfa])
    expect((await signables(root)).sort()).toEqual([
      'Frameworks/Electron Framework.framework',
      'Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
      'Frameworks/Moly Helper.app',
      'Frameworks/Moly Helper.app/Contents/MacOS/Moly Helper',
      'MacOS/Moly',
      'Resources/app/node_modules/addon/build/Release/addon.node'
    ])
  })
})
