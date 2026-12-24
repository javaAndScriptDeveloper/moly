import {
  UPDATABLE_AGENTS,
  type CliCheck,
  type CliUpdate,
  type CliUpdateStatus,
  type UpdatableAgent
} from '../../shared/types'
import { dayDateTime, oneLine } from './format'
import type { GlyphState } from './glyphs'
import { t } from './strings/t'

export interface CliUpdateOutcome {
  // A failure carries the error glyph beside its text, so it reads without colour.
  glyph: GlyphState | null
  text: string
}

export interface CliUpdateLine {
  agent: UpdatableAgent
  name: string
  versions: string
  outcome: CliUpdateOutcome
}

export interface CliUpdatesView {
  lines: CliUpdateLine[]
  checking: boolean
}

export function cliUpdatesView(
  status: CliUpdateStatus,
  check: Pick<CliCheck, 'current' | 'readErrors'> | null
): CliUpdatesView {
  return {
    lines: UPDATABLE_AGENTS.map((agent) => ({
      agent,
      name: t(`accountsPage.vendor.${agent}`),
      versions: t('settings.cliUpdates.versions', {
        installed: installedOf(agent, check),
        latest: latestOf(status.updates[agent])
      }),
      outcome: outcomeOf(status.updates[agent], status.running.includes(agent))
    })),
    checking: status.running.length > 0
  }
}

// A native install's channel names no latest version, so a finished check can leave none.
function latestOf({ latest, installed }: CliUpdate): string {
  return (
    latest ?? t(installed ? 'settings.cliUpdates.notReported' : 'settings.cliUpdates.notChecked')
  )
}

function installedOf(
  agent: UpdatableAgent,
  check: Pick<CliCheck, 'current' | 'readErrors'> | null
): string {
  const version = check?.current[agent]
  if (version) return version
  return t(
    check?.readErrors[agent] ? 'settings.cliUpdates.unreadable' : 'settings.cliUpdates.notFound'
  )
}

function outcomeOf({ updatedAt, failure }: CliUpdate, running: boolean): CliUpdateOutcome {
  if (running) return { glyph: 'running', text: t('settings.cliUpdates.checking') }
  if (failure) {
    return {
      glyph: 'error',
      text: t('settings.cliUpdates.failed', { reason: oneLine(failure.reason) })
    }
  }
  return {
    glyph: null,
    text: updatedAt
      ? t('settings.cliUpdates.updated', { time: dayDateTime(updatedAt) })
      : t('settings.cliUpdates.neverUpdated')
  }
}
