import { basename, relative } from 'node:path'
import { editorAppId, editorCommand, findCodeExe, isFile, runOpenCommand } from '../desktop-open'
import { loggedOpen } from '../open-log'
import { platform } from '../platform'
import { resolveShellEnv } from '../agents/shell-path'
import type { SkillDetailData, SkillFiles } from '../../shared/types'
import { paths } from '../paths'
import { atPath } from '../errno'
import { walk } from '../config/fs-safe'
import { readTextFile } from '../config/readers/common'
import { SKIPPED_DIRS } from '../config/readers/skills'
import { libraryEntry, libraryFolder, readLibraryIndex } from './library-index'
import { validateSkillName } from './placement'
import { skillMarkerFile } from './discover'
import { estimateTokens as estimateTextTokens } from '../frontend/annotation'
import { checkSkillFormat, isLongSkill } from './skill-format'
import { parseFrontmatter } from '../config/readers/frontmatter'
import { t } from '../../renderer/src/strings/t'

async function librarySkillPath(name: string): Promise<string> {
  validateSkillName(name)
  const library = paths.skillsLibrary()
  libraryEntry(await readLibraryIndex(library), name)
  return libraryFolder(library, name)
}

export async function readSkillDetail(name: string): Promise<SkillDetailData> {
  const path = await librarySkillPath(name)
  const file = await skillMarkerFile(path)
  if (file === null) throw new Error(t('skills.markerMissing', { path }))
  const read = await readTextFile(file)
  if (!('text' in read))
    throw new Error('error' in read ? read.error : t('config.notFile', { path: file }))
  const front = parseFrontmatter(read.text)
  const unreadable = !front.present
    ? [t('skills.frontmatterAbsent', { path: file })]
    : front.malformed
      ? [t('skills.frontmatterBroken', { path: file })]
      : null
  return {
    markdown: read.text,
    formatIssues:
      unreadable ??
      checkSkillFormat({
        name: front.name ?? '',
        description: front.description ?? '',
        compatibility: front.compatibility,
        folder: basename(path)
      }).map((issue) => issue.message),
    runTokens: estimateTextTokens(read.text),
    long: isLongSkill(read.text)
  }
}

const FILES_LIMIT = 500

// The entry cap alone bounds the walk; skipped folders are not part of the skill anywhere in Moly.
export async function readSkillFiles(name: string): Promise<SkillFiles> {
  const path = await librarySkillPath(name)
  const entries = await atPath(
    path,
    walk(path, {
      maxDepth: Infinity,
      limit: FILES_LIMIT + 1,
      skip: (entry) => SKIPPED_DIRS.has(entry)
    })
  )
  return {
    path,
    files: entries
      .slice(0, FILES_LIMIT)
      .filter((entry) => entry.type !== 'dir')
      .map((entry) => relative(path, entry.path))
      .sort((a, b) => a.localeCompare(b)),
    truncated: entries.length > FILES_LIMIT
  }
}

export async function openSkillInEditor(name: string): Promise<void> {
  await openInEditor(await librarySkillPath(name), 'folder')
}

export async function openInEditor(path: string, kind: 'file' | 'folder'): Promise<void> {
  let started
  try {
    started = await loggedOpen(
      { feature: 'skill-editor', kind, app: editorAppId(platform) },
      async () => {
        const env = platform === 'windows' ? await resolveShellEnv() : undefined
        const command = editorCommand(platform, path, env ? await findCodeExe(env, isFile) : null)
        if (command === null) return false
        await runOpenCommand(command, env)
        return true
      },
      (opened) => (opened ? 'opened' : 'failed')
    )
  } catch (cause) {
    throw new Error(t('skills.editorFailed'), { cause })
  }
  if (!started) throw new Error(t('skills.editorFailed'))
}
