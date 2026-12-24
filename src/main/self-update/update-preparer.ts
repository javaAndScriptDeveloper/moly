import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { messageOf } from '../../shared/errors'
import type { OrchestratorState } from '../../shared/orchestrator/state'
import { unlessCode } from '../errno'
import type { commitsBetween, isAncestor } from '../orchestrator/local-merge'
import type { Orchestrators } from '../orchestrator/orchestrators'
import {
  tasksIn,
  updateCandidate,
  updateEvent,
  updateTrigger,
  type Preparation,
  type UpdateOutcome
} from './candidate'
import type { UpdateJob } from './prepare'

interface Deps {
  // The commit the running app was built from.
  running: string
  // Holds one folder per prepared commit, named by the commit, with the app in it.
  updatesDir: string
  orchestrators: Pick<Orchestrators, 'canAct' | 'get' | 'dispatch'>
  repoPath: (projectId: string) => string
  isOwnSource: (repoPath: string) => Promise<boolean>
  isAncestor: typeof isAncestor
  commitsBetween: typeof commitsBetween
  env: () => Promise<NodeJS.ProcessEnv>
  prepare: (job: UpdateJob) => Promise<Preparation>
  report: (message: string) => void
  // The update ready, or what it brings, changed.
  offered: () => void
}

export interface PreparedUpdate {
  commit: string
  // The merged tasks it brings.
  tasks: number
}

// offer-only: at the first sight of a project after a run other than green, which was logged
// before the restart; only an update prepared then is offered, and nothing is logged.
type Look = 'prepare' | 'offer-only'

interface Offer extends PreparedUpdate {
  projectId: string
  // The commits the update has that the running app lacks, to count its tasks again as they change.
  brought: ReadonlySet<string>
}

const COMMIT_FOLDER = /^[0-9a-f]{40}$/
const STAGING = 'staging-'

// Prepares an update of Moly Lab from its own project after each batch run, one at a time. Only the
// newest prepared build is kept.
export class UpdatePreparer {
  private readonly triggers = new Map<string, string>()
  private readonly queued = new Map<string, Look>()
  private preparing = false
  private offer: Offer | null = null
  private readonly stop = new AbortController()

  constructor(private readonly d: Deps) {}

  get ready(): PreparedUpdate | null {
    return this.offer && { commit: this.offer.commit, tasks: this.offer.tasks }
  }

  // At the first sight of a project a green run is prepared, as one a quit left unprepared; any
  // other run was already logged before the restart, so only an update prepared then is offered.
  changed(state: OrchestratorState): void {
    const { projectId } = state
    const trigger = updateTrigger(state)
    const before = this.triggers.get(projectId)
    this.triggers.set(projectId, trigger)
    if (trigger === 'off') this.withdraw(projectId)
    else if (this.offer?.projectId === projectId) this.recount(this.offer, state)
    if (trigger === before || trigger === 'off') return
    const look: Look =
      before === undefined && state.fullRun.last?.result !== 'green' ? 'offer-only' : 'prepare'
    if (this.queued.get(projectId) !== 'prepare') this.queued.set(projectId, look)
    this.next()
  }

  // The offer goes with the project it came from.
  projectsAre(projectIds: readonly string[]): void {
    if (this.offer && !projectIds.includes(this.offer.projectId))
      this.withdraw(this.offer.projectId)
  }

  dispose(): void {
    this.stop.abort()
  }

  private next(): void {
    const [first] = this.queued
    if (this.preparing || first === undefined || this.stop.signal.aborted) return
    const [projectId, look] = first
    this.queued.delete(projectId)
    this.preparing = true
    void this.consider(projectId, look)
      .catch((error: unknown) => this.d.report(messageOf(error)))
      .finally(() => {
        this.preparing = false
        this.next()
      })
  }

