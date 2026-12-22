import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { minimalLaunchEnv, packagedLayout, shimCommand, systemDirs, trashFolder } from '../e2e/host'
import { fakeLidEnv } from './fixtures/fake-lid'

const GIT = 'C:\\Program Files\\Git\\cmd'
const WINDOWS_BASE = {
  SystemRoot: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  Path: 'C:\\dev\\tools',
  SHELL: 'C:\\Program Files\\Git\\bin\\bash.exe',
  HOME: 'C:\\Users\\Dev'
}

describe('e2e host values', () => {
  it('puts git and the Windows folders on a fixture PATH, and the macOS system folders there', () => {
    expect(systemDirs('windows', { SystemRoot: 'C:\\Windows' }, GIT)).toEqual([
      GIT,
      'C:\\Windows\\System32',
      'C:\\Windows'
    ])
    expect(systemDirs('mac', {}, '/opt/git/bin')).toEqual(['/usr/bin', '/bin'])
  })

  it('has a Trash folder on macOS only', () => {
    expect(trashFolder('mac', '/t/home')).toBe('/t/home/.Trash')
    expect(trashFolder('windows', 'C:\\t\\home')).toBeNull()
  })

  it('finds the unpacked Windows app in the checkout, or the installed one in MOLY_PACKAGED_DIR', () => {
    expect(packagedLayout('windows', 'C:\\m\\src', {})).toEqual({
      executable: 'C:\\m\\src\\dist\\win-unpacked\\Moly.exe',
      appRoot: 'C:\\m\\src\\dist\\win-unpacked\\resources\\app',
      cwd: 'C:\\Windows'
    })
    const installed = 'C:\\Users\\Олена Test\\AppData\\Local\\Programs\\molylab'
    expect(
      packagedLayout('windows', 'C:\\m\\src', {
        MOLY_PACKAGED_DIR: installed,
        SYSTEMROOT: 'D:\\Win'
      })
    ).toEqual({
      executable: `${installed}\\Moly.exe`,
      appRoot: `${installed}\\resources\\app`,
      cwd: 'D:\\Win'
    })
  })

  it('keeps the macOS bundle where the Mac build puts it', () => {
    const bundle = '/r/dist/mac-arm64/Moly.app'
    expect(packagedLayout('mac', '/r', {})).toEqual({
      executable: `${bundle}/Contents/MacOS/Moly`,
      appRoot: `${bundle}/Contents/Resources/app`,
      cwd: '/'
    })
  })

  it('starts the Windows app as the Start menu does: system variables, no SHELL and no HOME', () => {
    const env = minimalLaunchEnv('windows', 'C:\\t', WINDOWS_BASE, GIT)
    expect(env).toMatchObject({
      SystemRoot: 'C:\\Windows',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
      Path: `${GIT};C:\\Windows\\System32;C:\\Windows`,
      USERPROFILE: 'C:\\t\\home',
      MOLY_TEST_HIDDEN: '1',
      MOLY_TEST_LID: fakeLidEnv(join('C:\\t', 'lid'))
    })
    expect(env).not.toHaveProperty('SHELL')
    expect(env).not.toHaveProperty('HOME')
  })

  it('starts the macOS app as Finder does', () => {
    const env = minimalLaunchEnv('mac', '/t', { USER: 'dev', LOGNAME: 'dev' }, '/opt/git/bin')
    expect(env).toMatchObject({
      HOME: '/t/home',
      SHELL: '/bin/zsh',
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      MOLY_USER_DATA: '/t/user-data'
    })
  })

  it('runs a Windows shim through cmd.exe, as PowerShell and cmd reach it', () => {
    expect(shimCommand('windows', 'C:\\s', 'gh', ['pr'])).toEqual({
      file: 'cmd.exe',
      args: ['/d', '/c', 'C:\\s/gh.cmd', 'pr']
    })
    expect(shimCommand('mac', '/s', 'gh', ['pr'])).toEqual({ file: '/s/gh', args: ['pr'] })
  })
})
