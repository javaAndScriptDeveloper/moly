import { useEffect, useId, useRef } from 'react'
import { useModal } from '../skills/hooks'
import { useLeaving, usePointerLook } from './hooks'
import { SceneBody, type SceneContent } from './SceneBody'

export function SceneDialog({ onClose, ...content }: SceneContent): React.JSX.Element {
  const { scene, gift } = content
  const { busy, given } = gift
  const { leaving, leave, onAnimationEnd } = useLeaving(onClose)
  const { ref, onCancel } = useModal(leave, busy)
  const titleId = useId()
  const later = useRef<HTMLButtonElement>(null)
  usePointerLook(ref, !given)

  // On opening, and again once GitHub answers: the buttons lose the focus while they are disabled.
  useEffect(() => {
    if (!busy) later.current?.focus()
  }, [busy])

  return (
    <dialog
      ref={ref}
      onCancel={onCancel}
      onClose={onClose}
      closedby={busy ? 'none' : 'any'}
      aria-labelledby={titleId}
      onAnimationEnd={onAnimationEnd}
      className={`star-dialog star-${scene} ${given ? 'is-given' : ''} ${leaving ? 'is-leaving' : ''}`}
    >
      <SceneBody {...content} titleId={titleId} laterRef={later} onClose={leave} />
    </dialog>
  )
}
