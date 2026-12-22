import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { appExecutable, installedApp, updateApp } from '../../src/main/self-update/app-bundle'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'app-bundle-test-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('finds the app bundle from the executable', () => {
  expect(installedApp('/Applications/Moly Lab.app/Contents/MacOS/Moly Lab')).toBe(
    '/Applications/Moly Lab.app'
  )
})

it('names the executable after the bundle', () => {
  expect(appExecutable('/Applications/Moly.app')).toBe('/Applications/Moly.app/Contents/MacOS/Moly')
})

it('finds the one app a prepared update holds, under any name', async () => {
  mkdirSync(join(dir, 'Moly.app'))
  expect(await updateApp(dir)).toBe(join(dir, 'Moly.app'))
})

it('refuses an update folder that is missing, has no app or more than one', async () => {
  await expect(updateApp(join(dir, 'missing'))).rejects.toThrow('does not hold exactly one app')
  await expect(updateApp(dir)).rejects.toThrow('does not hold exactly one app')
  mkdirSync(join(dir, 'Moly.app'))
  mkdirSync(join(dir, 'Moly Lab.app'))
  await expect(updateApp(dir)).rejects.toThrow('does not hold exactly one app')
})
