import { useEffect, useRef } from 'react'
import { fall } from './effects'
import { useBurst, useStarGift } from './hooks'
import { MolyArt } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneCard } from './SceneCard'
import { StarShape } from './StarShape'

export function FallScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const { given } = gift
  const star = useRef<SVGSVGElement>(null)
  useEffect(() => (star.current ? fall(star.current) : undefined), [])
  useBurst(star, given, 12)

  return (
    <SceneCard
      scene="fall"
      accounts={accounts}
      gift={gift}
      onClose={onClose}
      art={
        <div className="star-fall-nest">
          <MolyArt mood={given ? 'joy' : 'hopeful'} />
        </div>
      }
    >
      <StarShape ref={star} className="star-piece star-fall-star" />
    </SceneCard>
  )
}
