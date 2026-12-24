import { useEffect, useEffectEvent } from 'react'
import type { StarScene } from '../../shared/star-scenes'
import type { GithubAccount, StarOffer } from '../../shared/types'
import { isTextEntry, overlayOpen } from './dom'
import { NO_STAR_ANSWER, run, useMoly } from './store'

const SETTLE_MS = 500
// A preview over the whole window covers a card; a dialog hides the preview.
const CARDS: readonly StarScene[] = ['fall', 'corner']
// Main names accounts only when it is time, so asking in between changes nothing.
const ASK_MS = 10 * 60 * 1000

// :active is a held pointer: opening between a press and its release would swallow the click.
// Without the document's focus the author may be typing in the preview page or another app.
function quiet(scene: StarScene): boolean {
  return (
    document.hasFocus() &&
    !document.documentElement.matches(':active') &&
    !overlayOpen() &&
    !(CARDS.includes(scene) && document.querySelector('[data-preview-full]')) &&
    document.querySelector('[role="menu"]') === null &&
    !isTextEntry(document.activeElement)
  )
}

// Calls open with the waiting offer once two ticks in a row are quiet.
function useWhenQuiet(waiting: StarOffer | null, open: (offer: StarOffer) => void): void {
  const onQuiet = useEffectEvent(open)
  useEffect(() => {
    if (!waiting) return
    let settled = false
    // A native drag can end :active while the author still holds the pointer.
    const unsettle = (): void => {
      settled = false
    }
    window.addEventListener('dragover', unsettle, true)
    const timer = setInterval(() => {
      const now = quiet(waiting.scene)
      if (now && settled) {
        clearInterval(timer)
        onQuiet(waiting)
      }
      settled = now
    }, SETTLE_MS)
    return () => {
      clearInterval(timer)
      window.removeEventListener('dragover', unsettle, true)
    }
  }, [waiting])
}

// Main decides when it is time; it is asked when a GitHub account appears, on return to the window
// and every few minutes. Its answer can take seconds, so the offer waits for a quiet moment.
// Returns the question to show now, and what closes it.
export function useStarOffer(
  accounts: GithubAccount[]
): [{ accounts: GithubAccount[]; scene: StarScene } | null, () => void] {
  const starOffer = useMoly((store) => store.starOffer)
  // Compared by identity: each answer from main is a new object, not yet shown.
  const shownOffer = useMoly((store) => store.shownStarOffer)
  const offeredAccounts = accounts.filter(({ id }) => starOffer?.accountIds.includes(id))
  const liveOffer = offeredAccounts.length > 0 ? starOffer : null
  const accountIds = accounts.map(({ id }) => id).join()

  useEffect(() => {
    if (!accountIds) return
    const ids = accountIds.split(',')
    const ask = (): void => {
      if (useMoly.getState().starOffer?.accountIds.some((id) => ids.includes(id))) return
      run(
        window.moly.offerStar().then((next) => {
          if (next) useMoly.setState({ starOffer: next })
        })
      )
    }
    ask()
    const again = setInterval(ask, ASK_MS)
    window.addEventListener('focus', ask)
    return () => {
      clearInterval(again)
      window.removeEventListener('focus', ask)
    }
  }, [accountIds])

  useWhenQuiet(liveOffer === shownOffer ? null : liveOffer, (offer) => {
    useMoly.setState({ shownStarOffer: offer, starAnswer: NO_STAR_ANSWER })
    run(window.moly.starShown(offer.scene))
  })

  const shown =
    liveOffer && liveOffer === shownOffer
      ? { accounts: offeredAccounts, scene: liveOffer.scene }
      : null
  return [shown, () => useMoly.setState({ starOffer: null })]
}
