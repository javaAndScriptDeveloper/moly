import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { userDataFolder, type UserDataInput } from '../../src/main/user-data-folder'

const at = (...parts: string[]): string => join('/data', ...parts)

const input = (state: string[], overrides: Partial<UserDataInput> = {}): UserDataInput => ({
  env: {},
  appData: at(),
  appName: 'Moly',
  packaged: true,
  exists: (path) => state.includes(path),
  ...overrides
})

describe('userDataFolder', () => {
  it('starts a new user in the app’s own folder', () => {
    expect(userDataFolder(input([]))).toEqual({ folder: at('Moly'), keychainName: null })
  })

  it('keeps using the app’s own folder once it holds state', () => {
    const state = [at('Moly', 'state.json'), at('Moly Lab', 'state.json')]
    expect(userDataFolder(input(state))).toEqual({ folder: at('Moly'), keychainName: null })
  })

  it('uses a Moly Lab folder in place, with its Keychain name, when the own folder holds no state', () => {
    expect(userDataFolder(input([at('Moly Lab', 'state.json'), at('Moly')]))).toEqual({
      folder: at('Moly Lab'),
      keychainName: 'Moly Lab'
    })
  })

  it('ignores a Moly Lab folder that holds no state', () => {
    expect(userDataFolder(input([at('Moly Lab')]))).toEqual({
      folder: at('Moly'),
      keychainName: null
    })
  })

  it('looks in MOLY_APP_DATA in place of the system folder', () => {
    const copies = join('/copies', 'Moly Lab')
    expect(
      userDataFolder(input([join(copies, 'state.json')], { env: { MOLY_APP_DATA: '/copies' } }))
    ).toEqual({ folder: copies, keychainName: 'Moly Lab' })
  })

  it('pairs a run from source with the Dev folders only', () => {
    expect(userDataFolder(input([at('Moly Lab', 'state.json')], { packaged: false }))).toEqual({
      folder: at('Moly Dev'),
      keychainName: null
    })
    expect(userDataFolder(input([at('Moly Lab Dev', 'state.json')], { packaged: false }))).toEqual({
      folder: at('Moly Lab Dev'),
      keychainName: 'Moly Lab'
    })
  })

  it('changes nothing while the app is still called Moly Lab', () => {
    expect(userDataFolder(input([at('Moly Lab', 'state.json')], { appName: 'Moly Lab' }))).toEqual({
      folder: at('Moly Lab'),
      keychainName: null
    })
  })

  it('lets MOLY_USER_DATA win', () => {
    expect(
      userDataFolder(input([at('Moly Lab', 'state.json')], { env: { MOLY_USER_DATA: '/tmp/run' } }))
    ).toEqual({ folder: resolve('/tmp/run'), keychainName: null })
  })
})
