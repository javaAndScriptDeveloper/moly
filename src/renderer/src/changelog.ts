import { compareVersions } from '../../shared/cli-versions'

export type ChangeKind = 'new' | 'improved' | 'fixed'

const KIND_BY_HEADING = new Map<string, ChangeKind>([
  ['### New', 'new'],
  ['### Improved', 'improved'],
  ['### Fixed', 'fixed']
])

export interface Change {
  text: string
  main: boolean
}

export interface ChangeGroup {
  kind?: ChangeKind
  changes: Change[]
}

export interface ChangelogEntry {
  version: string
  date: string
  groups: ChangeGroup[]
}

function addChange(entry: ChangelogEntry, kind: ChangeKind | undefined, bullet: string): void {
  let group = entry.groups.find((each) => each.kind === kind)
  if (!group) {
    group = { kind, changes: [] }
    // Ungrouped changes lead: below a group, a list without a heading would read as part of it.
    if (kind) entry.groups.push(group)
    else entry.groups.unshift(group)
  }
  // A mark hugs its words and never touches a path, so globs stay as written.
  const text = bullet.replace(/(?<![\w/])\*\*(?=[^\s/])(.+?)(?<=[^\s/])\*\*(?![\w/])/g, '$1')
  group.changes.push({ text, main: bullet === `**${text}**` })
}

export function parseChangelog(markdown: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = []
  let current: ChangelogEntry | undefined
  let kind: ChangeKind | undefined
  for (const line of markdown.split(/\r?\n/).map((each) => each.trimEnd())) {
    const heading = /^## (\S+) · (\d{4}-\d{2}-\d{2})$/.exec(line)
    if (heading) {
      current = { version: heading[1], date: heading[2], groups: [] }
      entries.push(current)
      kind = undefined
    } else if (line.startsWith('## ')) {
      current = undefined
    } else if (line.startsWith('### ')) {
      kind = KIND_BY_HEADING.get(line)
    } else if (line.startsWith('- ') && current) {
      addChange(current, kind, line.slice(2))
    }
  }
  return entries
}

// Versions newer than `after` and no newer than `upTo`, newest first.
export function entriesBetween(
  entries: ChangelogEntry[],
  after: string,
  upTo: string
): ChangelogEntry[] {
  return entries
    .filter(
      ({ version }) => compareVersions(version, after) > 0 && compareVersions(version, upTo) <= 0
    )
    .sort((a, b) => compareVersions(b.version, a.version))
}

function changesOf(entries: ChangelogEntry[]): Change[] {
  return entries.flatMap((entry) => entry.groups.flatMap((group) => group.changes))
}

export function countChanges(entries: ChangelogEntry[]): number {
  return changesOf(entries).length
}

// `entries` are newest first.
export function mainChanges(entries: ChangelogEntry[]): string[] {
  const marked = changesOf(entries).filter((change) => change.main)
  return (marked.length ? marked : changesOf(entries.slice(0, 1)))
    .slice(0, 3)
    .map(({ text }) => text)
}
