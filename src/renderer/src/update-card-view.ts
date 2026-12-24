import { newerFound, offeredVersion } from '../../shared/cli-versions'
import {
  UPDATABLE_AGENTS,
  type About,
  type CliCheck,
  type CliUpdate,
  type CliUpdateStatus,
  type RanRelease,
  type ReadyUpdate,
  type ReleaseUpdate,
  type UpdatableAgent,
  type VerifiedCliVersions
} from '../../shared/types'
import { entriesBetween, parseChangelog, type ChangelogEntry } from './changelog'
import { oneLine } from './format'
import { failedText } from './release-update-view'
import { plural, t } from './strings/t'

export type UpdateState = 'available' | 'updating' | 'installed' | 'failed' | 'ready'

export type UpdateAction =
  | { kind: 'update' | 'retry' | 'later'; agent: UpdatableAgent }
  | { kind: 'check' | 'see-failed' }
  | { kind: 'restart' | 'retry-moly' }
  | { kind: 'later-moly'; offer: string }

interface ItemBase {
  title: string
  line: string | null
  actions: UpdateAction[]
}

export interface AgentItem extends ItemBase {
  id: UpdatableAgent
  state: Exclude<UpdateState, 'ready'>
  // What closing the item saves: the versions it stays closed for.
  closed?: VerifiedCliVersions
}

export interface MolyItem extends ItemBase {
  id: 'moly'
  state: Exclude<UpdateState, 'available'>
  version: string
  // What a ready or installed version brings, newest first; empty in every other state and when Moly
  // does not know.
  news: ChangelogEntry[]
}

export type UpdateItem = AgentItem | MolyItem

export interface MolyUpdate {
  ready: ReadyUpdate | null
  // Null in a copy that does not update from releases.
  release: ReleaseUpdate | null
  // The version or commit of a newer build installed over the running one.
  installed: string | null
  restarting: 'restart' | 'quit' | null
}

export interface UpdateFacts {
  status: CliUpdateStatus | null
  check: CliCheck | null
  noticeClosed: VerifiedCliVersions | null
  moly: MolyUpdate
  molyLater: string | null
  ranRelease: RanRelease | null
  about: About | null
}

export function updateItems(facts: UpdateFacts): UpdateItem[] {
  return [
    molyItem(facts) ?? updatedItem(facts),
    ...UPDATABLE_AGENTS.map((agent) => cliItem(agent, facts))
  ].filter((item) => item !== null)
}

function cliItem(
  agent: UpdatableAgent,
  { status, check, noticeClosed }: UpdateFacts
): AgentItem | null {
  const name = t(`accountsPage.vendor.${agent}`)
  const update = status?.updates[agent]
  if (status?.updating.includes(agent)) {
    return {
      id: agent,
      state: 'updating',
      title: t('updateCard.updating', { name }),
      line: t('updateCard.updatingLine'),
      actions: []
    }
  }
  // A click during a check would wait for it unseen, so the update is offered once the check ends.
  const checking = status?.running.includes(agent) ?? false
  if (update?.failure?.duringUpdate && !putOff(update)) {
    return {
      id: agent,
      state: 'failed',
      title: t('updateCard.failed', { name }),
      line: checking ? t('settings.cliUpdates.checking') : oneLine(update.failure.reason),
      actions: checking
        ? [{ kind: 'later', agent }]
        : [
            { kind: 'retry', agent },
            { kind: 'later', agent }
          ]
    }
  }
  const offer = (title: string, line: string): AgentItem => ({
    id: agent,
    state: 'available',
    title,
    line: checking ? t('settings.cliUpdates.checking') : line,
    actions: checking
      ? [{ kind: 'later', agent }]
      : [
          { kind: 'update', agent },
          { kind: 'later', agent }
        ]
  })
  if (update?.latest && newerFound(update) && !putOff(update))
    return offer(
      t('updateCard.available', { name, version: update.latest }),
      t('updateCard.sessionsLine')
    )
  const installed =
    check && installedItem(agent, name, check, update?.updatedAt ?? null, noticeClosed)
  if (installed) return installed
  return update && mayBeNewer(update) && !putOff(update)
    ? offer(t('updateCard.maybeAvailable', { name }), t('updateCard.maybeAvailableLine'))
    : null
}

