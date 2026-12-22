import { pauseOffscreen } from '../offscreen-motion'
import type { ReactNode } from 'react'
import type { GlyphState } from '../glyphs'
import { t } from '../strings/t'

const COLOR: Record<GlyphState, string> = {
  waiting: 'text-st-wait',
  error: 'text-st-error',
  paused: 'text-st-paused',
  done: 'text-st-done',
  running: 'text-st-run glyph-spin',
  queued: 'text-st-queue',
  idle: 'text-st-idle',
  info: 'text-accent',
  warning: 'text-st-wait',
  disconnected: 'text-st-error'
}

// One shape per state on a 24-unit grid, so a state reads without its colour.
const SHAPE: Record<GlyphState, ReactNode> = {
  waiting: <circle cx="12" cy="12" r="7.5" fill="currentColor" stroke="none" />,
  error: (
    <>
      <path d="M12 4.5 20.5 19.5H3.5Z" fill="currentColor" strokeWidth={2.5} />
      <path d="M12 10v4" stroke="var(--on-accent)" />
      <circle cx="12" cy="17" r="1.1" fill="var(--on-accent)" stroke="none" />
    </>
  ),
  paused: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M10 9v6M14 9v6" />
    </>
  ),
  done: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m8.6 12.3 2.3 2.3 4.6-4.7" />
    </>
  ),
  running: (
    <>
      <circle cx="12" cy="12" r="8" opacity={0.3} />
      <path d="M12 4a8 8 0 0 1 6.93 12" />
    </>
  ),
  queued: <circle cx="12" cy="12" r="8" strokeDasharray="1.6 4.68" />,
  idle: <circle cx="12" cy="12" r="4.5" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 11v5" />
      <circle cx="12" cy="8" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  warning: (
    <>
      <path d="M12 4.5 20.5 19.5H3.5Z" />
      <path d="M12 10v4" />
      <circle cx="12" cy="16.9" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  disconnected: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m6.4 6.4 11.2 11.2" />
    </>
  )
}

export function StatusGlyph({
  state,
  label
}: {
  state: GlyphState
  label?: string
}): React.JSX.Element {
  return (
    <svg
      ref={state === 'running' ? pauseOffscreen : undefined}
      viewBox="0 0 24 24"
      role="img"
      aria-label={t(`status.${state}`)}
      className={`size-3.5 flex-none ${COLOR[state]}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {label && <title>{label}</title>}
      {SHAPE[state]}
    </svg>
  )
}
