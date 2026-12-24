import { useRef, useState } from 'react'
import { useLanding, useStarGift } from './hooks'
import { MolyArt } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneDialog } from './SceneDialog'
import { starPath } from './star-path'
import type { StarButton } from './StarText'

const CHEST = [64, 97] as const

export function MedalScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const { given } = gift
  const pin = useRef<SVGPathElement>(null)
  const [hovered, setHovered] = useState<StarButton | null>(null)
  const { landed, onEnd } = useLanding(pin, given, 20)

  const waiting = hovered === 'later' && !given ? 'sad' : 'hopeful'
  return (
    <SceneDialog
      scene="medal"
      accounts={accounts}
      gift={gift}
      onHover={setHovered}
      onClose={onClose}
      art={
        <div className="star-medal-art">
          <div className="star-medal-rays" />
          <div className="star-medal-wiggle">
            <MolyArt mood={landed ? 'joy' : waiting}>
              <path className="star-medal-slot" d={starPath(11, ...CHEST)} />
              <path
                ref={pin}
                className="star-medal-pin"
                onAnimationEnd={onEnd}
                d={starPath(12.5, ...CHEST)}
              />
            </MolyArt>
          </div>
        </div>
      }
    />
  )
}
