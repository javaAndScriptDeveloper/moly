// @ts-check
// Installs a fresh build as /Applications/Moly.app in place of Moly.app or the app under its legacy name.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { installSteps, runSteps } from './app-install-core.mjs'

const { code, problem } = runSteps(installSteps(existsSync), (step) =>
  spawnSync(step.command, step.args, { stdio: 'inherit' })
)
if (problem) console.error(problem)
process.exit(code)
