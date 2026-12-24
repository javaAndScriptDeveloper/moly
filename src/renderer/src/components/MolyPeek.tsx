import type { ReactNode } from 'react'
import type { MolyItem } from '../update-card-view'

const EYES: Record<MolyItem['state'], ReactNode> = {
  ready: (
    <>
      <circle cx="109" cy="138" r="5.8" />
      <circle cx="149" cy="138" r="5.8" />
    </>
  ),
  updating: <path className="moly-peek-line" d="M102 138q7 6 14 0M142 138q7 6 14 0" />,
  installed: <path className="moly-peek-line" d="M102 141q7-9 14 0M142 141q7-9 14 0" />,
  failed: (
    <>
      <circle cx="109" cy="140" r="5.8" />
      <circle cx="149" cy="140" r="5.8" />
      <path className="moly-peek-line" d="M101 129l13-5M157 129l-13-5" />
    </>
  )
}

// The bottom of the drawing is cut off by the edge Moly looks over.
export function MolyPeek({ state }: { state: MolyItem['state'] }): React.JSX.Element {
  return (
    <svg className="moly-peek" viewBox="50 50 158 158" aria-hidden="true">
      <g fill="#fff">
        <path d="M128 95c30 0 45 20 45 46 0 28-17 41-45 41s-45-13-45-41c0-26 15-46 45-46Z" />
        <path d="M116 100C82 92 54 132 54 171c0 15 23 17 30 5 6-11 1-26 8-34Z" />
        <path d="M140 100c34-8 62 32 62 71 0 15-23 17-30 5-6-11-1-26-8-34Z" />
        <path d="M121 104c-1-6-4-9-10-9-9 1-14-4-14-10 0-8 9-12 17-7-3-10 3-18 14-18s17 8 14 18c8-5 17-1 17 7 0 6-5 11-14 10-6 0-9 3-10 9Z" />
      </g>
      <g className="moly-peek-face">
        {EYES[state]}
        <path d="M121 153c0-4 4-5 8-5s8 1 8 5-4 7-8 7-8-3-8-7Z" />
      </g>
    </svg>
  )
}
