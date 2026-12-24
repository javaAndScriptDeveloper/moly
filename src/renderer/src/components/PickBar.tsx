import { Reply } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { AppState } from '../../../shared/types'
import { picksOnBoard, type BoardContent } from '../board-menu'
import { bulkTargets } from '../board-model'
import { dialogOpen, isTextEntry } from '../dom'
import { BulkReplyDialog } from './BulkReplyDialog'
import { clearPicks, keepPicks, useMoly } from '../store'
import { plural, t } from '../strings/t'

// Picks last while the Now page is on screen, and only for sessions it shows that can take a reply.
export function PickBar({
  state,
  content
}: {
  state: AppState
  content: BoardContent
}): React.JSX.Element {
  const picks = useMoly((store) => store.boardPicks)
  const quickReplies = useMoly((store) => store.quickReplies)
  const [replying, setReplying] = useState(false)
  const closeReply = useCallback(() => setReplying(false), [])
  const recipients = bulkTargets(state, { quickReplies }, picksOnBoard(content, picks)).eligible
  const kept = recipients.map(({ sessionId }) => sessionId)
  const count = kept.length
  const stale = count !== picks.length
  useEffect(() => {
    if (stale) keepPicks(kept)
  })
  useEffect(() => clearPicks, [])
  useEffect(() => {
    if (count === 0) return
    // Runs after popovers and fields had their turn: an Escape they used is already handled.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (dialogOpen() || isTextEntry(event.target)) return
      event.preventDefault()
      clearPicks()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [count])
  return (
    <>
      {count > 0 && (
        <div className="pick-bar flex shrink-0 items-center gap-2.5 border-t border-line-strong bg-bg-well py-2 pr-5 pl-6">
          <button type="button" className="btn btn-primary" onClick={() => setReplying(true)}>
            <Reply aria-hidden />
            {plural('board.bulk.replyTo', count)}
          </button>
          <button type="button" className="btn" aria-keyshortcuts="Escape" onClick={clearPicks}>
            {t('board.bulk.clear')}
          </button>
          <span className="ml-auto text-xs text-muted">{t('board.bulk.clearKey')}</span>
        </div>
      )}
      {/* Beside the bar, not in it, so it stays mounted while the picks it sends to run out. */}
      {replying && <BulkReplyDialog state={state} recipients={recipients} onClose={closeReply} />}
    </>
  )
}
