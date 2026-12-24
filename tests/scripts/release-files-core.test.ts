import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { changelogProblem, signedFiles, versionFile } from '../../scripts/release-files-core.mjs'
import { parseChangelog } from '../../src/renderer/src/changelog'

const notes = '# Changelog\n\n## 0.1.3 · 2027-01-02\n\n- **Fast:** "quoted" # not a comment\n'
const info = { version: '0.1.3', releaseDate: '2027-01-02T10:00:00.000Z', releaseNotes: notes }
const { macUpdate } = signedFiles('0.1.3')

describe('versionFile', () => {
  it('reads as YAML with the fields the updater needs', () => {
    expect(parse(versionFile(info, { url: macUpdate, size: 120, sha512: 'c2lnbmVk' }))).toEqual({
      version: '0.1.3',
      files: [{ url: 'Moly-0.1.3-arm64-mac.zip', size: 120, sha512: 'c2lnbmVk' }],
      releaseDate: '2027-01-02T10:00:00.000Z',
      releaseNotes: notes
    })
  })
})

describe('changelogProblem', () => {
  const shown = (changelog: string): boolean =>
    parseChangelog(changelog).some(
      ({ version, groups }) => version === '0.1.3' && groups.length > 0
    )

  it.each([
    ['a plain entry', notes],
    ['a grouped entry', '## 0.1.3 · 2027-01-02\n### New\n- A']
  ])('accepts %s, which the app shows', (_, changelog) => {
    expect(changelogProblem(changelog, '0.1.3')).toBeNull()
    expect(shown(changelog)).toBe(true)
  })

  it.each([
    ['no entry', '## 0.1.30 · 2027-01-02\n- A', 'no entry for 0.1.3'],
    ['no date', '## 0.1.3 · soon\n- A', 'no entry for 0.1.3'],
    ['no changes', '## 0.1.3 · 2027-01-02\n\n## 0.1.2 · 2027-01-01\n- A', 'no changes for 0.1.3'],
    ['an empty bullet', '## 0.1.3 · 2027-01-02\n- \n', 'no changes for 0.1.3']
  ])('refuses %s, which the app would not show', (_, changelog, message) => {
    expect(changelogProblem(changelog, '0.1.3')).toContain(message)
    expect(shown(changelog)).toBe(false)
  })
})
