// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { burst, fly } from '../../src/renderer/src/components/star/effects'
import { stubMatchMedia } from '../fixtures/dom'

type Flight = { cancel: () => void; onfinish: (() => void) | null }

let flights: Flight[]
const layer = document.createElement('dialog')

beforeEach(() => {
  flights = []
  // jsdom has no animations.
  Object.defineProperty(SVGElement.prototype, 'animate', {
    configurable: true,
    value: () => {
      const flight: Flight = { cancel: vi.fn(), onfinish: null }
      flights.push(flight)
      return flight
    }
  })
})

afterEach(() => {
  Reflect.deleteProperty(SVGElement.prototype, 'animate')
  layer.replaceChildren()
})

it('takes each star away when it lands', () => {
  stubMatchMedia(false)
  const landed = vi.fn()
  fly(layer, layer, 500, landed)
  burst(layer, 3)
  expect(layer.children).toHaveLength(4)
  expect(landed).not.toHaveBeenCalled()
  for (const flight of flights) flight.onfinish?.()
  expect(landed).toHaveBeenCalledTimes(1)
  expect(layer.children).toHaveLength(0)
})

it('stops the stars still in the air', () => {
  stubMatchMedia(false)
  const landed = vi.fn()
  fly(layer, layer, 500, landed)()
  burst(layer, 3)()
  for (const flight of flights) expect(flight.cancel).toHaveBeenCalledTimes(1)
  expect(layer.children).toHaveLength(0)
  expect(landed).not.toHaveBeenCalled()
})

it('flies nothing under reduced motion, and lands at once', () => {
  stubMatchMedia(true)
  const landed = vi.fn()
  fly(layer, layer, 500, landed)
  burst(layer, 3)
  expect(landed).toHaveBeenCalledTimes(1)
  expect(flights).toEqual([])
})
