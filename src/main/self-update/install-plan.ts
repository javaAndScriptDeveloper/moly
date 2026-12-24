import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { t } from '../../renderer/src/strings/t'
import type { OrchestratorEvent } from '../../shared/orchestrator/state'

// Each step can run again after a crash midway and ends in the same place, so the helper always
// redoes the first pending step instead of guessing how far it got.
export const INSTALL_STEPS = [
  'backup-state',
  'stage-update',
  'keep-previous',
  'swap',
  'start',
  'finish'
] as const
export const ROLLBACK_STEPS = ['restore-state', 'restore-app', 'clean'] as const

export type InstallStep = (typeof INSTALL_STEPS)[number]
export type RollbackStep = (typeof ROLLBACK_STEPS)[number]
export type Step = InstallStep | RollbackStep

const pathsSchema = z.object({
  // Where the new app goes: beside the installed one, under the name its build gave it.
  app: z.string(),
  // The installed app being replaced; absent means app is replaced in place.
  replaced: z.string().optional(),
  // The prepared app; its parent folder is the update's folder inside the state folder.
  update: z.string(),
  state: z.string(),
  // Holds the journal, the state copy and the helper; outside the state folder so restoring the
  // state never touches it.
  work: z.string()
})

export const journalSchema = z.object({
  commit: z.string(),
  paths: pathsSchema,
  helper: z.number().int(),
  // An installed update keeps the previous app and the state copy, for the author to go back to.
  phase: z.enum(['install', 'installed', 'rollback', 'rolled-back', 'stuck']),
  pending: z.array(z.enum([...INSTALL_STEPS, ...ROLLBACK_STEPS])),
  // Why the update was undone, or why undoing it got stuck.
  reason: z.string().optional(),
  // The author asked to go back, so the update itself did not fail.
  goingBack: z.boolean().optional()
})

export type InstallPaths = z.infer<typeof pathsSchema>
export type Journal = z.infer<typeof journalSchema>

export function replacedApp(paths: Pick<InstallPaths, 'app' | 'replaced'>): string {
  return paths.replaced ?? paths.app
}

// Whether the new app goes under another name than the one it replaces. APFS ignores case, so a
// name that only changes case is the same bundle path.
export function renamedInstall(paths: Pick<InstallPaths, 'app' | 'replaced'>): boolean {
  return replacedApp(paths).toLowerCase() !== paths.app.toLowerCase()
}

// The previous app is kept under its own name, so going back puts it where it was.
export function installLayout(paths: InstallPaths): {
  staged: string
  stagedPartial: string
  // Visible beside the app, so a machine that stops between the two renames of the swap still
  // leaves an app the author can open, and opening it resumes the journal.
  previous: string
  // Where a finished install keeps the previous app for going back: hidden beside the app, so the
  // author does not open the old build on the new state by mistake.
  kept: string
  stateBackup: string
  statePartial: string
  failedState: string
  started: string
} {
  const folder = dirname(paths.app)
  const name = basename(paths.app, '.app')
  const replaced = basename(replacedApp(paths), '.app')
  return {
    staged: join(folder, `.${name}.new.app`),
    stagedPartial: join(folder, `.${name}.new.partial`),
    previous: join(folder, `${replaced} (previous).app`),
    kept: join(folder, `.${replaced}.previous.app`),
    stateBackup: join(paths.work, 'state'),
    statePartial: join(paths.work, 'state.partial'),
    failedState: join(paths.work, 'state.failed'),
    started: join(paths.work, 'started')
  }
}

export function journalFile(work: string): string {
  return join(work, 'journal.json')
}

export function advance(journal: Journal): Journal {
  return { ...journal, pending: journal.pending.slice(1) }
}

// The state is put back only once the new app may have run on it; the app only once it was moved.
// An installed journal has every step done, so going back from it runs every rollback step; it has
// no reason, as the author asked for it.
export function rollBack(journal: Journal, reason?: string): Journal {
  const done = INSTALL_STEPS.filter((step) => !journal.pending.includes(step))
  const pending = ROLLBACK_STEPS.filter(
    (step) =>
      (step === 'restore-state' && done.includes('swap')) ||
      (step === 'restore-app' && done.includes('keep-previous')) ||
      step === 'clean'
  )
  const why = reason === undefined ? { goingBack: true } : { reason }
  return { ...journal, phase: 'rollback', pending, ...why }
}

export function installed(journal: Journal): Journal {
  return { ...journal, phase: 'installed', pending: [] }
}

export function rolledBack(journal: Journal): Journal {
  return { ...journal, phase: 'rolled-back', pending: [] }
}

export function stuck(journal: Journal, reason: string): Journal {
  return { ...journal, phase: 'stuck', pending: [], reason }
}

export type Recovery =
  | { kind: 'none' }
  // The helper is still at work; this copy must not touch the state.
  | { kind: 'wait' }
  // The helper started this app and waits for it to open its window.
  | { kind: 'confirm-start'; marker: string; commit: string }
  // The helper is gone midway: start it again and quit, so it finishes or undoes the install.
  | { kind: 'resume' }
  | { kind: 'rolled-back'; journal: Journal }
  | { kind: 'stuck'; journal: Journal }

export function recovery(journal: Journal | null, helperAlive: boolean): Recovery {
  if (!journal || journal.phase === 'installed') return { kind: 'none' }
  if (journal.phase === 'rolled-back') return { kind: 'rolled-back', journal }
  if (journal.phase === 'stuck') return { kind: 'stuck', journal }
  if (!helperAlive) return { kind: 'resume' }
  if (journal.phase === 'install' && journal.pending[0] === 'start')
    return {
      kind: 'confirm-start',
      marker: installLayout(journal.paths).started,
      commit: journal.commit
    }
  return { kind: 'wait' }
}

export interface InstallReport {
  message: string
  event: OrchestratorEvent
  // Null when the author asked to go back, even if that got stuck: the update did not fail.
  failed: { commit: string; reason: string } | null
}

// What the author is told about a finished rollback or a stuck install, what the orchestrator log
// records of it, and what is held back from installing again.
export function installReport(
  done: Extract<Recovery, { kind: 'rolled-back' | 'stuck' }>,
  at: string
): InstallReport {
  const { journal } = done
  const { commit, reason } = journal
  const failed = journal.goingBack || reason === undefined ? null : { commit, reason }
  if (done.kind === 'stuck')
    return {
      message: t('orchestrator.update.install.stuck', {
        commit,
        reason: reason ?? '',
        previous: installLayout(journal.paths).previous,
        kept: installLayout(journal.paths).kept,
        work: journal.paths.work
      }),
      event: { type: 'update-stuck', commit, reason: reason ?? '', at },
      failed
    }
  return {
    message: reason
      ? t('orchestrator.update.install.rolledBack', { commit, reason })
      : t('orchestrator.update.install.wentBack', { commit }),
    event: { type: 'update-rolled-back', commit, ...(reason ? { reason } : {}), at },
    failed
  }
}
