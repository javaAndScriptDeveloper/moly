import type { Ref } from 'react'
import { STAR_VIEW_BOX, starPath } from './star-path'

export function StarShape({
  ref,
  className
}: {
  ref?: Ref<SVGSVGElement>
  className?: string
}): React.JSX.Element {
  return (
    <svg ref={ref} className={className} viewBox={STAR_VIEW_BOX} aria-hidden>
      <path d={starPath(1)} />
    </svg>
  )
}
