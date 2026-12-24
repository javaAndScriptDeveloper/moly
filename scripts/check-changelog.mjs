// @ts-check
// Stops a release whose version has no changes to show in CHANGELOG.md.
import { readFile } from 'node:fs/promises'
import { stepsOf } from './mac-steps.mjs'
import { changelogProblem } from './release-files-core.mjs'

await stepsOf('check-changelog')('find the changes of this version', [], async () => {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'))
  const problem = changelogProblem(await readFile('CHANGELOG.md', 'utf8'), version)
  if (problem) throw new Error(problem)
})