// The channel names no latest version, and its update has not run since the last check.
function mayBeNewer({ installed, latest, untried }: CliUpdate): boolean {
  return untried && installed !== null && latest === null
}

function putOff(update: CliUpdate): boolean {
  return update.later !== null && update.later === offeredVersion(update)
}

// A version Moly has not checked itself against yet, whoever installed it. A first install is not an
// update, so an agent never checked counts only when Moly updated it.
function installedItem(
  agent: UpdatableAgent,
  name: string,
  { current, verified, state, results }: CliCheck,
  updatedAt: string | null,
  noticeClosed: VerifiedCliVersions | null
): AgentItem | null {
  const version = current[agent]
  if (version === null || version === verified[agent] || version === noticeClosed?.[agent])
    return null
  if (verified[agent] === null && updatedAt === null) return null
  const checking = state === 'running'
  const failed = !checking && results.some(({ ok }) => !ok)
  return {
    id: agent,
    state: 'installed',
    title: t('updateCard.installed', { name, version }),
    line: t(
      checking
        ? 'selfcheck.checking'
        : failed
          ? 'updateCard.checkFailedLine'
          : 'updateCard.checkLine'
    ),
    actions: checking ? [] : [{ kind: failed ? 'see-failed' : 'check' }],
    closed: { claude: null, codex: null, ...noticeClosed, [agent]: version }
  }
}

function molyItem({ moly, molyLater, about }: UpdateFacts): MolyItem | null {
  const { ready, release, installed, restarting } = moly
  const found = release?.found ?? null
  const downloaded = found?.state === 'downloaded' ? found : null
  const failure = found?.state === 'failed' || found?.state === 'install-failed' ? found : null
  // A restart installs the prepared update over whatever is installed, so that one is offered.
  const version = ready?.shortCommit ?? downloaded?.version ?? installed ?? failure?.version ?? null
  if (version === null) return null
  if (restarting) {
    return {
      id: 'moly',
      version,
      state: 'updating',
      title: t(restarting === 'quit' ? 'restart.quitting' : 'restart.restarting'),
      line: t('updateCard.savingLine'),
      news: [],
      actions: []
    }
  }
  const releaseFailed = failure !== null && installed === null
  // A failure put off must not hide the same release once it is ready.
  const offer = releaseFailed ? `${version} failed` : version
  if (offer === molyLater) return null
  const later: UpdateAction = { kind: 'later-moly', offer }
  const reason = ready?.failure
    ? oneLine(ready.failure)
    : releaseFailed
      ? failedText(failure)
      : null
  if (reason !== null) {
    // A click during a check would do nothing, so another try is offered once the check ends.
    const checking = release?.check.state === 'running'
    return {
      id: 'moly',
      version,
      state: 'failed',
      title: t('updateCard.failed', { name: t('app.name') }),
      line: checking
        ? t('settings.releaseUpdate.checking')
        : t('updateCard.molyFailedLine', { reason: sentence(reason) }),
      news: [],
      actions: checking ? [later] : [{ kind: 'retry-moly' }, later]
    }
  }
  return {
    id: 'moly',
    version,
    state: 'ready',
    title: ready
      ? plural('orchestrator.selfUpdate.ready', ready.tasks, { version })
      : t('updateCard.ready', { version }),
    line: t('updateCard.restartLine'),
    news:
      !ready && downloaded?.changelog && about
        ? entriesBetween(parseChangelog(downloaded.changelog), about.version, version)
        : [],
    actions: [{ kind: 'restart' }, later]
  }
}

// A copy built from source shares the state a release saved, and was not updated from it. Later for a
// newer version leaves no Moly row, so this one does not come back in its place.
function updatedItem({ ranRelease, about, molyLater }: UpdateFacts): MolyItem | null {
  if (molyLater !== null || !about?.release || !ranRelease?.updatedFrom) return null
  const { version } = about
  return {
    id: 'moly',
    version,
    state: 'installed',
    title: t('updateCard.updated', { version }),
    line: t('updateCard.updatedLine'),
    news: entriesBetween(parseChangelog(about.changelog), ranRelease.updatedFrom, version),
    actions: []
  }
}

function sentence(text: string): string {
  return /[.…]$/.test(text) ? text : `${text}.`
}
