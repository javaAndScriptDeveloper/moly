import { expect, it } from 'vitest'
import { updateSource } from '../../src/main/self-update/update-source'

it('updates a release from releases, a source build from source and neither when not packaged', () => {
  const copy = { packaged: true, release: false, selfUpdate: true }
  expect(updateSource(copy)).toBe('source')
  expect(updateSource({ ...copy, release: true })).toBe('release')
  expect(updateSource({ ...copy, release: true, selfUpdate: false })).toBe('release')
  expect(updateSource({ ...copy, selfUpdate: false })).toBe('none')
  expect(updateSource({ ...copy, packaged: false })).toBe('none')
  expect(updateSource({ ...copy, packaged: false, release: true })).toBe('none')
})
