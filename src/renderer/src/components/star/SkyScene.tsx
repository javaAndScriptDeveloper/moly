import { useRef } from 'react'
import { useStarFlight, useStarGift } from './hooks'
import { MolyArt } from './MolyArt'
import type { SceneProps } from './SceneBody'
import { SceneDialog } from './SceneDialog'
import { starPath } from './star-path'

// Points on MolyArt's own drawing, so the constellation turns into her without a shift.
const NOSE = [64, 62] as const
const EYES = [
  [52, 51],
  [76, 51]
] as const
const STARS = [
  [64, 27],
  [42, 13],
  [55, 5],
  [75, 8],
  [44, 32],
  [27, 46],
  [24, 66],
  [33, 84],
  [43, 74],
  [84, 32],
  [101, 46],
  [104, 66],
  [95, 84],
  [85, 74],
  [64, 78],
  [30, 104],
  [98, 104]
] as const
const LINES = [
  'M64 27L42 13L55 5L64 19L75 8L64 27',
  'M64 27L44 32L27 46L24 66L33 84L43 74L44 32',
  'M64 27L84 32L101 46L104 66L95 84L85 74L84 32',
  'M43 74L64 78L85 74',
  'M43 84L30 104',
  'M85 84L98 104'
]
const delay = (seconds: number): { animationDelay: string } => ({
  animationDelay: `${seconds.toFixed(2)}s`
})
const FAR_STARS = Array.from({ length: 34 }, (_, i) => ({
  left: `${((i * 61.8) % 100).toFixed(1)}%`,
  top: `${((i * 37.3) % 92).toFixed(1)}%`,
  ...delay((i % 9) * 0.33)
}))

export function SkyScene({ accounts, onClose }: SceneProps): React.JSX.Element {
  const gift = useStarGift(accounts)
  const giveIcon = useRef<SVGSVGElement>(null)
  const slot = useRef<SVGPathElement>(null)
  const landed = useStarFlight(giveIcon, slot, gift.given, { duration: 560, sparks: 14 })

  return (
    <SceneDialog
      scene="sky"
      accounts={accounts}
      gift={gift}
      giveIconRef={giveIcon}
      onClose={onClose}
      art={
        <div className="star-sky-art">
          {FAR_STARS.map((style) => (
            <i key={style.left} className="star-sky-far" style={style} />
          ))}
          <i className="star-sky-shooting" />
          <svg
            className={`star-sky-moly ${landed ? 'is-lit' : ''}`}
            viewBox="0 0 128 112"
            aria-hidden
          >
            <g className="star-sky-map">
              {LINES.map((d, i) => (
                <path
                  key={d}
                  className="star-sky-line"
                  pathLength="1"
                  style={delay(0.3 + i * 0.22)}
                  d={d}
                />
              ))}
              {STARS.map(([x, y], i) => (
                <path
                  key={`${x} ${y}`}
                  className="star-sky-dot"
                  style={delay(0.3 + i * 0.09)}
                  d={starPath(i % 3 ? 2.6 : 3.8, x, y)}
                />
              ))}
              {EYES.map(([x, y], i) => (
                <circle
                  key={x}
                  className="star-sky-dot"
                  style={delay(1.7 + i * 0.1)}
                  cx={x}
                  cy={y}
                  r="2.6"
                />
              ))}
              <path ref={slot} className="star-sky-slot" d={starPath(8.5, ...NOSE)} />
            </g>
            <MolyArt mood={landed ? 'joy' : 'calm'} />
            <circle className="star-sky-flash" cx={NOSE[0]} cy={NOSE[1]} r="5.6" />
          </svg>
        </div>
      }
    />
  )
}
