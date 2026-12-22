import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A test that spells a macOS system path or joins PATH with ':' fails on Windows. Such literals
// stay only where this table says why; every other test builds paths with join, pathOf and
// systemPath().

const SYSTEM_PATH = /\/usr\/bin|\/bin\/sh/
const NAMES_PATH = /\bPATH|Path\b|[a-z]Path|\bpath(Value)?\s*=/
const COLON_JOINED = /(\}|[\w.-]{2,}):(\$\{|\/(?!\/))|(join|split)\(':'\)/

/** The 1-based numbers of the lines that spell a macOS system path or a ':'-joined PATH. */
function posixLiteralLines(text: string): number[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      SYSTEM_PATH.test(line) || (NAMES_PATH.test(line) && COLON_JOINED.test(line))
        ? [index + 1]
        : []
    )
}

// File → lines allowed, with the reason they may stay.
const ALLOWED: Record<string, number> = {
  'tests/e2e-host.test.ts': 2, // macOS branch of a pure function
  'tests/e2e-portability.test.ts': 2, // the literals the e2e scan looks for
  'tests/fake-cli.test.ts': 2, // macOS branch of a pure function; sh text written for Git Bash
  'tests/fixtures/fake-launchers.ts': 2, // the one definition of these paths
  'tests/fixtures/platform.ts': 3, // the one definition of these paths
  'tests/main/access-actions.test.ts': 1, // macOS command text compared as data against a fake runner, never run
  'tests/main/adapters.test.ts': 6, // macOS-marked case; macOS branch of a pure function
  'tests/main/browser-target.test.ts': 1, // macOS command text compared as data against a fake runner, never run
  'tests/main/command-shell.test.ts': 2, // macOS branch of a pure function
  'tests/main/dependency-setup.test.ts': 2, // text read as data, never run
  'tests/main/desktop-open.test.ts': 4, // macOS branch of a pure function
  'tests/main/diagnostics/export.test.ts': 1, // text read as data, never run
  'tests/main/diagnostics/facts.test.ts': 3, // macOS branch of a pure function
  'tests/main/env-hygiene.test.ts': 1, // macOS branch of a pure function
  'tests/main/find-cli.test.ts': 3, // text read as data, never run; macOS branch of a pure function
  'tests/main/git-hooks.test.ts': 8, // git hook fixture; sh text written for Git Bash; rule text read as data
  'tests/main/git.test.ts': 4, // macOS-marked case
  'tests/main/guards/launcher-sh.test.ts': 8, // macOS-marked case
  'tests/main/guards/real-program.test.ts': 3, // macOS-marked case
  'tests/main/isolation.test.ts': 6, // text read as data, never run
  'tests/main/keep-awake.test.ts': 1, // macOS branch of a pure function
  'tests/main/launch-strict.test.ts': 5, // macOS-marked case
  'tests/main/launch.test.ts': 1, // macOS-marked case
  'tests/main/lid/mac-sleep-hold.test.ts': 3, // macOS command text compared as data against a fake runner, never run
  'tests/main/lid/mac-sleep.test.ts': 1, // text read as data, never run
  'tests/main/lid/pmset.test.ts': 6, // macOS command text compared as data against a fake runner, never run
  'tests/main/lid/sleep-permission.test.ts': 6, // macOS command text compared as data against a fake runner, never run
  'tests/main/line-endings.test.ts': 4, // macOS-marked case
  'tests/main/memory-used.test.ts': 8, // macOS branch of a pure function
  'tests/main/open-browser-link.test.ts': 8, // macOS command text compared as data against a fake runner, never run
  'tests/main/orchestrator-local-merge.test.ts': 2, // git hook fixture
  'tests/main/own-set.test.ts': 1, // text read as data, never run
  'tests/main/prepare-update.test.ts': 1, // macOS-marked case
  'tests/main/project-ipc.test.ts': 1, // git hook fixture
  'tests/main/project-tests.test.ts': 1, // macOS branch of a pure function
  'tests/main/refusal-watch.test.ts': 2, // macOS command text compared as data against a fake spawn, never run
  'tests/main/skills-backup.test.ts': 1, // text read as data, never run
  'tests/main/skills-usage-count.test.ts': 2, // text read as data, never run
  'tests/main/skills/detail.test.ts': 2, // macOS branch of a pure function
  'tests/main/skills/sources.test.ts': 4, // macOS-marked case; macOS branch of a pure function
  'tests/main/skills/zip-write.test.ts': 2, // text read as data, never run; macOS-marked case
  'tests/main/strict-home.test.ts': 13, // macOS-marked case
  'tests/main/tcc-log.test.ts': 2, // text read as data, never run
  'tests/packaged-e2e-script.test.ts': 1 // macOS-marked case
}

describe('POSIX literals in tests', () => {
  it('finds a planted macOS path and a ":"-joined PATH, and nothing in a Windows-safe line', () => {
    expect(posixLiteralLines("const bin = '/usr/bin'\nconst ok = join(a, b)\n")).toEqual([1])
    expect(posixLiteralLines('env.PATH = `${shims}:${bin}`')).toEqual([1])
    expect(posixLiteralLines("const id = `${kind}:${name}`\nfetch('https://x')")).toEqual([])
    expect(
      posixLiteralLines('const url = `http://127.0.0.1:${port}${OUTSIDE_APPS_MCP_PATH}`')
    ).toEqual([])
  })

  it('appear only where the table allows them, as often as it says', () => {
    const found: Record<string, number> = {}
    for (const file of globSync('tests/**/*.{ts,tsx,mjs}')) {
      const name = file.replaceAll('\\', '/')
      if (name === 'tests/posix-literals.test.ts') continue
      const lines = posixLiteralLines(readFileSync(file, 'utf8')).length
      if (lines > 0) found[name] = lines
    }
    expect(found).toEqual(ALLOWED)
  })
})
