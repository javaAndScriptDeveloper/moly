import { randomUUID } from 'node:crypto'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import {
  HIGGSFIELD_URL,
  allowedHiggsfieldTool,
  spaceHiggsfieldAccount,
  type HiggsfieldStatus
} from '../../shared/higgsfield'
import { clearAccountAssignments } from '../../shared/overrides'
import type { HiggsfieldAccount } from '../../shared/types'
import { t } from '../../renderer/src/strings/t'
import {
  readSecret,
  writeSecret,
  deleteSecret,
  secretRefusal,
  type SecretStore
} from '../secrets/owned'
import type { StateStore } from '../store'
import { HiggsfieldError, HiggsfieldHttpError } from './errors'
import { shouldRefresh } from './oauth'
import { enrichHiggsfieldResult } from './results'
import { discover, jsonRequest, signIn, tokens, type Credentials } from './sign-in'
import { remoteClient, type HiggsfieldRemote } from './remote'

const fields = ['clientId', 'accessToken', 'refreshToken', 'expiresAt'] as const
const service = (id: string): string => `molylab:higgsfield:${id}`

export function connectionLabel(email: string | null, taken: readonly string[]): string {
  if (email) return email
  const vendor = t('higgsfield.title')
  for (let n = 1; ; n++) {
    const label = n === 1 ? vendor : t('accounts.defaultLabel', { vendor, n })
    if (!taken.includes(label)) return label
  }
}

type PendingSignIn = {
  controller: AbortController
  promise: Promise<void>
  reason?: 'cancelled' | 'timedOut'
}

// Queues, tool lists and failures are keyed by connection, so spaces sharing one share them.
export class HiggsfieldConnections {
  private readonly secrets: SecretStore
  private readonly fetchImpl: typeof fetch
  private readonly remote: HiggsfieldRemote
  private readonly unreachable = new Set<string>()
  private readonly toolCache = new Map<string, Tool[]>()
  private readonly pending = new Map<string, PendingSignIn>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly calls = new Set<AbortController>()
  private readonly now: () => number
  private closed = false

  constructor(
    private readonly deps: {
      store: Pick<StateStore, 'get' | 'update'>
      openBrowser: (url: string) => Promise<unknown>
      secrets?: SecretStore
      fetchImpl?: typeof fetch
      remote?: HiggsfieldRemote
      now?: () => number
      changed?: () => void
    }
  ) {
    this.secrets = deps.secrets ?? {
      read: readSecret,
      write: writeSecret,
      remove: deleteSecret,
      refusal: secretRefusal
    }
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.remote = deps.remote ?? remoteClient(this.fetchImpl)
    this.now = deps.now ?? Date.now
  }

  private find(id: string): HiggsfieldAccount | undefined {
    return this.deps.store.get().higgsfieldAccounts.find((account) => account.id === id)
  }

  private account(id: string): HiggsfieldAccount {
    const account = this.find(id)
    if (!account) throw new Error(t('higgsfield.unknown'))
    return account
  }

  status(id: string): HiggsfieldStatus {
    if (this.account(id).signedOut) return 'signedOut'
    return this.unreachable.has(id) ? 'unreachable' : 'connected'
  }

  add(): Promise<void> {
    return this.signIn(randomUUID())
  }

  async signInAgain(id: string): Promise<void> {
    this.account(id)
    await this.signIn(id)
  }

