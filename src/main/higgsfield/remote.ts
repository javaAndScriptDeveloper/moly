import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { HiggsfieldError } from './errors'
import { HIGGSFIELD_URL } from '../../shared/higgsfield'

export interface HiggsfieldRemote {
  list(token: string, signal: AbortSignal): Promise<Tool[]>
  call(
    token: string,
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<CallToolResult>
}

export function remoteClient(fetchImpl: typeof fetch): HiggsfieldRemote {
  const withClient = async <T>(
    token: string,
    signal: AbortSignal,
    run: (client: Client) => Promise<T>
  ): Promise<T> => {
    const client = new Client({ name: 'Moly', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(HIGGSFIELD_URL), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (url, init) =>
        fetchImpl(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])])
        })
    })
    try {
      await client.connect(transport)
      return await run(client)
    } finally {
      for (const close of [
        () => transport.terminateSession(),
        () => client.close(),
        () => transport.close()
      ]) {
        try {
          await close()
        } catch {
          // Cleanup must preserve the request failure, including a 401 used for token refresh.
        }
      }
    }
  }
  return {
    list: (token, signal) =>
      withClient(token, signal, async (client) => {
        const tools: Tool[] = []
        let cursor: string | undefined
        const seen = new Set<string>()
        do {
          const page = await client.listTools({ cursor }, { signal })
          tools.push(...page.tools)
          cursor = page.nextCursor
          if (cursor && seen.has(cursor)) throw new HiggsfieldError('higgsfield.unreachableError')
          if (cursor) seen.add(cursor)
        } while (cursor)
        return tools
      }),
    call: (token, name, input, signal) =>
      withClient(
        token,
        signal,
        async (client) =>
          (await client.callTool({ name, arguments: input }, undefined, {
            signal
          })) as CallToolResult
      )
  }
}
