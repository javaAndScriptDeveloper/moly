import { createServer } from 'node:http'
import { z } from 'zod'
import { HIGGSFIELD_URL } from '../../shared/higgsfield'
import { t } from '../../renderer/src/strings/t'
import { HiggsfieldError, HiggsfieldHttpError } from './errors'
import { authorizeUrl, createProof, HIGGSFIELD_SCOPE, matchesState } from './oauth'

const endpoint = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  })
const metadataSchema = z.object({
  authorization_endpoint: endpoint,
  token_endpoint: endpoint,
  registration_endpoint: endpoint,
  code_challenge_methods_supported: z
    .array(z.string())
    .refine((methods) => methods.includes('S256'))
})
export type Metadata = z.infer<typeof metadataSchema>
export interface Credentials {
  clientId: string
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export async function jsonRequest(
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal,
  body?: URLSearchParams | object
): Promise<unknown> {
  const response = await fetchImpl(url, {
    signal,
    redirect: 'error',
    ...(body
      ? {
          method: 'POST',
          headers: {
            'Content-Type':
              body instanceof URLSearchParams
                ? 'application/x-www-form-urlencoded'
                : 'application/json'
          },
          body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body)
        }
      : {})
  })
  if (!response.ok) throw new HiggsfieldHttpError(response.status)
  return response.json()
}

export async function discover(fetchImpl: typeof fetch, signal: AbortSignal): Promise<Metadata> {
  const response = await fetchImpl(HIGGSFIELD_URL, { signal, redirect: 'error' })
  const challenge = response.headers.get('www-authenticate') ?? ''
  await response.body?.cancel()
  const resourceUrl = endpoint.parse(/resource_metadata="([^"]+)"/i.exec(challenge)?.[1])
  const resource = z
    .object({
      resource: z.literal(HIGGSFIELD_URL),
      authorization_servers: z.array(endpoint).min(1)
    })
    .parse(await jsonRequest(fetchImpl, resourceUrl, signal))
  const issuer = new URL(resource.authorization_servers[0])
  const metadataUrl = `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname === '/' ? '' : issuer.pathname}`
  return metadataSchema.parse(await jsonRequest(fetchImpl, metadataUrl, signal))
}

// The signature is not checked: the claim only labels the connection and is never trusted.
export function idTokenEmail(response: unknown): string | null {
  const token = z.object({ id_token: z.string() }).safeParse(response)
  const payload = token.success ? token.data.id_token.split('.')[1] : undefined
  if (!payload) return null
  try {
    const claims = z
      .object({ email: z.string().trim().min(1).max(254) })
      .safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
    return claims.success ? claims.data.email : null
  } catch {
    return null
  }
}

export function tokens(
  value: unknown,
  clientId: string,
  now: number,
  previousRefresh?: string
): Credentials {
  const token = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive().finite().optional(),
      token_type: z.string().refine((v) => v.toLowerCase() === 'bearer')
    })
    .parse(value)
  const refreshToken = token.refresh_token ?? previousRefresh
  if (!refreshToken) throw new HiggsfieldError('higgsfield.signInFailed')
  return {
    clientId,
    accessToken: token.access_token,
    refreshToken,
    expiresAt:
      token.expires_in === undefined ? Number.MAX_SAFE_INTEGER : now + token.expires_in * 1000
  }
}

export async function signIn(
  fetchImpl: typeof fetch,
  openBrowser: (url: string) => Promise<unknown>,
  signal: AbortSignal,
  now: () => number
): Promise<{ credentials: Credentials; email: string | null }> {
  const proof = createProof()
  let accept: (code: string) => void = () => {}
  let refuse: (error: Error) => void = () => {}
  const callback = new Promise<string>((resolve, reject) => {
    accept = resolve
    refuse = reject
  })
  // Discovery or browser opening can fail before the callback is awaited.
  void callback.catch(() => {})
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    if (!matchesState(proof.state, url.searchParams.get('state') ?? '')) {
      res.statusCode = 400
      res.end(t('higgsfield.callbackFailed'))
      return
    }
    const code = url.searchParams.get('code')
    if (!code || url.searchParams.has('error')) {
      res.statusCode = 400
      res.end(t('higgsfield.callbackFailed'))
      refuse(new HiggsfieldError('higgsfield.signInFailed'))
    } else {
      res.end(t('higgsfield.returnToApp'))
      accept(code)
    }
  })
  const aborted = (): void =>
    refuse(
      signal.reason instanceof Error
        ? signal.reason
        : new HiggsfieldError('higgsfield.signInFailed')
    )
  signal.addEventListener('abort', aborted, { once: true })
  try {
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new HiggsfieldError('higgsfield.signInFailed')
    const redirect = `http://127.0.0.1:${address.port}/callback`
    const metadata = await discover(fetchImpl, signal)
    const client = z.object({ client_id: z.string().min(1) }).parse(
      await jsonRequest(fetchImpl, metadata.registration_endpoint, signal, {
        client_name: 'Moly',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: HIGGSFIELD_SCOPE
      })
    )
    await Promise.race([
      openBrowser(authorizeUrl(metadata.authorization_endpoint, client.client_id, redirect, proof)),
      callback.then(() => {})
    ])
    const code = await callback
    signal.throwIfAborted()
    const value = await jsonRequest(
      fetchImpl,
      metadata.token_endpoint,
      signal,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        code_verifier: proof.verifier,
        redirect_uri: redirect,
        resource: HIGGSFIELD_URL
      })
    )
    return { credentials: tokens(value, client.client_id, now()), email: idTokenEmail(value) }
  } finally {
    signal.removeEventListener('abort', aborted)
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