  private signIn(id: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error(t('higgsfield.unreachableError')))
    const existing = this.pending.values().next().value
    if (existing) return existing.promise
    const controller = new AbortController()
    const pending: PendingSignIn = { controller, promise: Promise.resolve() }
    this.pending.set(id, pending)
    const timer = setTimeout(() => {
      pending.reason = 'timedOut'
      controller.abort()
    }, 300_000)
    pending.promise = (async () => {
      try {
        const { credentials, email } = await signIn(
          this.fetchImpl,
          this.deps.openBrowser,
          controller.signal,
          this.now
        )
        controller.signal.throwIfAborted()
        const targetId =
          (!this.find(id) && email
            ? this.deps.store.get().higgsfieldAccounts.find((account) => account.label === email)
                ?.id
            : undefined) ?? id
        await this.serial(targetId, async () => {
          controller.signal.throwIfAborted()
          await this.save(targetId, credentials)
          this.toolCache.delete(targetId)
          this.unreachable.delete(targetId)
          this.deps.store.update((state) => {
            const account = state.higgsfieldAccounts.find((account) => account.id === targetId)
            if (account) {
              account.signedOut = false
              if (email) account.label = email
            } else
              state.higgsfieldAccounts.push({
                id: targetId,
                label: connectionLabel(
                  email,
                  state.higgsfieldAccounts.map(({ label }) => label)
                ),
                signedOut: false,
                createdAt: new Date(this.now()).toISOString()
              })
          })
          this.deps.changed?.()
        })
      } catch (error) {
        if (error instanceof HiggsfieldError) throw error
        if (pending.reason) throw new HiggsfieldError(`higgsfield.${pending.reason}`)
        throw new HiggsfieldError('higgsfield.signInFailed')
      } finally {
        clearTimeout(timer)
        this.pending.delete(id)
      }
    })()
    return pending.promise
  }

  cancel(): void {
    for (const id of this.pending.keys()) this.cancelSignIn(id)
  }

  private cancelSignIn(id: string): void {
    const pending = this.pending.get(id)
    if (pending) {
      pending.reason = 'cancelled'
      pending.controller.abort()
    }
  }

  async remove(id: string): Promise<void> {
    this.account(id)
    this.cancelSignIn(id)
    await this.pending.get(id)?.promise.catch(() => {})
    await this.serial(id, async () => {
      const removed = await Promise.allSettled(
        fields.map((field) => this.secrets.remove(service(id), field))
      )
      this.toolCache.delete(id)
      this.unreachable.delete(id)
      if (removed.some((result) => result.status === 'rejected'))
        throw new HiggsfieldError('higgsfield.disconnectFailed')
      this.deps.store.update((state) => {
        state.higgsfieldAccounts = state.higgsfieldAccounts.filter((account) => account.id !== id)
        clearAccountAssignments(state, id)
      })
    })
    this.deps.changed?.()
  }

  private signedOut(id: string): void {
    this.deps.store.update((state) => {
      const account = state.higgsfieldAccounts.find((account) => account.id === id)
      if (account) account.signedOut = true
    })
    this.unreachable.delete(id)
    this.deps.changed?.()
  }

  private async save(id: string, credentials: Credentials, signingIn = true): Promise<void> {
    // Preflight every item before replacing any part of a rotating credential.
    for (const field of fields) {
      const refusal = this.secrets.refusal(service(id), field, String(credentials[field]))
      if (refusal) throw new HiggsfieldError(refusal)
    }
    try {
      for (const field of fields)
        await this.secrets.write(service(id), field, String(credentials[field]))
    } catch {
      if (!signingIn) throw new HiggsfieldError('higgsfield.storageFailed')
      const removed = await Promise.allSettled(
        fields.map((field) => this.secrets.remove(service(id), field))
      )
      if (this.find(id)) this.signedOut(id)
      if (removed.some((result) => result.status === 'rejected'))
        throw new HiggsfieldError('higgsfield.disconnectFailed')
      throw new HiggsfieldError('higgsfield.storageFailed')
    }
  }

  private async read(id: string): Promise<Credentials> {
    const [clientId, accessToken, refreshToken, expiry] = await Promise.all(
      fields.map((field) => this.secrets.read(service(id), field))
    )
    if (!clientId || !accessToken || !refreshToken || !expiry || !Number.isFinite(Number(expiry))) {
      this.signedOut(id)
      throw new HiggsfieldError('higgsfield.signedOutError')
    }
    return { clientId, accessToken, refreshToken, expiresAt: Number(expiry) }
  }

  private serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve()).catch(() => {}).then(run)
    this.queues.set(id, result)
    void result
      .finally(() => {
        if (this.queues.get(id) === result) this.queues.delete(id)
      })
      .catch(() => {})
    return result
  }

  private async refresh(
    id: string,
    credentials: Credentials,
    signal: AbortSignal
  ): Promise<Credentials> {
    const metadata = await discover(this.fetchImpl, signal)
    let value: unknown
    try {
      value = await jsonRequest(
        this.fetchImpl,
        metadata.token_endpoint,
        signal,
        new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: credentials.clientId,
          refresh_token: credentials.refreshToken,
          resource: HIGGSFIELD_URL
        })
      )
    } catch (error) {
      if (error instanceof HiggsfieldHttpError && (error.status === 400 || error.status === 401)) {
        this.signedOut(id)
        throw new HiggsfieldError('higgsfield.signedOutError')
      }
      throw error
    }
    const fresh = tokens(value, credentials.clientId, this.now(), credentials.refreshToken)
    await this.save(id, fresh, false)
    return fresh
  }

  private async withToken<T>(
    id: string,
    run: (token: string, signal: AbortSignal) => Promise<T>,
    timeout = 40_000,
    requestSignal?: AbortSignal
  ): Promise<T> {
    if (this.closed) throw new HiggsfieldError('higgsfield.unreachableError')
    if (this.find(id)?.signedOut) throw new HiggsfieldError('higgsfield.signedOutError')
    const controller = new AbortController()
    const signal = requestSignal
      ? AbortSignal.any([controller.signal, requestSignal])
      : controller.signal
    this.calls.add(controller)
    const timer = setTimeout(() => controller.abort(), timeout)
    const credentialsForCall = async (rejectedToken?: string): Promise<Credentials> => {
      signal.throwIfAborted()
      if (this.find(id)?.signedOut !== false) throw new HiggsfieldError('higgsfield.signedOutError')
      const credentials = await this.read(id)
      if (
        rejectedToken
          ? credentials.accessToken === rejectedToken
          : shouldRefresh(credentials.expiresAt, this.now())
      )
        return this.refresh(id, credentials, signal)
      return credentials
    }
    try {
      let credentials = await this.serial(id, () => credentialsForCall())
      signal.throwIfAborted()
      let result: T
      try {
        result = await run(credentials.accessToken, signal)
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 401)
          throw error
        credentials = await this.serial(id, () => credentialsForCall(credentials.accessToken))
        signal.throwIfAborted()
        result = await run(credentials.accessToken, signal)
      }
      this.unreachable.delete(id)
      return result
    } catch {
      const account = this.find(id)
      if (!account) throw new HiggsfieldError('higgsfield.notConnected')
      if (account.signedOut) throw new HiggsfieldError('higgsfield.signedOutError')
      this.unreachable.add(id)
      throw new HiggsfieldError('higgsfield.unreachableError')
    } finally {
      clearTimeout(timer)
      this.calls.delete(controller)
    }
  }

  async list(spaceId: string): Promise<Tool[]> {
    const account = spaceHiggsfieldAccount(this.deps.store.get(), spaceId)
    if (!account || account.signedOut) return []
    const cached = this.toolCache.get(account.id)
    if (cached) return cached
    try {
      const tools = await this.withToken(
        account.id,
        async (token, signal) =>
          (await this.remote.list(token, signal)).filter((tool) =>
            allowedHiggsfieldTool(tool.name)
          ),
        10_000
      )
      if (this.find(account.id)) this.toolCache.set(account.id, tools)
      return tools
    } catch {
      // Unrelated Moly tools must stay available when the remote listing fails.
      return []
    }
  }

  async call(
    spaceId: string,
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<CallToolResult> {
    const account = spaceHiggsfieldAccount(this.deps.store.get(), spaceId)
    if (!account) throw new HiggsfieldError('higgsfield.notConnected')
    const result = await this.withToken(
      account.id,
      (token, signal) => this.remote.call(token, name, input, signal),
      40_000,
      signal
    )
    return enrichHiggsfieldResult(
      name,
      result,
      this.fetchImpl,
      signal ?? new AbortController().signal
    )
  }

  async dispose(): Promise<void> {
    this.closed = true
    this.cancel()
    for (const controller of this.calls) controller.abort()
    await Promise.allSettled([...this.pending.values()].map(({ promise }) => promise))
    await Promise.allSettled(this.queues.values())
  }
}
