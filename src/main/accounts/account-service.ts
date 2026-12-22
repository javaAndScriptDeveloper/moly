import { activeFreeze } from '../../shared/account-freeze'
import { accountName, defaultAccountName } from './names'
import { clearAccountAssignments } from '../../shared/overrides'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import type {
  AccountFreeze,
  AccountHealth,
  AccountKind,
  AppState,
  MolyEvent,
  Vendor
} from '../../shared/types'
import { DEFAULT_LOGIN_VENDORS, defaultLimitId } from '../../shared/types'
import { requireCli, requireGh } from '../agents/adapters'
import type { CliCommand } from '../agents/cli-command'
import { platform } from '../platform'
import { unlessCode } from '../errno'
import { claudeCredentials } from '../secrets/claude-credentials'
import { readAccountIdentity, sameAccount, type AccountIdentity } from './identity'
import { paths } from '../paths'
import type { StateStore } from '../store'
import { claudeStatus, codexStatus, ghStatus, grokStatus } from './cli'
import {
  accountDir,
  provisionClaudeDir,
  provisionCodexDir,
  removeUnusedAccountDir
} from './folders'
import { startSignIn, type SignInRun } from './login'
import {
  clearPendingSignIn,
  psProcess,
  tableProcess,
  type PendingSignIn,
  recoverPendingSignIn,
  writePendingSignIn
} from './pending-sign-ins'
import {
  failureDetail,
  grokSignedInEmail,
  pastedCodeLine,
  signInVerdict,
  type SignInPage,
  type SignInExit
} from './sign-in'
import { cleanAmbientEnv } from '../env-hygiene'
import { setTimeout as sleep } from 'node:timers/promises'
import { needsAccountSignIn } from '../../renderer/src/account-health'
import { signedInAgain, withSignedOutSince } from './signed-out'
import { startsWindow } from '../../shared/limit-windows'

const PROBE_RETRY_MS = 2000
const TIMEOUT_MS = 600_000

export interface AccountServiceDeps {
  store: StateStore
  emit: (event: MolyEvent) => void
  forgetLimitHistory: (accountId: string) => void
  pathValue: () => Promise<string>
  isInUse: (accountId: string) => boolean
  shellEnv: () => Promise<NodeJS.ProcessEnv>
  openUrl: (url: string) => Promise<unknown>
  copyText: (text: string) => void
  // 'check' comes from a health check, which can read a login the service refuses as fine;
  // 'signIn' from a sign-in finished in Moly.
  signedInAgain?: (accountId: string, source: 'check' | 'signIn') => void
  // True when Moly has proved the account's login refused although a check reads it as fine.
  refusesSignIn?: (accountId: string) => boolean
  startSignIn?: typeof startSignIn
  probeRetryMs?: number
  timeoutMs?: number
}

interface Login {
  accountId: string | null
  id: string
  abort: AbortController
  done: PromiseWithResolvers<void>
  kind: AccountKind
  run?: SignInRun
  page?: SignInPage
  submitted: string[]
  cancelled: boolean
  // Set only for a new account: a folder that already belonged to one is never removed.
  newFolder: string | null
  keepFolder: boolean
}

interface LoginTarget {
  kind: AccountKind
  accountId: string
  dir: string
  bin: CliCommand
  env: NodeJS.ProcessEnv
  label: string | undefined
  isNew: boolean
}

function pendingOf(
  target: Pick<LoginTarget, 'kind' | 'dir' | 'isNew'>,
  pid: number | null
): PendingSignIn {
  return { kind: target.kind, dir: target.dir, isNew: target.isNew, pid }
}

type Outcome =
  | { status: 'done'; message?: string }
  | { status: 'failed'; message: string; detail?: string; existingAccountId?: string }
  | { status: 'cancelled'; message?: string; detail?: string }

type Wait = <T>(work: Promise<T>) => Promise<T>

type Identity = { kind: 'github'; login: string } | { kind: Vendor; email: string | null }

type Check = Pick<AccountHealth, 'state' | 'detail' | 'email'>

const SIGNED_IN: Check = { state: 'ok', detail: null }
const SIGNED_OUT: Check = { state: 'signed-out', detail: null }

