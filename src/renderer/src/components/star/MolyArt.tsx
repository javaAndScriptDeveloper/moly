import type { ReactNode } from 'react'

export type Mood = 'calm' | 'hopeful' | 'sad' | 'joy'

const INK = 'var(--star-ink)'
const DARK = '#1e2330'
const TONGUE = '#f28da2'
const FUR = { fill: '#fff', stroke: INK, strokeWidth: 3.5 }
const THIN = { fill: 'none', stroke: INK, strokeWidth: 2 }
const PAW =
  'M72 112C73 102 75 92 78 86C80 81 85 78 89 79C93 80 95 85 93 90C92 93 89 95 86 96C85 101 85 106 86 112Z'

// Moly in parts that star.css moves. SkyScene's constellation is traced over her in this view box.
// The children lie on her chest, under her head; front lies over all of her.
export function MolyArt({
  mood,
  front,
  children
}: {
  mood: Mood
  front?: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  return (
    <svg className={`star-moly is-${mood}`} viewBox="0 0 128 112" aria-hidden>
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d="M28 112C29 94 40 82 64 82C88 82 99 94 100 112" {...FUR} />
        {children}
        <g className="star-moly-head">
          <path
            d="M64 26C85 26 96 37 96 53C96 69 83 78 64 78C45 78 32 69 32 53C32 37 43 26 64 26Z"
            {...FUR}
          />
          <g className="star-moly-bow">
            <path
              d="M58 27C51 25 43 21 42 15C41 11 45 9 49 12C48 7 52 4 57 5C61 6 63 10 64 14C66 9 71 7 75 9C79 12 77 18 71 22C69 24 68 26 67 27Z"
              {...FUR}
            />
            <path d="M59 23C57 18 55 13 55 9M65 23C67 19 70 15 72 13" {...THIN} />
          </g>
          <path
            d="M56.5 25.5C59 24 69 24 71.5 25.5C72.5 27 72 30 71 31C68 32 60 32 57 31C56 30 55.5 27 56.5 25.5Z"
            {...FUR}
            fill={DARK}
          />
          <g className="star-moly-ear-left">
            <path
              d="M44 32C33 32 26 42 25 56C24 68 26 80 32 84C37 87 42 83 43 77C44 68 42 58 43 50C44 42 48 33 44 32Z"
              {...FUR}
            />
            <path d="M33 52C32 60 32 68 34 75" {...THIN} />
          </g>
          <g className="star-moly-ear-right">
            <path
              d="M84 32C95 32 102 42 103 56C104 68 102 80 96 84C91 87 86 83 85 77C84 68 86 58 85 50C84 42 80 33 84 32Z"
              {...FUR}
            />
            <path d="M95 52C96 60 96 68 94 75" {...THIN} />
          </g>
          <ellipse cx="48.5" cy="61" rx="4.2" ry="2.6" fill="#f5a8b6" />
          <ellipse cx="79.5" cy="61" rx="4.2" ry="2.6" fill="#f5a8b6" />
          {mood === 'joy' ? <Laugh /> : <Face mouthOpen={mood === 'hopeful'} />}
          <path d="M59 58.5Q64 55.5 69 58.5Q68 63.5 64 64Q60 63.5 59 58.5Z" fill={DARK} />
        </g>
        {front}
      </g>
    </svg>
  )
}

export function MolyPaw({ transform }: { transform: string }): React.JSX.Element {
  return <path d={PAW} {...FUR} transform={transform} />
}

function Face({ mouthOpen }: { mouthOpen: boolean }): React.JSX.Element {
  return (
    <>
      <g className="star-moly-look">
        <g className="star-moly-lids">
          <Eye x={52} />
          <Eye x={76} />
        </g>
      </g>
      {mouthOpen ? (
        <>
          <path d="M58 64Q64 62 70 64Q69 73 64 74Q59 73 58 64Z" fill={DARK} />
          <path d="M60 68Q64 66 68 68Q68 74 64 74.5Q60 74 60 68Z" fill={TONGUE} />
        </>
      ) : (
        <path
          d="M64 64V65.6M59 65.6Q61.5 69 64 65.6Q66.5 69 69 65.6"
          fill="none"
          stroke={DARK}
          strokeWidth="2.6"
        />
      )}
    </>
  )
}

function Eye({ x }: { x: number }): React.JSX.Element {
  return (
    <>
      <circle cx={x} cy="51" r="6.6" fill={DARK} />
      <circle cx={x + 2} cy="48.8" r="2.4" fill="#fff" />
      <circle cx={x - 2.4} cy="53.6" r="1" fill="#fff" />
    </>
  )
}

function Laugh(): React.JSX.Element {
  return (
    <>
      <path
        d="M46.5 53Q52 45 57.5 53M70.5 53Q76 45 81.5 53"
        fill="none"
        stroke={DARK}
        strokeWidth="3"
      />
      <path d="M57 63.5Q64 66 71 63.5Q70 71.5 64 72.5Q58 71.5 57 63.5Z" fill={DARK} />
      <path
        d="M60 67.5Q64 65.5 68 67.5Q69 77 64 77.6Q59 77 60 67.5Z"
        fill={TONGUE}
        stroke={INK}
        strokeWidth="2.2"
      />
    </>
  )
}
