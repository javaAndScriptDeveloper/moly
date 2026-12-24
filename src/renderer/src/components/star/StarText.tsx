import type { RefObject } from 'react'
import type { StarScene } from '../../../../shared/star-scenes'
import type { GithubAccount } from '../../../../shared/types'
import { t } from '../../strings/t'
import type { StarGift } from './hooks'
import { StarShape } from './StarShape'

export type StarButton = 'give' | 'later'

const handle = (login: string): string => `@${login}`

export interface StarTextProps {
  scene: StarScene
  titleId: string
  accounts: GithubAccount[]
  gift: StarGift
  laterRef: RefObject<HTMLButtonElement | null>
  giveIconRef?: RefObject<SVGSVGElement | null>
  onHover?: (button: StarButton | null) => void
  onClose: () => void
}

export function StarText({
  scene,
  titleId,
  accounts,
  gift,
  laterRef,
  giveIconRef,
  onHover,
  onClose
}: StarTextProps): React.JSX.Element {
  const { account, busy, error, given, give } = gift
  const inRow = scene === 'fall'
  const label = inRow
    ? ({ ask: 'star.send', done: 'star.sent' } as const)
    : ({ ask: 'star.give', done: 'star.given' } as const)
  const giveButton = (
    <button
      type="button"
      className="btn btn-primary star-give"
      disabled={busy || given}
      onClick={() => void give()}
      onPointerEnter={() => onHover?.('give')}
      onPointerLeave={() => onHover?.(null)}
    >
      <StarShape ref={giveIconRef} />
      {t(given ? label.done : label.ask)}
    </button>
  )
  const laterButton = (
    <button
      ref={laterRef}
      type="button"
      className="btn btn-lg btn-ghost star-later"
      disabled={busy}
      onClick={onClose}
      onPointerEnter={() => onHover?.('later')}
      onPointerLeave={() => onHover?.(null)}
    >
      {t(given ? 'star.close' : 'star.later')}
    </button>
  )
  return (
    <div className="star-text">
      <div aria-live="polite">
        <h2 id={titleId}>{t(`star.${scene}.${given ? 'thanks' : 'title'}`)}</h2>
        <p>{t(`star.${scene}.${given ? 'thanksBody' : 'body'}`)}</p>
      </div>
      {!inRow && giveButton}
      {accounts.length > 1 &&
        (given ? (
          <p className="star-from">{t('star.from', { login: account.login })}</p>
        ) : (
          <AccountRow accounts={accounts} gift={gift} />
        ))}
      {error && (
        <p role="alert" className="mt-2.5 text-st-error">
          {error}
        </p>
      )}
      {inRow ? (
        <div className="star-actions">
          {giveButton}
          {laterButton}
        </div>
      ) : (
        laterButton
      )}
    </div>
  )
}

function AccountRow({
  accounts,
  gift: { account, choose, busy }
}: {
  accounts: GithubAccount[]
  gift: StarGift
}): React.JSX.Element {
  return (
    <div className="star-accounts" role="radiogroup" aria-label={t('star.accounts')}>
      {accounts.map(({ id, login }) => (
        <label key={id}>
          <input
            type="radio"
            name="star-account"
            checked={id === account.id}
            disabled={busy}
            onChange={() => choose(id)}
          />
          <span>{handle(login)}</span>
        </label>
      ))}
    </div>
  )
}
