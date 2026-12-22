import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkBundledDependencies,
  unresolvedDependencies
} from '../../scripts/bundle-dependencies.mjs'

const app = {
  dir: '',
  manifest: { dependencies: { 'quickjs-emscripten-core': '0.32.0', a: '1.0.0' } }
}
const core = {
  dir: 'node_modules/quickjs-emscripten-core',
  manifest: { dependencies: { '@jitl/quickjs-ffi-types': '0.32.0' } }
}
const ffiTypes = { dir: 'node_modules/@jitl/quickjs-ffi-types', manifest: {} }

describe('unresolvedDependencies', () => {
  it('passes a complete app', () => {
    const a = { dir: 'node_modules/a', manifest: { dependencies: { which: '2' } } }
    const nestedWhich = { dir: 'node_modules/a/node_modules/which', manifest: {} }
    expect(unresolvedDependencies([app, core, ffiTypes, a, nestedWhich])).toEqual([])
  })

  it('names a transitive dependency the app was packed without', () => {
    const a = { dir: 'node_modules/a', manifest: {} }
    expect(unresolvedDependencies([app, core, a])).toEqual([
      'node_modules/quickjs-emscripten-core -> @jitl/quickjs-ffi-types'
    ])
  })

  it('finds a dependency hoisted to an enclosing package, not one nested in a sibling', () => {
    const a = { dir: 'node_modules/a', manifest: {} }
    const deep = {
      dir: 'node_modules/a/node_modules/b',
      manifest: { dependencies: { c: '1', d: '1' } }
    }
    const hoisted = { dir: 'node_modules/a/node_modules/c', manifest: {} }
    const elsewhere = { dir: 'node_modules/quickjs-emscripten-core/node_modules/d', manifest: {} }
    expect(unresolvedDependencies([app, core, ffiTypes, a, deep, hoisted, elsewhere])).toEqual([
      'node_modules/a/node_modules/b -> d'
    ])
  })

  it('leaves out optional dependencies', () => {
    const sdk = {
      dir: 'node_modules/a',
      manifest: {
        dependencies: { 'sdk-darwin-arm64': '1' },
        optionalDependencies: { 'sdk-darwin-arm64': '1' }
      }
    }
    expect(unresolvedDependencies([app, core, ffiTypes, sdk])).toEqual([])
  })
})

describe('checkBundledDependencies', () => {
  let appRoot = ''
  beforeEach(async () => {
    appRoot = await mkdtemp(join(tmpdir(), 'moly-bundle-'))
  })
  afterEach(() => rm(appRoot, { recursive: true, force: true }))

  async function put(path: string, content = '{}'): Promise<void> {
    await mkdir(dirname(join(appRoot, path)), { recursive: true })
    await writeFile(join(appRoot, path), content)
  }

  it('walks scoped packages and skips folders without a manifest', async () => {
    await put('package.json', JSON.stringify({ dependencies: { '@jitl/core': '1' } }))
    await put(
      'node_modules/@jitl/core/package.json',
      JSON.stringify({ dependencies: { '@jitl/ffi-types': '1' } })
    )
    await put('node_modules/.bin/core')
    await put('node_modules/@jitl/ffi-types/README.md')
    await expect(checkBundledDependencies(appRoot)).rejects.toThrow(
      /\n {2}node_modules\/@jitl\/core -> @jitl\/ffi-types\n/
    )
    await put('node_modules/@jitl/ffi-types/package.json')
    await expect(checkBundledDependencies(appRoot)).resolves.toBeUndefined()
  })

  it('refuses a folder that is not a packed app', async () => {
    await expect(checkBundledDependencies(appRoot)).rejects.toThrow(/ENOENT/)
  })
})
