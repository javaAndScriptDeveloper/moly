import { expect, it } from 'vitest'
import { ranRelease } from '../../src/main/self-update/ran-release'

it('calls no first start an update, whatever ran before it unsaved', () => {
  expect(ranRelease(null, '0.1.3')).toEqual({ version: '0.1.3', updatedFrom: null })
})

it('names the release an update came from until it is closed', () => {
  const updated = ranRelease({ version: '0.1.9', updatedFrom: null }, '0.1.10')
  expect(updated).toEqual({ version: '0.1.10', updatedFrom: '0.1.9' })
  expect(ranRelease(updated, '0.1.10')).toEqual(updated)
  const closed = { version: '0.1.10', updatedFrom: null }
  expect(ranRelease(closed, '0.1.10')).toEqual(closed)
})

it('names the release that ran last after two updates, and none after going back', () => {
  const updated = { version: '0.1.4', updatedFrom: '0.1.3' }
  expect(ranRelease(updated, '0.1.5')).toEqual({ version: '0.1.5', updatedFrom: '0.1.4' })
  expect(ranRelease(updated, '0.1.3')).toEqual({ version: '0.1.3', updatedFrom: null })
})
