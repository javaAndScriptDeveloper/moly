import { expect, it } from 'vitest'
import { nextScene, withShown } from '../../src/shared/star-scenes'

const LISTS = [
  ['two', ['a', 'b']],
  ['six', ['a', 'b', 'c', 'd', 'e', 'f']]
] as const

it.each(LISTS)('opens with the first of %s scenes', (_, scenes) => {
  expect(nextScene<string>(scenes, [], 0.99)).toBe('a')
})

it.each(LISTS)('shows all of %s scenes each round, never one twice in a row', (_, scenes) => {
  for (const random of [0, 0.3, 0.5, 0.7, 0.99]) {
    const order: string[] = []
    let shown: string[] = []
    for (let i = 0; i < scenes.length * 3; i++) {
      const scene = nextScene<string>(scenes, shown, random)
      expect(scene).not.toBe(order.at(-1))
      order.push(scene)
      shown = withShown<string>(scenes, shown, scene)
    }
    for (let i = 0; i < order.length; i += scenes.length)
      expect(order.slice(i, i + scenes.length).sort()).toEqual(scenes)
  }
})

it('goes on with the scenes added to the list since', () => {
  expect(nextScene(['a', 'b', 'c'], ['a', 'b'], 0)).toBe('c')
})
