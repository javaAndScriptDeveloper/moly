import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseSnapshot } from '../../src/main/agents/process-snapshot'
import { ghFailureLine } from '../../src/main/pull-requests/parse'
import { updateEvent } from '../../src/main/self-update/candidate'
import { claudeStarts } from '../../src/main/skills/claude-processes'
import { appendSkillActivity, readSkillActivity } from '../../src/main/skills/activity'
import { remoteVersion, resolveTreeRef } from '../../src/main/skills/sources/git'
import { probeStrictHome } from '../../src/main/strict/strict-probe'
import { remoteUrls } from '../../src/main/tickets/github'
import { failedTests } from '../../src/shared/orchestrator/full-run'
import { replyGoal } from '../../src/shared/orchestrator/goal-text'
import { parseDiff } from '../../src/shared/orchestrator/stop-rules'
import { SHELL_TEST_TIMEOUT_MS } from '../fixtures/timeouts'
import { onMac } from '../fixtures/platform'

const REPO = fileURLToPath(new URL('../..', import.meta.url))

// Places that still cut text at a bare '\n', each with why a trailing '\r' cannot reach it or does
// no harm there. Any other reader of outside text goes through src/shared/lines. Outside text is
// read in main; the renderer gets it from there, so only src/main and src/shared are held to this.
const BARE_SPLITS: Record<string, { count: number; reason: string }> = {
  'src/main/exit-log.ts': { count: 2, reason: "Moly's own file, written with \\n" },
  'src/main/orchestrator/orchestrator-file.ts': {
    count: 1,
    reason: "Moly's own archive, written with \\n"
  },
  'src/main/codex/resume-history.ts': {
    count: 2,
    reason:
      'the file is rewritten line by line and must keep its bytes; each line goes through JSON.parse, which ignores a trailing \\r'
  },
  'src/main/frontend/annotation.ts': {
    count: 1,
    reason: 'text Moly itself cut into lines and joins back with \\n'
  },
  'src/main/secrets/mac-keychain.ts': {
    count: 1,
    reason: "the macOS security tool's answer, which ends in \\n"
  },
  'src/main/preview/picker/page/describe.ts': {
    count: 1,
    reason:
      'runs in the previewed page, built from its source text, so it can call nothing outside its folder'
  },
  'src/shared/tool-output.ts': {
    count: 1,
    reason:
      'the first line of up to 64 KB of tool output on every render: split with a limit stops there, and a trailing \\r shows as nothing'
  },
  'src/shared/orchestrator/test-output-reader.ts': {
    count: 1,
    reason: 'a stream cut as it arrives; reading a line drops its trailing \\r as a redraw'
  },
  'src/main/orchestrator/project-tests.ts': {
    count: 1,
    reason:
      "a test run's streams cut as they arrive, for the test output reader, which drops a trailing \\r as a redraw"
  }
}

