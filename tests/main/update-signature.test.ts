import { describe, expect, it, vi } from 'vitest'
import {
  checkUpdateSignature,
  parseSignature,
  signedAlike,
  type Codesign,
  type Signature
} from '../../src/main/self-update/update-signature'

const ADHOC = `Executable=/Applications/Moly Lab.app/Contents/MacOS/Moly Lab
Identifier=dev.molylab.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=296 flags=0x2(adhoc) hashes=3+3 location=embedded
Signature=adhoc
Info.plist entries=32
TeamIdentifier=not set
Sealed Resources version=2 rules=13 files=4008
Internal requirements count=0 size=12
`

const developerId = (team: string, identifier = 'dev.molylab.app'): string =>
  `Executable=/Applications/Moly Lab.app/Contents/MacOS/Moly Lab
Identifier=${identifier}
CodeDirectory v=20500 size=296 flags=0x10000(runtime) hashes=3+3 location=embedded
Signature size=9000
Authority=Developer ID Application: Example Maker (${team})
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=1 Dec 2026 at 10:00:00
TeamIdentifier=${team}
`

const NOT_SIGNED = '/tmp/Moly Lab.app: code object is not signed at all\n'
const RELEASE = developerId('TEAM000001')

function signed(output: string): Signature {
  const signature = parseSignature(output)
  if (!signature) throw new Error('expected a signature')
  return signature
}

const release = signed(RELEASE)
const none: Signature = { kind: 'none' }

describe('parseSignature', () => {
  it('reads the identifier, authority chain and team of a Developer ID signature', () => {
    expect(release).toEqual({
      kind: 'signed',
      identifier: 'dev.molylab.app',
      authorities: [
        'Developer ID Application: Example Maker (TEAM000001)',
        'Developer ID Certification Authority',
        'Apple Root CA'
      ],
      team: 'TEAM000001'
    })
  })

  it('reads ad-hoc and unsigned bundles as carrying no identity', () => {
    expect(parseSignature(ADHOC)).toEqual(none)
    expect(parseSignature(NOT_SIGNED)).toEqual(none)
  })

  it('names no signer when the output has no authority or team', () => {
    expect(parseSignature('Identifier=dev.molylab.app\nTeamIdentifier=not set\n')).toBeNull()
    expect(parseSignature(RELEASE.replace(/^Authority=.*\n/gm, ''))).toBeNull()
  })
})

describe('signedAlike', () => {
  it.each([
    ['an unsigned copy takes an unsigned update', none, none],
    ['an unsigned copy takes a signed update', none, release],
    ['a release takes an update signed the same way', release, signed(developerId('TEAM000001'))]
  ])('%s', (_name, installed, update) => {
    expect(signedAlike(installed, update)).toBe(true)
  })

  it.each([
    ['an unsigned update', none],
    ['an update from another team', signed(developerId('TEAM000002'))],
    ['an update with another identifier', signed(developerId('TEAM000001', 'dev.other.app'))],
    [
      'an update with another certificate of the same team',
      signed(RELEASE.replace('Example Maker', 'Example Maker Two'))
    ]
  ])('a release refuses %s', (_name, update) => {
    expect(signedAlike(release, update)).toBe(false)
  })
})

describe('checkUpdateSignature', () => {
  const paths = { app: '/Applications/Moly Lab.app', update: '/updates/Moly Lab.app' }
  const o = { ...paths, commit: 'abcdef1234567890' }
  const refusal = /not signed like this copy/

  function codesignFailing(stderr: string): Error {
    return Object.assign(new Error(`Command failed: codesign\n${stderr}`), { stderr })
  }

  // Answers -dvv for each bundle and --verify for the update.
  function fakeCodesign(answers: {
    app: string | Error
    update?: string | Error
    verify?: Error
  }): Codesign {
    return vi.fn(async (args: readonly string[]) => {
      const answer =
        args[0] === '--verify'
          ? (answers.verify ?? '')
          : args.at(-1) === paths.app
            ? answers.app
            : answers.update
      if (answer === undefined) throw new Error(`unexpected codesign ${args.join(' ')}`)
      if (answer instanceof Error) throw answer
      return answer
    })
  }

  it('lets an ad-hoc copy take any update without reading the update', async () => {
    const codesign = fakeCodesign({ app: ADHOC })
    await checkUpdateSignature(o, codesign)
    expect(codesign).toHaveBeenCalledOnce()
  })

  it('reads an unsigned copy from codesign failing with not signed at all', async () => {
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: codesignFailing(NOT_SIGNED) }))
    ).resolves.toBeUndefined()
  })

  it('lets a release take an update signed alike with an intact seal', async () => {
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: RELEASE, update: RELEASE }))
    ).resolves.toBeUndefined()
  })

  it('refuses an ad-hoc update over a release', async () => {
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: RELEASE, update: ADHOC }))
    ).rejects.toThrow(refusal)
  })

  it('refuses an update whose files changed after signing', async () => {
    const verify = codesignFailing('/updates/Moly Lab.app: a sealed resource is missing or invalid')
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: RELEASE, update: RELEASE, verify }))
    ).rejects.toThrow(refusal)
  })

  it('names the short commit and no certificate or team in the refusal', async () => {
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: RELEASE, update: developerId('TEAM000002') }))
    ).rejects.toThrow(
      /^Moly did not install the update to abcdef1: it is not signed like this copy of Moly, so this version keeps running\.$/
    )
  })

  it('reports a bundle codesign cannot read without its identity lines', async () => {
    const stderr = `Authority=Developer ID Application: Example Maker (TEAM000001)\nTeamIdentifier=TEAM000001\n${paths.app}: No such file or directory`
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: codesignFailing(stderr) }))
    ).rejects.toThrow(
      new Error(
        `Moly could not read the signature of ${paths.app}: ${paths.app}: No such file or directory`
      )
    )
  })

  it('keeps identity lines out when codesign printed nothing else', async () => {
    const stderr =
      'Authority=Developer ID Application: Example Maker (TEAM000001)\nTeamIdentifier=TEAM000001'
    await expect(
      checkUpdateSignature(o, fakeCodesign({ app: codesignFailing(stderr) }))
    ).rejects.toThrow(
      new Error(`Moly could not read the signature of ${paths.app}: Command failed: codesign`)
    )
  })
})
