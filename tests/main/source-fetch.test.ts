import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOURCE_FETCH, createSourceFetch } from '../../src/main/preview/source-fetch'

const MIB = 1024 * 1024

type Fetch = typeof fetch

function serving(body: (url: string) => string): ReturnType<typeof vi.fn<Fetch>> {
  return vi.fn<Fetch>(async (input) => new Response(body(String(input))))
}

// Answers like a dev server: an ETag per body and 304 for a request that already has it.
function revalidating(body: (url: string) => string): ReturnType<typeof vi.fn<Fetch>> {
  return vi.fn<Fetch>(async (input, init) => {
    const text = body(String(input))
    const etag = `"${text.length}-${text.slice(0, 8)}"`
    const known = new Headers(init?.headers).get('if-none-match')
    if (known === etag) return new Response(null, { status: 304, headers: { etag } })
    return new Response(text, { headers: { etag } })
  })
}

function deferred(): { fetch: ReturnType<typeof vi.fn<Fetch>>; answer(url: string): void } {
  const waiting = new Map<string, (response: Response) => void>()
  return {
    fetch: vi.fn<Fetch>(
      (input) => new Promise<Response>((resolve) => waiting.set(String(input), resolve))
    ),
    answer: (url) => waiting.get(url)?.(new Response(url))
  }
}

