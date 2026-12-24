import { useRef, useState } from 'react'
import { useStarFlight, useStarGift } from './hooks'
import { MolyArt, type Mood } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneDialog } from './SceneDialog'
import { StarShape } from './StarShape'
import type { StarButton } from './StarText'

const MOODS: Record<StarButton, Mood> = { give: 'hopeful', later: 'sad' }

export function PeekScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const { given } = gift
  const giveIcon = useRef<SVGSVGElement>(null)
  const held = useRef<SVGSVGElement>(null)
  const [hovered, setHovered] = useState<StarButton | null>(null)
  const caught = useStarFlight(giveIcon, held, given, { duration: 520, sparks: 18 })

  const waiting = hovered ? MOODS[hovered] : 'calm'
  return (
    <SceneDialog
      scene="peek"
      accounts={accounts}
      gift={gift}
      giveIconRef={giveIcon}
      onHover={setHovered}
      onClose={onClose}
    >
      <div className="star-peek-behind">
        <div className="star-peek-tilt">
          <MolyArt mood={given ? 'joy' : waiting} />
        </div>
      </div>
      <Paws />
      <StarShape ref={held} className={`star-piece star-peek-held ${caught ? 'is-caught' : ''}`} />
    </SceneDialog>
  )
}

function Paws(): React.JSX.Element {
  return (
    <svg className="star-peek-paws" viewBox="0 0 150 30" aria-hidden>
      <g fill="#fff" stroke="var(--star-ink)" strokeWidth="3" strokeLinecap="round">
        <rect x="16" y="3" width="32" height="23" rx="11.5" />
        <path d="M27 17v7M37 17v7" strokeWidth="2" />
        <rect x="102" y="3" width="32" height="23" rx="11.5" />
        <path d="M113 17v7M123 17v7" strokeWidth="2" />
      </g>
    </svg>
  )
}