  private async consider(projectId: string, look: Look): Promise<void> {
    if (!this.d.orchestrators.canAct(projectId)) return this.withdraw(projectId)
    const repoPath = this.d.repoPath(projectId)
    if (!(await this.d.isOwnSource(repoPath))) return this.withdraw(projectId)
    const { settings, fullRun } = this.d.orchestrators.get(projectId)
    if (!settings.selfUpdate) return this.withdraw(projectId)
    if (look === 'offer-only') return this.offerPrepared(projectId, repoPath)
    const prepared = await this.prepared()
    const candidate = updateCandidate({ last: fullRun.last, running: this.d.running, prepared })
    if (candidate.kind === 'prepare') {
      const { commit } = candidate
      let outcome: UpdateOutcome | null
      try {
        outcome = await this.prepareIfNewer(repoPath, commit, prepared, settings.setupCommand)
      } catch (error) {
        outcome = { kind: 'error', commit, message: messageOf(error) }
      }
      if (this.stop.signal.aborted) return
      if (outcome) this.log(projectId, outcome)
    } else if (candidate.kind !== 'nothing-new') this.log(projectId, candidate)
    await this.offerPrepared(projectId, repoPath)
  }

  // The newest update prepared is offered once git shows it comes after the running app; the tasks
  // it brings are the merge records among the commits the running app lacks. No git runs while
  // nothing is prepared, and something is prepared only after the same history check passed.
  private async offerPrepared(projectId: string, repoPath: string): Promise<void> {
    const prepared = await this.prepared()
    if (prepared.length === 0) return this.withdraw(projectId)
    const env = await this.d.env()
    let newest = this.d.running
    for (const commit of prepared)
      if (await this.d.isAncestor(repoPath, newest, commit, env)) newest = commit
    if (newest === this.d.running) return this.withdraw(projectId)
    const brought = await this.d.commitsBetween(repoPath, this.d.running, newest, env)
    if (this.stop.signal.aborted || !this.d.orchestrators.canAct(projectId)) return
    const tasks = tasksIn(this.d.orchestrators.get(projectId).tasks, brought)
    if (this.offer?.commit === newest && this.offer.tasks === tasks) return
    this.offer = { projectId, commit: newest, brought, tasks }
    this.d.offered()
  }

  private recount(offer: Offer, state: OrchestratorState): void {
    const tasks = tasksIn(state.tasks, offer.brought)
    if (tasks === offer.tasks) return
    this.offer = { ...offer, tasks }
    this.d.offered()
  }

  private withdraw(projectId: string): void {
    if (this.offer?.projectId !== projectId) return
    this.offer = null
    this.d.offered()
  }

  // Null when the commit does not come after both the running app and the update already prepared.
  private async prepareIfNewer(
    repoPath: string,
    commit: string,
    prepared: readonly string[],
    setupCommand: string | null
  ): Promise<Preparation | null> {
    const env = await this.d.env()
    for (const base of [this.d.running, ...prepared])
      if (!(await this.d.isAncestor(repoPath, base, commit, env))) return null
    return this.prepare(repoPath, commit, setupCommand, env)
  }

  // The app is made in a staging folder and renamed to its commit only once its start check
  // passed, so a commit folder always holds a checked app. A staging folder a quit left behind goes
  // before the next one is made.
  private async prepare(
    repoPath: string,
    commit: string,
    setupCommand: string | null,
    env: NodeJS.ProcessEnv
  ): Promise<Preparation> {
    await this.remove((name) => name.startsWith(STAGING))
    const staging = join(this.d.updatesDir, `${STAGING}${commit}`)
    await mkdir(staging, { recursive: true })
    try {
      const outcome = await this.d.prepare({
        repoPath,
        commit,
        setupCommand,
        env,
        signal: this.stop.signal,
        into: staging
      })
      if (outcome.kind === 'ready') {
        await rename(staging, join(this.d.updatesDir, commit))
        // The update is ready even when an old one could not be removed.
        await this.remove((name) => name !== commit && COMMIT_FOLDER.test(name)).catch(
          (error: unknown) => this.d.report(messageOf(error))
        )
      }
      return outcome
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  private async prepared(): Promise<string[]> {
    const names = await unlessCode('ENOENT', [], readdir(this.d.updatesDir))
    return names.filter((name) => COMMIT_FOLDER.test(name))
  }

  private async remove(which: (name: string) => boolean): Promise<void> {
    const names = await unlessCode('ENOENT', [], readdir(this.d.updatesDir))
    for (const name of names.filter(which))
      await rm(join(this.d.updatesDir, name), { recursive: true, force: true })
  }

  private log(projectId: string, outcome: UpdateOutcome): void {
    if (this.d.orchestrators.canAct(projectId))
      this.d.orchestrators.dispatch(projectId, updateEvent(outcome, new Date().toISOString()))
  }
}
