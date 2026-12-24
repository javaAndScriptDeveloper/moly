import { useRef, useState } from 'react'
import { useLanding, useStarGift } from './hooks'
import { MolyArt, MolyPaw } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneCard } from './SceneCard'
import { starPath } from './star-path'
import type { StarButton } from './StarText'

export function CornerScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const { given } = gift
  const star = useRef<SVGPathElement>(null)
  const [hovered, setHovered] = useState<StarButton | null>(null)
  const { onEnd } = useLanding(star, given, 18)

  const waiting = hovered === 'later' ? 'sad' : 'hopeful'
  return (
    <SceneCard
      scene="corner"
      accounts={accounts}
      gift={gift}
      onHover={setHovered}
      onClose={onClose}
    >
      <div className="star-corner-edge">
        <div className="star-corner-lean">
          <div className="star-corner-knock">
            <MolyArt
              mood={given ? 'joy' : waiting}
              front={
                <g transform="translate(-1 -17)">
                  <g className="star-corner-wave">
                    <path
                      ref={star}
                      className="star-corner-star"
                      onAnimationEnd={onEnd}
                      d={starPath(14, 3, 76)}
                    />
                    <MolyPaw transform="rotate(-28 28 110) translate(107 0) scale(-1 1)" />
                  </g>
                </g>
              }
            />
          </div>
        </div>
      </div>
    </SceneCard>
  )
}
