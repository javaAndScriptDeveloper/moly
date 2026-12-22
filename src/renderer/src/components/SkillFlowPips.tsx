import { pauseOffscreen } from '../offscreen-motion'
import type { Pip } from '../skill-flow-item'
import { t } from '../strings/t'

const DOT = 'size-[7px] rounded-full border-[1.5px]'

const LOOK: Record<Pip, string> = {
  passed: `${DOT} border-st-done bg-st-done`,
  'self-check': `${DOT} border-st-paused bg-st-paused`,
  // A skipped step is a short bar, not a dot, so it reads apart from waiting without its colour.
  skipped: 'h-[1.5px] w-[7px] bg-st-idle',
  running: `${DOT} glyph-spin border-st-run border-r-transparent`,
  waiting: `${DOT} border-st-idle`,
  // Silent steps leave the dot: a hollow square with no report, a solid diamond with no contact.
  'no-report': 'size-[7px] border-[1.5px] border-st-wait',
  'lost-contact': 'size-[6px] rotate-45 bg-st-error'
}

export function SkillFlowPips({ pips }: { pips: Pip[] }): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label={pips.map((pip) => t(`work.pip.${pip}`)).join(', ')}
      className="inline-flex flex-none items-center gap-[3px]"
    >
      {pips.map((pip, index) => (
        <i ref={pip === 'running' ? pauseOffscreen : undefined} key={index} className={LOOK[pip]} />
      ))}
    </span>
  )
}