function requireBin(kind: AccountKind, pathValue: string): Promise<CliCommand> {
  return kind === 'github' ? requireGh(pathValue) : requireCli(kind, pathValue)
}

function sameText(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function folderOf(state: AppState, kind: AccountKind, id: string): string | undefined {
  return kind === 'github'
    ? state.githubAccounts.find((account) => account.id === id)?.ghConfigDir
    : state.aiAccounts.find((account) => account.id === id && account.vendor === kind)?.configDir
}

async function removeSignInFolder(folder: string, kind: AccountKind): Promise<void> {
  if (kind === 'claude') await claudeCredentials().remove(folder)
  await removeUnusedAccountDir(folder)
}

// Runs where an outcome already exists, so it logs a failure instead of throwing.
async function cleanUp(folder: string | null, kind: AccountKind): Promise<string | null> {
  if (!folder) return null
  try {
    await removeSignInFolder(folder, kind)
    return null
  } catch (error) {
    console.error('Cleaning up a sign-in failed', error)
    return folder
  }
}

async function forgetSignIn(): Promise<void> {
  try {
    await clearPendingSignIn()
  } catch (error) {
    console.error('Forgetting a sign-in failed', error)
  }
}

export class AccountService {
  private active: Login | null = null
  private unstopped = new Set<string>()
  private results = new Map<string, AccountHealth>()
  // A check's results are older than anything recorded after it began: a sign-in or a mark.
  private recordedSinceCheck = new Set<string>()
  private checking?: Promise<AccountHealth[]>
  private readonly healthStop = new AbortController()

  constructor(private readonly deps: AccountServiceDeps) {}

  async startLogin(
    kind: AccountKind,
    opts: { label?: string; accountId?: string }
  ): Promise<{ loginId: string }> {
    if (this.active) throw new Error(t('errors.accountLoginBusy'))
    if (kind !== 'github' && opts.accountId === undefined && opts.label?.trim()) {
      const label = opts.label
      this.deps.store.read((state) => accountName(state.aiAccounts, kind, label))
    }
    const login: Login = {
      accountId: opts.accountId ?? null,
      id: randomUUID(),
      abort: new AbortController(),
      done: Promise.withResolvers(),
      newFolder: null,
      kind,
      submitted: [],
      cancelled: false,
      keepFolder: false
    }
    this.active = login
    let target: LoginTarget | null
    try {
      target = await this.setUp(login, kind, opts)
    } catch (error) {
      if ((await cleanUp(login.newFolder, login.kind)) === null) await forgetSignIn()
      this.release(login)
      throw error
    }
    if (target) void this.finish(login, target)
    else await this.conclude(login, { status: 'cancelled' })
    return { loginId: login.id }
  }

  async cancelLogin(loginId: string): Promise<void> {
    if (this.active?.id === loginId) await this.cancelActiveLogin()
  }

  async cancelActiveLogin(): Promise<void> {
    const login = this.active
    if (!login) return
    login.cancelled = true
    login.abort.abort()
    await login.done.promise
  }

  private ready(loginId: string): { login: Login; page: SignInPage; run: SignInRun } {
    const login = this.active
    if (!login || login.id !== loginId || login.abort.signal.aborted)
      throw new Error(t('errors.unknown.login', { id: loginId }))
    const { page, run } = login
    if (!page || !run) throw new Error(t('errors.signInNotReady'))
    return { login, page, run }
  }

  async openPage(loginId: string): Promise<void> {
    const { page } = this.ready(loginId)
    try {
      await this.deps.openUrl(page.url)
    } catch (error) {
      throw new Error(t('errors.signInBrowser'), { cause: error })
    }
  }

  async submitCode(loginId: string, code: string): Promise<void> {
    const { login, run } = this.ready(loginId)
    if (login.kind !== 'claude') throw new Error(t('errors.signInNoCode'))
    const line = pastedCodeLine(code)
    const trimmed = line.trim()
    login.submitted.push(trimmed, ...trimmed.split('#'))
    await run.writeLine(line)
  }

  setWindowStart(id: string, enabled: boolean): AppState {
    return this.deps.store.update((draft) => {
      const account = draft.aiAccounts.find((item) => item.id === id && startsWindow(item.vendor))
      if (!account) throw new Error(t('errors.unknown.account', { id }))
      account.startWindow = enabled
    })
  }

  freeze(id: string, freeze: AccountFreeze): AppState {
    const now = Date.now()
    return this.deps.store.update((draft) => {
      const account = draft.aiAccounts.find((item) => item.id === id)
      if (!account) throw new Error(t('errors.unknown.account', { id }))
      if (
        (freeze.spaceId !== null && !draft.spaces.some((space) => space.id === freeze.spaceId)) ||
        (freeze.until !== null && !(Date.parse(freeze.until) > now))
      )
        throw new Error(t('errors.freezeInvalid'))
      const existing = activeFreeze(account, now)
      if (existing && freeze.spaceId !== null && existing.spaceId !== freeze.spaceId)
        throw new Error(t('errors.freezeElsewhere'))
      account.freeze = freeze
    })
  }

  unfreeze(id: string): AppState {
    return this.deps.store.update((draft) => {
      const account = draft.aiAccounts.find((item) => item.id === id)
      if (!account) throw new Error(t('errors.unknown.account', { id }))
      delete account.freeze
    })
  }

  rename(vendor: Vendor, id: string, name: string): AppState {
    return this.deps.store.update((draft) => {
      const account = draft.aiAccounts.find((item) => item.id === id && item.vendor === vendor)
      if (!account) throw new Error(t('errors.unknown.account', { id }))
      account.label = accountName(draft.aiAccounts, vendor, name, id)
    })
  }

  async remove(kind: AccountKind, id: string): Promise<AppState> {
    const folder = this.deps.store.read((state) => folderOf(state, kind, id))
    if (folder === undefined) throw new Error(t('errors.unknown.account', { id }))
    if (this.active?.accountId === id) throw new Error(t('errors.accountSigningIn'))
    if (this.unstopped.has(id)) throw new Error(t('errors.accountSignInNotStopped'))
    if (this.deps.isInUse(id)) throw new Error(t('errors.accountInUse'))
    if (kind === 'claude') await claudeCredentials().remove(folder)
    const state = this.deps.store.update((draft) => {
      draft.aiAccounts = draft.aiAccounts.filter((account) => account.id !== id)
      draft.githubAccounts = draft.githubAccounts.filter((account) => account.id !== id)
      clearAccountAssignments(draft, id)
    })
    this.results.delete(id)
    this.publishHealth()
    // A state file that still named the account would point at a deleted folder after a restart.
    await this.deps.store.flush()
    this.deps.forgetLimitHistory(id)
    await removeUnusedAccountDir(folder).catch((error: unknown) => {
      throw new Error(t('errors.accountFolderRemoveFailed', { reason: messageOf(error) }), {
        cause: error
      })
    })
    return state
  }

  async recoverSignIn(): Promise<void> {
    await recoverPendingSignIn({
      isOwned: (dir) => this.ownedDirs().has(resolve(dir)),
      findProcess: platform === 'windows' ? tableProcess() : psProcess,
      removeFolder: removeSignInFolder
    })
  }

  private ownedDirs(): Set<string> {
    return this.deps.store.read(
      (state) =>
        new Set([
          ...state.aiAccounts.map((account) => resolve(account.configDir)),
          ...state.githubAccounts.map((account) => resolve(account.ghConfigDir))
        ])
    )
  }

  async logUnownedFolders(): Promise<void> {
    const owned = this.ownedDirs()
    const root = paths.accountsRoot()
    const kinds = await unlessCode('ENOENT', [], readdir(root, { withFileTypes: true }))
    for (const kind of kinds) {
      if (!kind.isDirectory()) continue
      const parent = join(root, kind.name)
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        const folder = join(parent, entry.name)
        if ((entry.isDirectory() || entry.isSymbolicLink()) && !owned.has(resolve(folder))) {
          console.warn(t('accounts.unownedFolder', { path: folder }))
        }
      }
    }
  }

  needsSignIn(id: string): boolean {
    return needsAccountSignIn(this.results.get(id))
  }

  // A failed turn learns a login is gone before a check does. The mark holds against any check
  // already running, but the next check replaces it with what it reads, ok included: a login
  // whose token the service refuses can still read as logged in to `auth status`.
  markNeedsSignIn(id: string): void {
    const kind = this.deps.store.read(
      (state) =>
        state.aiAccounts.find((account) => account.id === id)?.vendor ??
        DEFAULT_LOGIN_VENDORS.find((vendor) => defaultLimitId(vendor) === id)
    )
    if (kind === undefined) return
    const previous = this.results.get(id)
    // An entry that already needs sign-in may say more, such as which folder is missing.
    this.record(
      previous && needsAccountSignIn(previous)
        ? previous
        : { kind, id, ...SIGNED_OUT, checkedAt: new Date().toISOString() }
    )
    this.publishHealth()
  }

  checkHealth(): Promise<AccountHealth[]> {
    if (this.healthStop.signal.aborted) return Promise.resolve([...this.results.values()])
    this.checking ??= this.runHealthCheck().finally(() => {
      this.checking = undefined
    })
    return this.checking
  }

  // On quit, so no status CLI keeps running, and writing into its folder, after the app has gone.
  async stopHealthChecks(): Promise<void> {
    this.healthStop.abort(new Error(t('errors.quitting')))
    // The check's own caller reports how it ended.
    await this.checking?.catch(() => undefined)
  }

  private record(entry: AccountHealth, source: 'check' | 'signIn' = 'check'): void {
    const previous = this.results.get(entry.id)
    const again = signedInAgain(previous, entry)
    // Keeps the mark, and when it was first noticed.
    if (again && source === 'check' && this.deps.refusesSignIn?.(entry.id)) return
    this.results.set(entry.id, withSignedOutSince(previous, entry))
    this.recordedSinceCheck.add(entry.id)
    if (again) this.deps.signedInAgain?.(entry.id, source)
  }

  private async runHealthCheck(): Promise<AccountHealth[]> {
    this.recordedSinceCheck.clear()
    const pathValue = await this.deps.pathValue()
    const env = { ...process.env, PATH: pathValue }
    const signal = this.healthStop.signal
    const bins = new Map<AccountKind, Promise<CliCommand>>()
    const bin = (kind: AccountKind): Promise<CliCommand> => {
      const found = bins.get(kind) ?? requireBin(kind, pathValue)
      bins.set(kind, found)
      return found
    }
    const { aiAccounts, githubAccounts } = this.deps.store.read((state) => state)
    const checks = [
      ...aiAccounts.map((account) =>
        this.inspect(account.vendor, account.id, account.configDir, async () => {
          const who = await this.probe(
            {
              kind: account.vendor,
              bin: await bin(account.vendor),
              dir: account.configDir,
              env
            },
            signal
          )
          return who === null ? SIGNED_OUT : SIGNED_IN
        })
      ),
      ...githubAccounts.map((account) =>
        this.inspect('github', account.id, account.ghConfigDir, async () => {
          const status = await ghStatus(await bin('github'), account.ghConfigDir, env, signal)
          if (status?.ok) return SIGNED_IN
          return { ...SIGNED_OUT, detail: status?.error ?? null }
        })
      ),
      ...DEFAULT_LOGIN_VENDORS.map((vendor) =>
        this.inspect(vendor, defaultLimitId(vendor), null, async () => {
          if (vendor === 'codex') {
            const status = await codexStatus(await bin('codex'), null, platform, env, signal)
            return status.loggedIn ? SIGNED_IN : SIGNED_OUT
          }
          const status = await claudeStatus(await bin('claude'), null, env, signal)
          return status.loggedIn ? { ...SIGNED_IN, email: status.email } : SIGNED_OUT
        })
      )
    ]
    const health = await Promise.all(checks)
    if (signal.aborted) return health
    const ids = this.deps.store.read(
      (state) =>
        new Set([
          ...[...state.aiAccounts, ...state.githubAccounts].map(({ id }) => id),
          ...DEFAULT_LOGIN_VENDORS.map(defaultLimitId)
        ])
    )
    for (const entry of health) {
      if (!ids.has(entry.id) || this.recordedSinceCheck.has(entry.id)) continue
      this.record(entry)
    }
    this.publishHealth()
    return health.map((entry) => this.results.get(entry.id) ?? entry)
  }

  // A null dir is the default login, which has no folder of Moly's to look for.
  private async inspect(
    kind: AccountKind,
    id: string,
    dir: string | null,
    check: () => Promise<Check>
  ): Promise<AccountHealth> {
    const checkedAt = new Date().toISOString()
    try {
      if (dir !== null && !(await unlessCode('ENOENT', null, stat(dir)))?.isDirectory())
        return { kind, id, state: 'folder-missing', detail: dir, checkedAt }
      return { kind, id, ...(await check()), checkedAt }
    } catch (error) {
      return { kind, id, state: 'unknown', detail: messageOf(error), checkedAt }
    }
  }

  private publishHealth(): void {
    this.deps.emit({ type: 'accounts-health', health: [...this.results.values()] })
  }

  private target(
    kind: AccountKind,
    accountId: string | undefined
  ): { id: string; dir: string; isNew: boolean } {
    if (accountId === undefined) {
      const id = randomUUID()
      return { id, dir: accountDir(kind, id), isNew: true }
    }
    const dir = this.deps.store.read((state) => folderOf(state, kind, accountId))
    if (dir === undefined) throw new Error(t('errors.unknown.account', { id: accountId }))
    return { id: accountId, dir, isNew: false }
  }

  // Null when setup was cancelled before spawning.
  private async setUp(
    login: Login,
    kind: AccountKind,
    opts: { label?: string; accountId?: string }
  ): Promise<LoginTarget | null> {
    const pathValue = await this.deps.pathValue()
    if (login.abort.signal.aborted) return null
    const bin = await requireBin(kind, pathValue)
    if (login.abort.signal.aborted) return null
    const shellEnv = await this.deps.shellEnv()
    if (login.abort.signal.aborted) return null
    const target = this.target(kind, opts.accountId)
    if (login.abort.signal.aborted) return null
    await writePendingSignIn(pendingOf({ kind, ...target }, null))
    const made = await mkdir(target.dir, { recursive: true, mode: 0o700 })
    if (target.isNew) login.newFolder = target.dir
    if (login.abort.signal.aborted) return null
    // A folder created just now, new or deleted since, starts from the shared base.
    if (made !== undefined) {
      if (kind === 'claude') await provisionClaudeDir(target.dir)
      if (kind === 'codex') await provisionCodexDir(target.dir, undefined, { copyConfig: true })
    }
    if (login.abort.signal.aborted) return null
    return {
      kind,
      accountId: target.id,
      dir: target.dir,
      bin,
      env: { ...cleanAmbientEnv(shellEnv), PATH: pathValue },
      label: opts.label?.trim() || undefined,
      isNew: target.isNew
    }
  }

  private async finish(login: Login, target: LoginTarget): Promise<void> {
    const signal = login.abort.signal
    let timedOut = false
    let pageError: Error | null = null
    let exit: SignInExit | null = null
    let outcome: Outcome
    const interrupted = Promise.withResolvers<never>()
    const stop = (): void => {
      interrupted.reject(signal.reason)
      void login.run?.stop().catch(() => undefined)
    }
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      login.abort.abort()
    }, this.deps.timeoutMs ?? TIMEOUT_MS)
    const wait: Wait = async (work) => {
      const value = await Promise.race([work, interrupted.promise])
      signal.throwIfAborted()
      return value
    }
    try {
      signal.throwIfAborted()
      const run = (this.deps.startSignIn ?? startSignIn)(
        target.kind,
        target.bin,
        target.dir,
        target.env
      )
      login.run = run
      if (run.pid !== undefined) await writePendingSignIn(pendingOf(target, run.pid))
      this.waiting(login)
      let page: SignInPage | null = null
      try {
        page = await wait(run.page)
      } catch (error) {
        if (signal.aborted) throw error
        pageError = error instanceof Error ? error : new Error(messageOf(error))
        await wait(run.stop())
      }
      if (page) await this.showPage(login, page, wait)
      exit = await wait(run.exit)
      const verdict = signInVerdict({ aborted: login.cancelled, timedOut, pageError, exit })
      if (verdict.status === 'probe') {
        const probed = await this.probeUntilSignedIn(target, wait, signal)
        const who =
          probed.kind === 'grok'
            ? { ...probed, email: grokSignedInEmail(exit.tails.stdout) }
            : probed
        await wait(run.stop())
        const duplicate = await wait(this.findDuplicate(target, who))
        outcome = duplicate
          ? {
              status: 'failed',
              message: t('errors.accountAlreadyAdded', { login: duplicate.label }),
              existingAccountId: duplicate.id
            }
          : { status: 'done', message: this.register(target, who) }
      } else outcome = verdict
    } catch (error) {
      outcome = { status: 'failed', message: messageOf(error) }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    if (login.run) {
      try {
        await login.run.stop()
        exit = await login.run.exit
      } catch (error) {
        login.keepFolder = true
        if (login.accountId) this.unstopped.add(login.accountId)
        console.error('Stopping a sign-in failed', error)
      }
    }
    if (signal.aborted) {
      const verdict = signInVerdict({ aborted: login.cancelled, timedOut, pageError, exit })
      if (verdict.status !== 'probe') outcome = verdict
    }
    if (outcome.status === 'failed') {
      const detail = exit && failureDetail(exit.tails, login.submitted)
      if (detail) outcome.detail = detail
    }
    await this.conclude(login, outcome)
  }

  private waiting(login: Login, message?: string): void {
    if (login.abort.signal.aborted) return
    this.deps.emit({
      type: 'login-status',
      loginId: login.id,
      status: 'waiting',
      ...(login.page
        ? { prompt: { code: login.page.code, pasteCode: login.kind === 'claude' } }
        : {}),
      ...(message ? { message } : {})
    })
  }

  private async showPage(login: Login, page: SignInPage, wait: Wait): Promise<void> {
    login.page = page
    this.waiting(login)
    if (!page.code) return
    try {
      this.deps.copyText(page.code)
    } catch {
      this.waiting(login, t('errors.signInCopy'))
    }
    try {
      await wait(this.deps.openUrl(page.url))
    } catch (error) {
      if (login.abort.signal.aborted) throw error
      this.waiting(login, t('errors.signInBrowser'))
    }
  }

  private async probeUntilSignedIn(
    target: LoginTarget,
    wait: Wait,
    signal: AbortSignal
  ): Promise<Identity> {
    let probeError: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt)
        await wait(sleep(this.deps.probeRetryMs ?? PROBE_RETRY_MS, undefined, { signal }))
      try {
        const who = await wait(this.probe(target, signal))
        if (who) return who
        probeError = null
      } catch (error) {
        if (signal.aborted) throw error
        probeError = error
      }
    }
    throw probeError ?? new Error(t('errors.accountLoginEnded'))
  }

  private async conclude(login: Login, outcome: Outcome): Promise<void> {
    try {
      const stuck = login.keepFolder
        ? login.newFolder
        : await cleanUp(outcome.status === 'done' ? null : login.newFolder, login.kind)
      // The record lets the next launch remove a new folder the saved state does not name.
      const saved = outcome.status !== 'done' || (await this.stateSaved())
      if (!login.keepFolder && stuck === null && saved) await forgetSignIn()
      const reported: Outcome =
        outcome.status === 'cancelled' && stuck !== null
          ? { status: 'cancelled', message: t('accounts.folderLeftBehind'), detail: stuck }
          : outcome.status === 'failed' && stuck !== null
            ? {
                ...outcome,
                detail: [outcome.detail, `${t('accounts.folderLeftBehind')} ${stuck}`]
                  .filter(Boolean)
                  .join('\n')
              }
            : outcome
      this.deps.emit({ type: 'login-status', loginId: login.id, ...reported })
    } finally {
      this.release(login)
    }
  }

  // The store reports a failed write to the user itself.
  private async stateSaved(): Promise<boolean> {
    try {
      await this.deps.store.flush()
      return true
    } catch (error) {
      console.error('Saving a signed-in account failed', error)
      return false
    }
  }

  private release(login: Login): void {
    this.active = null
    login.submitted.length = 0
    login.done.resolve()
  }

  private async probe(
    target: Pick<LoginTarget, 'kind' | 'bin' | 'dir' | 'env'>,
    signal?: AbortSignal
  ): Promise<Identity | null> {
    switch (target.kind) {
      case 'claude': {
        const status = await claudeStatus(target.bin, target.dir, target.env, signal)
        return status.loggedIn ? { kind: 'claude', email: status.email } : null
      }
      case 'codex':
        return (await codexStatus(target.bin, target.dir, platform, target.env, signal)).loggedIn
          ? { kind: 'codex', email: null }
          : null
      case 'grok':
        return (await grokStatus(target.dir)).loggedIn ? { kind: 'grok', email: null } : null
      case 'github': {
        const status = await ghStatus(target.bin, target.dir, target.env, signal)
        return status?.ok ? { kind: 'github', login: status.login } : null
      }
    }
  }

  private async findDuplicate(
    target: LoginTarget,
    who: Identity
  ): Promise<{ id: string; label: string } | undefined> {
    if (who.kind === 'github' || !target.isNew) return undefined
    const vendor = who.kind
    const identity = await readAccountIdentity(vendor, target.dir)
    const candidate = { ...identity, email: identity.email ?? who.email }
    const accounts = this.deps.store.read((state) =>
      state.aiAccounts.filter((account) => account.vendor === vendor)
    )
    for (const account of accounts) {
      let other: AccountIdentity
      try {
        other = await readAccountIdentity(vendor, account.configDir)
      } catch {
        continue
      }
      if (sameAccount(vendor, candidate, { ...other, email: other.email ?? account.email }))
        return account
    }
    return undefined
  }

  private register(target: LoginTarget, who: Identity): string | undefined {
    const message =
      who.kind === 'github'
        ? this.registerGithub(target, who.login)
        : this.registerAi(target, who.kind, who.email)
    // record() tells only an account that was signed out; an existing AI account whose health was ok is told here.
    const toldByRecord = this.needsSignIn(target.accountId)
    this.record(
      {
        kind: target.kind,
        id: target.accountId,
        ...SIGNED_IN,
        checkedAt: new Date().toISOString()
      },
      'signIn'
    )
    if (who.kind !== 'github' && !target.isNew && !toldByRecord)
      this.deps.signedInAgain?.(target.accountId, 'signIn')
    this.publishHealth()
    return message
  }

  private registerGithub(target: LoginTarget, login: string): undefined {
    const taken = this.deps.store.read((state) =>
      state.githubAccounts.find(
        (account) => account.id !== target.accountId && sameText(account.login, login)
      )
    )
    if (taken) throw new Error(t('errors.accountAlreadyAdded', { login: taken.login }))
    this.deps.store.update((draft) => {
      if (target.isNew) {
        draft.githubAccounts.push({
          id: target.accountId,
          login,
          ghConfigDir: target.dir,
          createdAt: new Date().toISOString()
        })
        return
      }
      const existing = draft.githubAccounts.find((account) => account.id === target.accountId)
      if (!existing) throw new Error(t('errors.unknown.account', { id: target.accountId }))
      existing.login = login
    })
  }

  private registerAi(
    target: LoginTarget,
    vendor: Vendor,
    email: string | null
  ): string | undefined {
    const sameEmail = this.deps.store.read((state) =>
      email === null
        ? undefined
        : state.aiAccounts.find(
            (account) =>
              account.id !== target.accountId &&
              account.vendor === vendor &&
              account.email !== null &&
              sameText(account.email, email)
          )
    )
    this.deps.store.update((draft) => {
      if (target.isNew) {
        const label = target.label
          ? accountName(draft.aiAccounts, vendor, target.label)
          : defaultAccountName(draft.aiAccounts, vendor)
        draft.aiAccounts.push({
          id: target.accountId,
          vendor,
          label,
          nameVersion: 1,
          startWindow: startsWindow(vendor) && draft.settings.startWindowForNewAccounts,
          configDir: target.dir,
          email,
          createdAt: new Date().toISOString()
        })
        return
      }
      const existing = draft.aiAccounts.find((account) => account.id === target.accountId)
      if (!existing) throw new Error(t('errors.unknown.account', { id: target.accountId }))
      if (email) existing.email = email
    })
    return sameEmail ? t('accounts.sameEmail', { label: sameEmail.label }) : undefined
  }
}
