import type { ComponentType } from 'react'
import type { StarScene } from '../../../shared/star-scenes'
import type { GithubAccount } from '../../../shared/types'
import { useStarOffer } from '../use-star-offer'
import { CatchScene } from './star/CatchScene'
import { CornerScene } from './star/CornerScene'
import { FallScene } from './star/FallScene'
import { MedalScene } from './star/MedalScene'
import { PeekScene } from './star/PeekScene'
import type { SceneProps } from './star/SceneBody'
import { SkyScene } from './star/SkyScene'

const SCENES: Record<StarScene, ComponentType<SceneProps>> = {
  medal: MedalScene,
  catch: CatchScene,
  sky: SkyScene,
  peek: PeekScene,
  fall: FallScene,
  corner: CornerScene
}

export function StarQuestion({
  accounts
}: {
  accounts: GithubAccount[]
}): React.JSX.Element | null {
  const [offered, close] = useStarOffer(accounts)
  if (!offered) return null
  const Scene = SCENES[offered.scene]
  return <Scene accounts={offered.accounts} onClose={close} />
}
