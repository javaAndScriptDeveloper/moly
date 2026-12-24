import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { pauseOffscreen } from '../../offscreen-motion'
import { useLeaving } from './hooks'
import { SceneBody, type SceneContent } from './SceneBody'

// A scene that leaves the window usable. It is a region and not a dialog: dialogOpen() would turn
// the shortcuts off and hide the preview.
export function SceneCard({ onClose, ...content }: SceneContent): React.JSX.Element {
  const { scene, gift } = content
  const { busy, given } = gift
  const { leaving, leave, onAnimationEnd } = useLeaving(onClose)
  const titleId = useId()
  const card = useRef<HTMLElement>(null)
  const later = useRef<HTMLButtonElement>(null)
  const hadFocus = useRef(false)

  useEffect(() => pauseOffscreen(card.current), [])

  // The buttons lose the focus while they are disabled. It comes back only to an author who had it
  // here and has not moved on.
  useLayoutEffect(() => {
    const { activeElement, body } = document
    const inside = card.current?.contains(activeElement) ?? false
    if (busy) hadFocus.current = inside
    else if (hadFocus.current && (inside || activeElement === body)) later.current?.focus()
  }, [busy])

  return (
    <section
      ref={card}
      aria-labelledby={titleId}
      onAnimationEnd={onAnimationEnd}
      // A click here leaves the focus, and the caret, where the author was typing.
      onMouseDown={(event) => event.preventDefault()}
      className={`star-card star-${scene} ${given ? 'is-given' : ''} ${leaving ? 'is-leaving' : ''}`}
    >
      <SceneBody {...content} titleId={titleId} laterRef={later} onClose={leave} />
    </section>
  )
}
