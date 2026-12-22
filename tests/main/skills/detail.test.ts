import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readSkillDetail, readSkillFiles, openSkillInEditor } from '../../../src/main/skills/detail'
import { writeLibraryIndex } from '../../../src/main/skills/library-index'
import { tempRoot, skillMarkdown } from '../../fixtures/skills'
import { t } from '../../../src/renderer/src/strings/t'
import { appendStartLog } from '../../../src/main/start-log'

const exec = vi.hoisted(() => vi.fn())
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: exec, spawn }))
const system = vi.hoisted(() => ({ platform: 'mac' as 'mac' | 'windows' }))
vi.mock('../../../src/main/platform', () => ({
  get platform() {
    return system.platform
  }
}))
vi.mock('../../../src/main/agents/shell-path', () => ({
  resolveShellEnv: async () => ({ PATH: 'C:\\Missing\\bin', LOCALAPPDATA: 'C:\\Missing' })
}))
vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('../../../src/main/start-log', () => ({ appendStartLog: vi.fn() }))
let root: string
async function setup(): Promise<string> {
  root = tempRoot('skill-detail')
  vi.stubEnv('MOLY_HOME', root)
  const folder = join(root, 'skills/alpha')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'skill.md'), skillMarkdown('alpha', 'Test', '# Guide'))
  await writeLibraryIndex(join(root, 'skills'), {
    version: 1,
    skills: {
      alpha: {
        source: { kind: 'folder', path: '/source' },
        hash: 'hash',
        tags: [],
        addedAt: 'today'
      }
    }
  })
  return folder
}
afterEach(async () => {
  system.platform = 'mac'
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})
it('opens the validated library folder in the editor without a shell', async () => {
  const folder = await setup()
  exec.mockImplementation((_file, _args, _options, callback) => callback(null, '', ''))
  await openSkillInEditor('alpha')
  expect(exec).toHaveBeenCalledWith(
    '/usr/bin/open',
    ['-a', 'Visual Studio Code', folder],
    { cwd: '/var/empty', timeout: 10_000 },
    expect.any(Function)
  )
  await expect(openSkillInEditor('../outside')).rejects.toThrow('name')
  expect(exec).toHaveBeenCalledTimes(1)
})
it('surfaces an editor launch failure', async () => {
  await setup()
  exec.mockImplementation((_file, _args, _options, callback) => callback(new Error('failed')))
  await expect(openSkillInEditor('alpha')).rejects.toThrow('Visual Studio Code')
})
it('reports the editor as missing on Windows when no Code.exe is found', async () => {
  await setup()
  system.platform = 'windows'
  await expect(openSkillInEditor('alpha')).rejects.toThrow(t('skills.editorFailed'))
  expect(spawn).not.toHaveBeenCalled()
  expect(exec).not.toHaveBeenCalled()
  expect(vi.mocked(appendStartLog).mock.lastCall?.[0]).toMatch(
    / open feature=skill-editor kind=folder app=Code\.exe outcome=failed$/
  )
})
it('reads the lowercase marker and rejects linked markdown', async () => {
  const folder = await setup()
  expect((await readSkillDetail('alpha')).markdown).toContain('# Guide')
  await rm(join(folder, 'skill.md'))
  await writeFile(join(root, 'secret'), 'private')
  await symlink(join(root, 'secret'), join(folder, 'SKILL.md'))
  await expect(readSkillDetail('alpha')).rejects.toThrow('it is a link rather than a file')
})
it('surfaces missing and oversized markdown', async () => {
  const folder = await setup()
  await rm(join(folder, 'skill.md'))
  await expect(readSkillDetail('alpha')).rejects.toThrow(`There is no SKILL.md in ${folder}`)
  await writeFile(join(folder, 'SKILL.md'), 'x'.repeat(4 * 1024 * 1024 + 1))
  await expect(readSkillDetail('alpha')).rejects.toThrow('larger than')
})
it('reads the markdown and format of a skill', async () => {
  const folder = await setup()
  expect(await readSkillDetail('alpha')).toEqual({
    markdown: skillMarkdown('alpha', 'Test', '# Guide'),
    formatIssues: [],
    runTokens: Math.ceil(skillMarkdown('alpha', 'Test', '# Guide').length / 4),
    long: false
  })
  await expect(readSkillDetail('../escape')).rejects.toThrow('name')
  await expect(readSkillDetail('missing')).rejects.toThrow('no longer')
  await rm(folder, { recursive: true })
  await symlink(root, folder)
  await expect(readSkillDetail('alpha')).rejects.toThrow(`${folder} is a link, not a skill folder`)
})
it('lists skill files recursively without following links', async () => {
  const folder = await setup()
  await mkdir(join(folder, 'references'))
  await writeFile(join(folder, 'references/check.md'), 'Checklist')
  await symlink(root, join(folder, 'outside'))
  expect(await readSkillFiles('alpha')).toEqual({
    path: folder,
    files: ['outside', 'references/check.md', 'skill.md'],
    truncated: false
  })
  await expect(readSkillFiles('../escape')).rejects.toThrow('name')
})
it('skips folders that are not part of the skill and says when the cap leaves files out', async () => {
  const folder = await setup()
  await mkdir(join(folder, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(folder, 'node_modules/pkg/index.js'), '')
  expect(await readSkillFiles('alpha')).toEqual({
    path: folder,
    files: ['skill.md'],
    truncated: false
  })
  await mkdir(join(folder, 'many'))
  for (let at = 0; at < 600; at++) await writeFile(join(folder, 'many', `${at}.md`), '')
  const capped = await readSkillFiles('alpha')
  expect(capped.truncated).toBe(true)
  expect(capped.files).toHaveLength(499)
})

it('opens the validated folder even when the skill marker is missing', async () => {
  const folder = await setup()
  await rm(join(folder, 'skill.md'))
  exec.mockImplementation((_file, _args, _options, callback) => callback(null, '', ''))
  await openSkillInEditor('alpha')
  expect(exec).toHaveBeenCalledWith(
    '/usr/bin/open',
    ['-a', 'Visual Studio Code', folder],
    { cwd: '/var/empty', timeout: 10_000 },
    expect.any(Function)
  )
})
