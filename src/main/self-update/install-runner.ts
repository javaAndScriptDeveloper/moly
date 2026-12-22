import { dirname } from 'node:path'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import {
  advance,
  installed,
  installLayout,
  renamedInstall,
  replacedApp,
  rollBack,
  rolledBack,
  stuck,
  type Journal,
  type Step
} from './install-plan'

export interface InstallOps {
  exists: (path: string) => Promise<boolean>
  // Copies a folder whole, keeping an app's links and signature.
  copy: (from: string, to: string) => Promise<void>
  // An atomic rename on the same volume.
  move: (from: string, to: string) => Promise<void>
  // Removes a folder or file with everything in it; a missing one is fine.
  remove: (path: string) => Promise<void>
  // Tells Launch Services which copy of the app to open.
  register: (app: string) => Promise<void>
  // Tells Launch Services to forget an app, so opening it by name no longer finds it.
  unregister: (app: string) => Promise<void>
  // Starts the app and waits for it to open its window: null once it did, else why not.
  start: (app: string, marker: string) => Promise<string | null>
  // Starts the app without waiting for it.
  launch: (app: string) => void
  save: (journal: Journal) => Promise<void>
}

// Runs the journal from its first pending step to the end and returns the last journal saved. A
// failed install step turns into a rollback; a failed rollback step leaves the journal stuck with
// the reason, and whatever app is in place is opened so the author hears about it.
export async function runInstall(start: Journal, ops: InstallOps): Promise<Journal> {
  let journal = start
  for (let step = journal.pending[0]; step !== undefined; step = journal.pending[0]) {
    let failure: string | null
    try {
      failure = await runStep(step, journal, ops)
    } catch (error) {
      failure = t('orchestrator.update.install.stepFailed', {
        step: t(`orchestrator.update.install.steps.${step}`),
        reason: messageOf(error)
      })
    }
    if (failure === null) {
      // The new build already runs; the app in place is left alone.
      if (step === 'finish') {
        journal = installed(journal)
        await ops.save(journal)
        return journal
      }
      journal = advance(journal)
    } else if (journal.phase === 'install' && step !== 'finish') {
      journal = rollBack(journal, failure)
    } else {
      journal = stuck(journal, failure)
      // The new build already runs; a second copy would only be closed again.
      if (step === 'finish') {
        await ops.save(journal)
        return journal
      }
    }
    await ops.save(journal)
  }
  if (journal.phase === 'rollback') {
    journal = rolledBack(journal)
    await ops.save(journal)
  }
  await launchWhatIsThere(journal, ops)
  return journal
}

async function runStep(step: Step, journal: Journal, ops: InstallOps): Promise<string | null> {
  const { app, update, state } = journal.paths
  const replaced = replacedApp(journal.paths)
  const renamed = renamedInstall(journal.paths)
  const at = installLayout(journal.paths)
  switch (step) {
    case 'backup-state':
      await copyWhole(state, at.statePartial, at.stateBackup, ops)
      return null
    case 'stage-update':
      await copyWhole(update, at.stagedPartial, at.staged, ops)
      return null
    case 'keep-previous':
      // A renamed build never replaces something else that has its name; going back would remove
      // it. The app checks this before it quits; this catches whatever appeared since.
      if (renamed && (await ops.exists(app)))
        return t('orchestrator.update.install.nameTaken', { path: app })
      // A previous copy beside a present app is a leftover; the app in place is the one to keep.
      if (await ops.exists(replaced)) {
        await ops.remove(at.previous)
        await ops.move(replaced, at.previous)
      }
      return null
    case 'swap':
      if (await ops.exists(at.staged)) await ops.move(at.staged, app)
      await ops.register(app)
      // Launch Services follows a moved app, so it is forgotten where it now is; at its old path
      // lsregister finds nothing and fails. Same-named copies need not be: the one in place wins.
      if (renamed && (await ops.exists(at.previous))) await ops.unregister(at.previous)
      return null
    case 'start':
      await ops.remove(at.started)
      return ops.start(app, at.started)
    case 'finish':
      // The previous app and the state copy stay for going back; the installed update's folder goes,
      // as the app in place is that build now.
      if (await ops.exists(at.previous)) {
        await ops.remove(at.kept)
        await ops.move(at.previous, at.kept)
      }
      for (const path of [at.started, dirname(update)]) await ops.remove(path)
      return null
    case 'restore-state':
      if (await ops.exists(at.stateBackup)) {
        await ops.remove(at.failedState)
        if (await ops.exists(state)) await ops.move(state, at.failedState)
        await ops.move(at.stateBackup, state)
      }
      return null
    case 'restore-app':
      // A kept app comes out beside the app first, so a stop midway still leaves one to open.
      if (!(await ops.exists(at.previous)) && (await ops.exists(at.kept)))
        await ops.move(at.kept, at.previous)
      if (await ops.exists(at.previous)) {
        await ops.remove(replaced)
        await ops.move(at.previous, replaced)
      }
      // A renamed build goes only once the previous app is back, so there is always one to open.
      if (renamed && (await ops.exists(replaced))) await ops.remove(app)
      await ops.register(replaced)
      return null
    case 'clean':
      // The update that failed goes too, so it is not offered again.
      for (const path of [
        at.staged,
        at.stagedPartial,
        at.statePartial,
        at.failedState,
        at.stateBackup,
        at.started,
        at.kept,
        dirname(update)
      ])
        await ops.remove(path)
      return null
  }
}

// Copies into a partial folder and renames it at the end, so the target exists only when whole. A
// target already there is copied again: it may be the state copy an earlier install kept, and the
// source does not change before the swap, so copying again is always safe.
async function copyWhole(
  from: string,
  partial: string,
  to: string,
  ops: InstallOps
): Promise<void> {
  for (const path of [to, partial]) await ops.remove(path)
  await ops.copy(from, partial)
  await ops.move(partial, to)
}

// Runs the journal; a helper that cannot carry on, e.g. as a journal cannot be saved, gives up at the
// last journal the run reached, not the one it started from, so the app opened fits how far it got.
export async function runOrAbandon(start: Journal, ops: InstallOps): Promise<void> {
  let reached = start
  const tracked: InstallOps = {
    ...ops,
    save: (journal) => {
      reached = journal
      return ops.save(journal)
    }
  }
  try {
    await runInstall(start, tracked)
  } catch (error) {
    await abandonInstall(reached, messageOf(error), ops)
  }
}

// The reason is kept if it still can be, and the app in place is opened either way, so the author
// is never left without one.
async function abandonInstall(journal: Journal, reason: string, ops: InstallOps): Promise<void> {
  try {
    await ops.save(stuck(journal, reason))
  } finally {
    await launchWhatIsThere(journal, ops)
  }
}

// An install opens the app in place, which may already have run on the state; a rollback opens the
// previous app it was putting back.
async function launchWhatIsThere(journal: Journal, ops: InstallOps): Promise<void> {
  const { app } = journal.paths
  const replaced = replacedApp(journal.paths)
  const { previous } = installLayout(journal.paths)
  const order = journal.phase === 'install' ? [app, replaced, previous] : [replaced, previous, app]
  for (const candidate of order) if (await ops.exists(candidate)) return ops.launch(candidate)
}
