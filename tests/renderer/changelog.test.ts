import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  entriesBetween,
  mainChanges,
  parseChangelog,
  type Change
} from '../../src/renderer/src/changelog'
import { ChangeGroups } from '../../src/renderer/src/components/ChangeGroups'

const plain = (...texts: string[]): Change[] => texts.map((text) => ({ text, main: false }))

describe('parseChangelog', () => {
  it('reads versions, dates and bullet lines in file order, ignoring the title and blank lines', () => {
    expect(
      parseChangelog(`# Changelog

## 0.2.0 · 2026-11-08

- Improved settings.
- Added changelog.

## 0.1.0 · 2026-01-02

- Initial release.
`)
    ).toEqual([
      {
        version: '0.2.0',
        date: '2026-11-08',
        groups: [{ changes: plain('Improved settings.', 'Added changelog.') }]
      },
      { version: '0.1.0', date: '2026-01-02', groups: [{ changes: plain('Initial release.') }] }
    ])
  })

  it('ignores malformed headings and their bullets between valid entries', () => {
    expect(
      parseChangelog(`## 0.3.0 · 2027-01-01
- Latest release.
## 0.2.0 - 2026-12-01
- Invalid release.
## 0.1.0 · 2026-11-08
- Initial release.
`)
    ).toEqual([
      { version: '0.3.0', date: '2027-01-01', groups: [{ changes: plain('Latest release.') }] },
      { version: '0.1.0', date: '2026-11-08', groups: [{ changes: plain('Initial release.') }] }
    ])
  })

  it('parses the repository changelog into populated entries', () => {
    const markdown = readFileSync('CHANGELOG.md', 'utf8')
    const entries = parseChangelog(markdown)
    expect(entries).toHaveLength(
      markdown.split(/\r?\n/).filter((line) => line.startsWith('## ')).length
    )
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.version).not.toBe('')
      expect(entry.date).not.toBe('')
      expect(entry.groups[0]?.changes[0]?.text).toBeTruthy()
    }
  })

  it('groups bullets under New, Improved and Fixed, with the other bullets first', () => {
    const [entry] = parseChangelog(`## 0.2.0 · 2026-11-08
### New
- Added.
### Improved
- Faster.
### Fixed
- Mended.
### Other
- Loose.
`)
    expect(entry.groups).toEqual([
      { changes: plain('Loose.') },
      { kind: 'new', changes: plain('Added.') },
      { kind: 'improved', changes: plain('Faster.') },
      { kind: 'fixed', changes: plain('Mended.') }
    ])
  })

  it('marks a bullet written fully in bold as a main change and drops every bold mark', () => {
    const [entry] = parseChangelog(`## 0.2.0 · 2026-11-08
- **Whole.** 
- **Start** and **end**
- Has **one** word.
- Matches src/**/*.ts
- Ignores dist/** and out/** now
- Matches src/**/*.ts and dist/**, out/**
- Skips **/*.ts and dist/**
`)
    expect(entry.groups[0]?.changes).toEqual([
      { text: 'Whole.', main: true },
      ...plain(
        'Start and end',
        'Has one word.',
        'Matches src/**/*.ts',
        'Ignores dist/** and out/** now',
        'Matches src/**/*.ts and dist/**, out/**',
        'Skips **/*.ts and dist/**'
      )
    ])
  })
})

const releases = parseChangelog(`## 0.1.10 · 2027-01-03
- Ten A.
- Ten B.
## 0.1.9 · 2027-01-02
- Nine A.
- Nine B.
## 0.1.2 · 2027-01-01
- Two.
`)

describe('entriesBetween', () => {
  it('collects the versions after one up to another, compared as numbers, newest first', () => {
    const versions = (after: string, to: string): string[] =>
      entriesBetween([...releases].reverse(), after, to).map((entry) => entry.version)
    expect(versions('0.1.2', '0.1.10')).toEqual(['0.1.10', '0.1.9'])
    expect(versions('0.1.2', '0.1.9')).toEqual(['0.1.9'])
    expect(versions('0.1.10', '0.1.10')).toEqual([])
  })
})

describe('mainChanges', () => {
  it('takes the first three changes of the newest version when none is marked', () => {
    expect(mainChanges(releases)).toEqual(['Ten A.', 'Ten B.'])
    expect(
      mainChanges(parseChangelog('## 1.0.0 · 2027-01-01\n- A\n- B\n### New\n- C\n- D'))
    ).toEqual(['A', 'B', 'C'])
    expect(mainChanges([])).toEqual([])
  })

  it('takes up to three marked changes across versions, in order', () => {
    const marked = parseChangelog(`## 0.2.0 · 2027-01-02
- Plain.
- **A**
## 0.1.0 · 2027-01-01
- **B**
- **C**
- **D**
`)
    expect(mainChanges(marked)).toEqual(['A', 'B', 'C'])
  })
})

describe('ChangeGroups', () => {
  const render = (markdown: string): string =>
    renderToStaticMarkup(
      createElement(ChangeGroups, { groups: parseChangelog(markdown)[0]?.groups ?? [] })
    )

  it('titles each group and shows no asterisks', () => {
    const html = render('## 1.0.0 · 2027-01-01\n### New\n- **Added.**\n### Fixed\n- Mended.')
    expect(html).toMatch(/<h3[^>]*>New<\/h3>.*Added\..*<h3[^>]*>Fixed<\/h3>.*Mended\./)
    expect(html).not.toContain('*')
  })

  it('shows a version without groups as one plain list', () => {
    const html = render('## 1.0.0 · 2027-01-01\n- One.\n- Two.')
    expect(html).not.toContain('<h3')
    expect(html.match(/<ul/g)).toHaveLength(1)
  })
})