describe('source-fetch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('refuses another origin before the cache and the network', async () => {
    const fetchImpl = serving((url) => url)
    const sources = createSourceFetch(() => 'http://127.0.0.1:5173', fetchImpl)
    await expect(sources.fetchText('http://evil.test/src/a.js')).rejects.toThrow(
      "Moly reads sources only from the preview's own origin"
    )
    await expect(sources.fetchText('file:///etc/hosts')).rejects.toThrow(
      "Moly reads sources only from the preview's own origin"
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await sources.fetchText('http://127.0.0.1:5173/src/a.js')).toBe(
      'http://127.0.0.1:5173/src/a.js'
    )
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:5173/src/a.js',
      expect.objectContaining({ redirect: 'error' })
    )
    let origin: string | null = 'http://127.0.0.1:9999'
    const moved = createSourceFetch(() => origin, fetchImpl)
    origin = null
    await expect(moved.fetchText('http://127.0.0.1:5173/src/a.js')).rejects.toThrow(
      'Open a page in the preview first'
    )
  })

  it('rejects a body over 8 MiB and an error status', async () => {
    const big = createSourceFetch(
      () => 'http://h',
      serving(() => 'x'.repeat(SOURCE_FETCH.maxBytes + 1))
    )
    await expect(big.fetchText('http://h/big.js')).rejects.toThrow(
      'http://h/big.js is larger than 8 MiB'
    )
    const missing = createSourceFetch(
      () => 'http://h',
      vi.fn<Fetch>(async () => new Response('gone', { status: 404 }))
    )
    await expect(missing.fetchText('http://h/a.js')).rejects.toThrow('http://h/a.js answered 404')
    const stopped = createSourceFetch(
      () => 'http://h',
      vi.fn<Fetch>(async () => {
        throw new TypeError('fetch failed')
      })
    )
    await expect(stopped.fetchText('http://h/a.js')).rejects.toThrow(
      'http://h/a.js could not be reached'
    )
  })

  it('gives up after 5 s without an answer', async () => {
    vi.useFakeTimers()
    const hung = createSourceFetch(
      () => 'http://h',
      vi.fn<Fetch>(() => new Promise<Response>(() => {}))
    )
    const pending = hung.fetchText('http://h/slow.js')
    const outcome = expect(pending).rejects.toThrow('http://h/slow.js did not answer within 5 s')
    await vi.advanceTimersByTimeAsync(SOURCE_FETCH.timeoutMs)
    await outcome
  })

  it('runs at most four fetches at once', async () => {
    const network = deferred()
    const sources = createSourceFetch(() => 'http://h', network.fetch)
    const urls = [1, 2, 3, 4, 5].map((n) => `http://h/${n}.js`)
    const texts = urls.map((url) => sources.fetchText(url))
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(4))
    network.answer(urls[0])
    expect(await texts[0]).toBe(urls[0])
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(5))
    for (const url of urls.slice(1)) network.answer(url)
    expect(await Promise.all(texts)).toEqual(urls)
  })

  it('caches by URL within 32 MiB and clears', async () => {
    const fetchImpl = revalidating(() => 'x'.repeat(8 * MIB))
    const sources = createSourceFetch(() => 'http://h', fetchImpl)
    const urls = [1, 2, 3, 4, 5].map((n) => `http://h/${n}.js`)
    const downloads = async (): Promise<number> => {
      const responses = await Promise.all(fetchImpl.mock.results.map((result) => result.value))
      return responses.filter((response) => response.status === 200).length
    }
    for (const url of urls) await sources.fetchText(url)
    expect(await downloads()).toBe(5)
    await sources.fetchText(urls[4])
    await sources.fetchText(urls[1])
    expect(await downloads()).toBe(5)
    await sources.fetchText(urls[0])
    expect(await downloads()).toBe(6)
    sources.clear()
    await sources.fetchText(urls[4])
    expect(await downloads()).toBe(7)
  })

  it('reuses a cached text only while the server confirms it', async () => {
    let text = 'before hot reload'
    const fetchImpl = revalidating(() => text)
    const sources = createSourceFetch(() => 'http://h', fetchImpl)
    expect(await sources.fetchText('http://h/App.tsx')).toBe('before hot reload')
    expect(await sources.fetchText('http://h/App.tsx')).toBe('before hot reload')
    text = 'after hot reload!'
    expect(await sources.fetchText('http://h/App.tsx')).toBe('after hot reload!')
  })

  it('downloads again when the server gives no ETag', async () => {
    let text = 'one'
    const fetchImpl = serving(() => text)
    const sources = createSourceFetch(() => 'http://h', fetchImpl)
    await sources.fetchText('http://h/a.js')
    text = 'two'
    expect(await sources.fetchText('http://h/a.js')).toBe('two')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('shares one download between concurrent requests for a URL', async () => {
    const network = deferred()
    const sources = createSourceFetch(() => 'http://h', network.fetch)
    const twice = [sources.fetchText('http://h/a.js'), sources.fetchText('http://h/a.js')]
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(1))
    network.answer('http://h/a.js')
    expect(await Promise.all(twice)).toEqual(['http://h/a.js', 'http://h/a.js'])
    expect(network.fetch).toHaveBeenCalledTimes(1)
  })

  it('clear aborts running downloads, rejects queued ones, and nothing older reaches the cache', async () => {
    const network = deferred()
    const sources = createSourceFetch(() => 'http://h', network.fetch)
    const urls = [1, 2, 3, 4, 5].map((n) => `http://h/${n}.js`)
    const texts = urls.map((url) => sources.fetchText(url))
    const outcomes = texts.map((text) =>
      expect(text).rejects.toThrow('The page reloaded before its source was found')
    )
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(4))

    sources.clear()
    await Promise.all(outcomes)
    for (const [, init] of network.fetch.mock.calls) expect(init?.signal?.aborted).toBe(true)
    network.answer(urls[0])
    expect(network.fetch).toHaveBeenCalledTimes(4)

    const again = sources.fetchText(urls[0])
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(5))
    network.answer(urls[0])
    expect(await again).toBe(urls[0])
  })

  it('checks the origin again once a queued request gets a slot', async () => {
    const network = deferred()
    let origin = 'http://h'
    const sources = createSourceFetch(() => origin, network.fetch)
    const urls = [1, 2, 3, 4, 5].map((n) => `http://h/${n}.js`)
    const texts = urls.map((url) => sources.fetchText(url))
    await vi.waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(4))
    origin = 'http://other'
    network.answer(urls[0])
    await expect(texts[4]).rejects.toThrow(
      "Moly reads sources only from the preview's own origin"
    )
    expect(network.fetch).toHaveBeenCalledTimes(4)
    for (const url of urls.slice(1, 4)) network.answer(url)
    await Promise.all(texts.slice(0, 4))
  })
})
