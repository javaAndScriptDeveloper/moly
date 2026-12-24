import { useRef } from 'react'
import { useLanding, useStarGift } from './hooks'
import { MolyArt, MolyPaw } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneDialog } from './SceneDialog'
import { StarShape } from './StarShape'

const SPARKLES = [
  { left: '12%', top: '22%', size: 14, delay: '0s' },
  { left: '84%', top: '16%', size: 11, delay: '0.7s' },
  { left: '76%', top: '44%', size: 9, delay: '1.3s' },
  { left: '20%', top: '54%', size: 9, delay: '1.7s' }
]

export function CatchScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const star = useRef<SVGSVGElement>(null)
  const { landed, onEnd } = useLanding(star, gift.given, 16)

  return (
    <SceneDialog
      scene="catch"
      accounts={accounts}
      gift={gift}
      onClose={onClose}
      art={
        <div className="star-catch-art">
          {SPARKLES.map(({ left, top, size, delay }) => (
            <i
              key={left}
              className="star-catch-sparkle"
              style={{ left, top, width: size, height: size, animationDelay: delay }}
            />
          ))}
          <div className="star-catch-hill" />
          <div className="star-catch-hop">
            <MolyArt
              mood={landed ? 'joy' : 'hopeful'}
              front={
                <g className="star-moly-paws">
                  <MolyPaw transform="translate(13 -4) rotate(10 82 100)" />
                  <MolyPaw transform="translate(115 -4) scale(-1 1) rotate(10 82 100)" />
                </g>
              }
            />
          </div>
          <div className="star-catch-string" onAnimationEnd={onEnd}>
            <i />
            <StarShape ref={star} className="star-piece" />
          </div>
        </div>
      }
    />
  )
}
