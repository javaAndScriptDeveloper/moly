export const STAR_SCENES = ['medal', 'catch', 'sky', 'peek', 'fall', 'corner'] as const
export type StarScene = (typeof STAR_SCENES)[number]

type Scenes<T> = readonly [T, T, ...T[]]

// shown holds the scenes of the current round, the latest last; random is in [0, 1). The first
// scene of the list opens the first round, and no scene comes twice in a row.
export function nextScene<T>(scenes: Scenes<T>, shown: readonly T[], random: number): T {
  if (shown.length === 0) return scenes[0]
  const left = scenes.filter((scene) => !shown.includes(scene))
  const choices = left.length > 0 ? left : scenes.filter((scene) => scene !== shown.at(-1))
  return choices[Math.floor(random * choices.length)]
}

// A full round is kept until the next scene is shown, so that scene can differ from its last.
export function withShown<T>(scenes: Scenes<T>, shown: readonly T[], scene: T): T[] {
  const roundOver = scenes.every((known) => shown.includes(known))
  return roundOver ? [scene] : [...shown, scene]
}