// split at '\n' in any quote, with or without a limit, split(/\n/), and replace(/\n$/, …).
const BARE_SPLIT = /\.split\((?:(['"`])\\n\1[,)]|\/\\n\/)|\.replace\(\/\\n\$\//g

function bareSplits(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const root of ['src/main', 'src/shared']) {
    for (const rel of readdirSync(join(REPO, root), { recursive: true, encoding: 'utf8' })) {
      if (!rel.endsWith('.ts')) continue
      const file = `${root}/${rel.split(sep).join('/')}`
      const count = readFileSync(join(REPO, file), 'utf8').match(BARE_SPLIT)?.length ?? 0
      if (count > 0) found[file] = count
    }
  }
  return found
}

describe('bare line splits', () => {
  it('are only the listed ones, each with its reason', () => {
    const listed = Object.fromEntries(
      Object.entries(BARE_SPLITS).map(([file, { count }]) => [file, count])
    )
    expect(bareSplits()).toEqual(listed)
    for (const [file, { reason }] of Object.entries(BARE_SPLITS))
      expect(reason.trim(), file).not.toBe('')
  })
})

// Hand-written LF output, then the same with each \n turned into \r\n.
const crlf = (text: string): string => text.replaceAll('\n', '\r\n')

describe('parsers of outside text read CRLF as they read LF', () => {
  it('ps output: the process rows', () => {
    const ps =
      '1 0 1 00:09 launchd\n12345 1 12345 00:05 node MOLY_AGENT_GROUP_ID=unique-process-token\n'
    expect(parseSnapshot(crlf(ps), 0, 1)).toEqual(parseSnapshot(ps, 0, 1))
    expect(parseSnapshot(crlf(ps), 0, 1)[1]).toMatchObject({
      pid: 12345,
      token: 'unique-process-token'
    })
  })

  it('ps output: when each Claude process started', () => {
    const now = Date.parse('2026-11-16T12:00:00Z')
    const ps = '  01:30 /usr/local/bin/claude --resume\n  00:10 /bin/zsh -l\n'
    expect(claudeStarts(crlf(ps), now)).toEqual([now - 90_000])
  })

  it('gh stderr: its first line', () => {
    const failure = Object.assign(new Error('gh failed'), {
      stderr: crlf('\nGraphQL: Could not resolve to a Repository\nmore\n')
    })
    expect(ghFailureLine(failure)).toBe('GraphQL: Could not resolve to a Repository')
  })

  it('git remote -v: the URLs', () => {
    const remotes =
      'origin\tgit@github.com:acme/shop.git (fetch)\norigin\tgit@github.com:acme/shop.git (push)\n'
    expect(remoteUrls(crlf(remotes))).toEqual(remoteUrls(remotes))
  })

  it('git diff: file paths and added lines carry no \\r', () => {
    const diff = [
      'diff --git a/db/migrations/0002.sql b/db/migrations/0002.sql',
      '--- a/db/migrations/0002.sql',
      '+++ b/db/migrations/0002.sql',
      '@@ -0,0 +1 @@',
      '+ALTER TABLE notes ADD COLUMN archived INTEGER;',
      ''
    ].join('\n')
    expect(parseDiff(crlf(diff))).toEqual([
      { path: 'db/migrations/0002.sql', added: ['ALTER TABLE notes ADD COLUMN archived INTEGER;'] }
    ])
  })

  it('test output tail: the failing test names', () => {
    const tail = ' FAIL  tests/a.test.ts > suite > does a thing\n Test Files  1 failed\n'
    expect(failedTests(crlf(tail))).toEqual(['tests/a.test.ts > suite > does a thing'])
  })

  it('a reply turned into a goal: details carry no \\r', () => {
    const reply = 'Add search\nThen index the notes.\nAnd rank them.\n'
    expect(replyGoal(crlf(reply))).toEqual(replyGoal(reply))
    expect(replyGoal(crlf(reply)).details).toBe('Then index the notes.\nAnd rank them.')
  })

  it('git ls-remote: the tree ref and the remote version', () => {
    const refs = `${'a'.repeat(40)}\trefs/heads/main\n${'b'.repeat(40)}\trefs/heads/feature/x\n`
    expect(resolveTreeRef(crlf(refs), 'feature/x/skills')).toEqual({
      ref: 'feature/x',
      subpath: 'skills'
    })
    expect(remoteVersion(crlf(refs), 'main')).toBe('a'.repeat(40))
  })

  it('build command output: the last line as the detail of a failed update', () => {
    const failed = { kind: 'failed', commit: 'abc', step: 'package' } as const
    const output = 'building\nsigning failed\n\n'
    expect(updateEvent({ ...failed, output: crlf(output) }, 'now')).toEqual(
      updateEvent({ ...failed, output }, 'now')
    )
  })
})

describe('files and shells that write CRLF', () => {
  let root: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'moly-line-endings-')))
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads a skills activity file checked out with CRLF line ends', async () => {
    await appendSkillActivity(root, 'alpha', 'added')
    await appendSkillActivity(root, 'beta', 'updated')
    const lf = await readSkillActivity(root)
    const file = join(root, '.activity.jsonl')
    await writeFile(file, crlf(await readFile(file, 'utf8')))
    expect(await readSkillActivity(root)).toEqual(lf)
  })

  it.runIf(onMac)(
    'tells a tool missing from the strict home from a login shell that answers in CRLF',
    async () => {
      const shell = join(root, 'crlf-shell')
      // The probe's command run by sh, its output with each \n turned into \r\n.
      await writeFile(shell, `#!/bin/sh\n/bin/sh -c "$2" | perl -pe 's/\\n/\\r\\n/'\n`)
      chmodSync(shell, 0o755)
      const tools = join(root, 'tools')
      await mkdir(tools)
      await writeFile(join(tools, 'deno'), '#!/bin/sh\n', { mode: 0o755 })
      const result = await probeStrictHome({
        home: join(root, 'strict'),
        realHome: root,
        shell,
        normalEnv: { PATH: `${tools}:/usr/bin:/bin` },
        strictEnv: { PATH: '/usr/bin:/bin' },
        bins: ['deno', 'sh'],
        claudeMdFiles: []
      })
      expect(result.missingTools).toEqual([{ bin: 'deno', hint: 'tools' }])
    },
    SHELL_TEST_TIMEOUT_MS
  )
})
