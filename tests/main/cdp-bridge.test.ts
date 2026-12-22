import type { NativeImage, WebContents } from 'electron'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { capturePreviewImage } from '../../src/main/preview/capture'
import { attachCdp, type CdpSession } from '../../src/main/preview/cdp/cdp-bridge'
import { CDP_ALLOWLIST, decideCommand } from '../../src/main/preview/cdp/command-policy'
import { CdpBusyError } from '../../src/main/preview/cdp/debugger-lease'
import {
  fakePreviewWebContents,
  type FakeDebugger,
  type FakePreviewWebContents
} from '../fixtures/fake-preview'

interface Harness {
  debuggerApi: FakeDebugger
  wc: FakePreviewWebContents
  hooks: {
    capture: Mock<(signal: AbortSignal) => Promise<NativeImage>>
    uiHasFocus: Mock<() => boolean>
    restoreUiFocus: Mock<() => void>
    onDownloadBlocked: Mock<(listener: (message: string) => void) => () => void>
  }
  image: { toPNG: Mock<() => Buffer>; toJPEG: Mock<() => Buffer> }
  messages: Record<string, unknown>[]
  onDetach: Mock<() => void>
  whenDetached(): Promise<void>
  attach(): CdpSession
  session: CdpSession
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string
  ): Promise<Record<string, unknown>>
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const sessions: CdpSession[] = []
afterEach(() => {
  for (const session of sessions.splice(0)) session.detach()
})
function setup(): Harness {
  const wc = fakePreviewWebContents()
  const debuggerApi = wc.debugger
  const image = { toPNG: vi.fn(() => Buffer.from('png')), toJPEG: vi.fn(() => Buffer.from('jpeg')) }
  const hooks = {
    capture: vi.fn(async () => image as unknown as NativeImage),
    uiHasFocus: vi.fn(() => true),
    restoreUiFocus: vi.fn(),
    onDownloadBlocked: vi.fn<(listener: (message: string) => void) => () => void>(() => vi.fn())
  }
  const messages: Record<string, unknown>[] = []
  const replies = new Map<number, (reply: Record<string, unknown>) => void>()
  let detached: (() => void) | undefined
  const onDetach = vi.fn(() => detached?.())
  const whenDetached = (): Promise<void> =>
    new Promise<void>((resolve) => {
      detached = resolve
    })
  const attach = (): CdpSession => {
    const session = attachCdp(
      wc as unknown as WebContents,
      (raw) => {
        const reply: Record<string, unknown> = JSON.parse(raw)
        messages.push(reply)
        if (typeof reply.id === 'number') {
          replies.get(reply.id)?.(reply)
          replies.delete(reply.id)
        }
      },
      onDetach,
      hooks
    )
    sessions.push(session)
    return session
  }
  const session = attach()
  let id = 0
  async function send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<Record<string, unknown>> {
    const requestId = ++id
    const reply = new Promise<Record<string, unknown>>((resolve) => replies.set(requestId, resolve))
    session.send(JSON.stringify({ id: requestId, method, params, sessionId }))
    return reply
  }
  return { wc, debuggerApi, hooks, image, messages, onDetach, whenDetached, attach, session, send }
}

describe('CDP bridge', () => {
  it('tells the driving agent a download was cancelled and stops listening on detach', () => {
    const s = setup()
    const [listener] = s.hooks.onDownloadBlocked.mock.calls[0]
    const unsubscribe = s.hooks.onDownloadBlocked.mock.results[0].value
    listener('a.zip is a download')
    expect(s.messages).toContainEqual({
      method: 'Log.entryAdded',
      params: {
        entry: {
          source: 'other',
          level: 'warning',
          text: 'a.zip is a download',
          timestamp: expect.any(Number)
        }
      },
      sessionId: 'moly-page'
    })
    s.session.detach()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('refuses credential-bearing CDP navigation', async () => {
    const s = setup()
    expect(
      await s.send('Page.navigate', { url: 'https://user:password@preview.test/' }, 'moly-page')
    ).toHaveProperty('error')
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
  })

  it('stops capture retries when detached', async () => {
    vi.useFakeTimers()
    try {
      const s = setup()
      const capturePage = vi.fn(async () => ({ isEmpty: () => true }) as NativeImage)
      s.hooks.capture.mockImplementation((signal) =>
        capturePreviewImage({ capturePage }, { signal })
      )
      const command = s.session.send(
        JSON.stringify({ id: 90, method: 'Page.captureScreenshot', sessionId: 'moly-page' })
      )
      await vi.advanceTimersByTimeAsync(0)
      expect(capturePage).toHaveBeenCalledTimes(1)
      s.session.detach()
      await vi.advanceTimersByTimeAsync(500)
      expect(capturePage).toHaveBeenCalledTimes(1)
      await command
      expect(vi.getTimerCount()).toBe(0)
      expect(s.messages).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns the pending command promise', async () => {
    const s = setup()
    await s.send('Target.getTargets')
    const pending = Promise.withResolvers<unknown>()
    s.debuggerApi.sendCommand.mockReturnValueOnce(pending.promise)
    const result = s.session.send(
      JSON.stringify({ id: 90, method: 'Runtime.evaluate', sessionId: 'moly-page' })
    )
    expect(result).toBeInstanceOf(Promise)
    let completed = false
    void result.then(() => {
      completed = true
    })
    await settle()
    expect(completed).toBe(false)
    pending.resolve({})
    await result
    expect(completed).toBe(true)
  })

  it('returns only the preview target and a Chrome version', async () => {
    const s = setup()
    expect(await s.send('Target.getTargets')).toMatchObject({
      result: { targetInfos: [{ targetId: 'page', url: 'https://preview.test' }] }
    })
    const version = await s.send('Browser.getVersion')
    expect(JSON.stringify(version)).not.toContain('Electron')
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'Target.attachToTarget',
      { targetId: 'foreign' },
      undefined,
      'Only your session preview is available'
    ],
    [
      'Runtime.evaluate',
      { targetId: 'foreign' },
      'moly-page',
      'Only your session preview is available'
    ],
    [
      'Target.attachToBrowserTarget',
      {},
      undefined,
      'The preview has one browser context; isolated contexts are not available'
    ],
    ['Runtime.evaluate', {}, 'unknown', 'Unknown session'],
    ['Network.getCookies', { browserContextId: 'other' }, 'moly-page', 'Unknown browser context'],
    [
      'Page.navigate',
      { url: 'file:///etc/passwd' },
      'moly-page',
      'Navigation to file:///etc/passwd is not allowed'
    ],
    ['Target.createTarget', {}, undefined, 'The preview has one page; navigate it instead'],
    ['Target.closeTarget', {}, undefined, 'The preview stays open; navigate it instead'],
    [
      'Target.createBrowserContext',
      {},
      undefined,
      'The preview has one browser context; isolated contexts are not available'
    ]
  ])('refuses %s before forwarding', async (method, params, sessionId, message) => {
    const s = setup()
    expect(await s.send(method, params, sessionId)).toMatchObject({ error: { message } })
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
  })

  it('refuses unlisted methods and page/child target access, while forwarding allowed methods', async () => {
    const s = setup()
    await s.send('Target.getTargets')
    s.debuggerApi.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'child' })
    for (const scope of ['moly-page', 'child']) {
      for (const method of [
        'Target.getTargets',
        'Target.attachToTarget',
        'Target.activateTarget',
        'SystemInfo.getInfo',
        'Storage.clearDataForOrigin',
        'Page.printToPDF'
      ]) {
        expect(await s.send(method, {}, scope)).toMatchObject({
          error: { message: `${method} is not available in the Moly preview` }
        })
      }
    }
    for (const method of ['Browser.close', 'Browser.setDownloadBehavior'])
      expect(await s.send(method)).toMatchObject({
        error: { message: `${method} is not available in the Moly preview` }
      })
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
    await s.send('Runtime.evaluate', { expression: '1' }, 'moly-page')
    expect(s.debuggerApi.sendCommand).toHaveBeenLastCalledWith(
      'Runtime.evaluate',
      { expression: '1' },
      undefined
    )
    await s.send('Target.setAutoAttach', {}, 'child')
    expect(s.debuggerApi.sendCommand).toHaveBeenLastCalledWith('Target.setAutoAttach', {}, 'child')
  })

  it('normalizes a second page attachment and scopes debugger events', async () => {
    const s = setup()
    await s.send('Target.attachToTarget', { targetId: 'page', flatten: false })
    expect(s.debuggerApi.sendCommand).toHaveBeenLastCalledWith(
      'Target.attachToTarget',
      { targetId: 'page', flatten: true },
      undefined
    )
    s.debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', {}, 'foreign')
    expect(s.messages).toHaveLength(1)
    s.debuggerApi.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'child' })
    s.debuggerApi.emit('message', {}, 'Runtime.consoleAPICalled', {}, 'child')
    expect(s.messages.at(-1)).toMatchObject({ sessionId: 'child' })
    s.debuggerApi.emit('message', {}, 'Target.detachedFromTarget', { sessionId: 'child' })
    expect(await s.send('Runtime.evaluate', {}, 'child')).toMatchObject({
      error: { message: 'Unknown session' }
    })
  })

  it('answers focus commands and restores UI focus only after a mouse press that took it', async () => {
    const s = setup()
    for (const scope of ['moly-page', undefined])
      expect(
        await s.send(scope ? 'Page.bringToFront' : 'Target.activateTarget', {}, scope)
      ).toMatchObject({ result: {} })
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed' }, 'moly-page')
    expect(s.hooks.restoreUiFocus).toHaveBeenCalledTimes(1)
    s.hooks.uiHasFocus.mockReturnValue(false)
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed' }, 'moly-page')
    s.hooks.uiHasFocus.mockReturnValue(true)
    s.wc.isFocused.mockReturnValue(false)
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed' }, 'moly-page')
    await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved' }, 'moly-page')
    expect(s.hooks.restoreUiFocus).toHaveBeenCalledTimes(1)
  })

  it('captures page PNG/JPEG through the hook and forwards clips, webp and children', async () => {
    const s = setup()
    expect(await s.send('Page.captureScreenshot', {}, 'moly-page')).toMatchObject({
      result: { data: Buffer.from('png').toString('base64') }
    })
    await s.send('Page.captureScreenshot', { format: 'jpeg', quality: 65 }, 'moly-page')
    expect(s.image.toJPEG).toHaveBeenLastCalledWith(65)
    await s.send('Page.captureScreenshot', { format: 'jpeg' }, 'moly-page')
    expect(s.image.toJPEG).toHaveBeenLastCalledWith(90)
    s.debuggerApi.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'child' })
    for (const [params, scope] of [
      [{ clip: {} }, 'moly-page'],
      [{ format: 'webp' }, 'moly-page'],
      [{}, 'child']
    ] as const)
      expect(await s.send('Page.captureScreenshot', params, scope)).toMatchObject({
        result: { forwarded: true }
      })
    expect(s.hooks.capture).toHaveBeenCalledTimes(3)
  })

  it('holds an exclusive lease and releases it on detach exactly once', async () => {
    const s = setup()
    expect(s.attach).toThrow(CdpBusyError)
    await s.send('Target.getTargets')
    s.debuggerApi.emit('detach', {}, 'replaced_with_devtools')
    s.debuggerApi.emit('detach', {}, 'again')
    expect(s.onDetach).toHaveBeenCalledExactlyOnceWith('replaced_with_devtools')
    expect(s.debuggerApi.listenerCount('message')).toBe(0)
    expect(s.wc.listenerCount('destroyed')).toBe(0)
    expect(() => s.attach()).not.toThrow()
  })

  it('reports a destroyed preview once without throwing from send', () => {
    for (const eventFirst of [true, false]) {
      const s = setup()
      s.wc.isDestroyed.mockReturnValue(true)
      if (eventFirst) s.wc.emit('destroyed')
      expect(() => s.session.send('{}')).not.toThrow()
      expect(s.onDetach).toHaveBeenCalledExactlyOnceWith('preview closed')
      s.wc.emit('destroyed')
      expect(s.onDetach).toHaveBeenCalledTimes(1)
    }
  })

  it('releases on explicit detach and suppresses pending replies', async () => {
    const s = setup()
    s.session.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }))
    s.session.detach()
    await settle()
    expect(s.messages).toEqual([])
    expect(s.debuggerApi.listenerCount('detach')).toBe(0)
    expect(() => s.attach()).not.toThrow()
  })

  it('releases the lease when target initialization fails', async () => {
    const s = setup()
    s.session.detach()
    s.debuggerApi.sendCommand.mockResolvedValue({ targetInfo: {} })
    const detached = s.whenDetached()
    s.attach()
    await detached
    expect(s.onDetach).toHaveBeenCalledWith('debugger reported no page target')
    expect(() => s.attach()).not.toThrow()
  })
})

describe('CDP failure boundaries', () => {
  it('maps attach failures to a readable error without leaking the lease', () => {
    const s = setup()
    s.session.detach()
    s.debuggerApi.attach.mockImplementationOnce(() => {
      throw new Error('attach failed')
    })
    expect(s.attach).toThrow(
      'DevTools is open on this preview; close it so agents can use the preview'
    )
    expect(() => s.attach()).not.toThrow()
  })

  it('does not take an existing debugger connection', () => {
    const s = setup()
    s.session.detach()
    s.debuggerApi.attach()
    expect(s.attach).toThrow(
      'DevTools is open on this preview; close it so agents can use the preview'
    )
    s.debuggerApi.detach()
    expect(() => s.attach()).not.toThrow()
  })

  it('waits for target initialization and suppresses in-flight replies after a real detach', async () => {
    const s = setup()
    let resolveTarget: (value: unknown) => void = () => {
      throw new Error('not initialized')
    }
    const target = new Promise<unknown>((resolve) => {
      resolveTarget = resolve
    })
    s.debuggerApi.sendCommand.mockReturnValueOnce(target)
    s.session.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', sessionId: 'moly-page' }))
    await Promise.resolve()
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
    s.debuggerApi.emit('detach', {}, 'target_closed')
    resolveTarget({ targetInfo: { targetId: 'page' } })
    await settle()
    expect(s.messages).toEqual([])
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
  })

  it('suppresses a forwarded reply that resolves after detach', async () => {
    const s = setup()
    await s.send('Target.getTargets')
    let resolveReply: (value: unknown) => void = () => {
      throw new Error('not initialized')
    }
    const deferred = new Promise<unknown>((resolve) => {
      resolveReply = resolve
    })
    s.debuggerApi.sendCommand.mockReturnValueOnce(deferred)
    s.session.send(JSON.stringify({ id: 99, method: 'Runtime.evaluate', sessionId: 'moly-page' }))
    await settle()
    expect(s.debuggerApi.sendCommand).toHaveBeenLastCalledWith('Runtime.evaluate', {}, undefined)
    const messageCount = s.messages.length
    s.session.detach()
    resolveReply({ result: {} })
    await settle()
    expect(s.messages).toHaveLength(messageCount)
  })

  it('reports debugger and capture failures as protocol errors', async () => {
    const s = setup()
    await s.send('Target.getTargets')
    s.debuggerApi.sendCommand.mockRejectedValueOnce(new Error('Command failed'))
    expect(await s.send('Runtime.evaluate', {}, 'moly-page')).toMatchObject({
      error: { message: 'Command failed' }
    })
    s.hooks.capture.mockRejectedValueOnce(new Error('Capture failed'))
    expect(await s.send('Page.captureScreenshot', {}, 'moly-page')).toMatchObject({
      error: { message: 'Capture failed' }
    })
  })

  it('rejects a synthetic tab attachment before forwarding', async () => {
    const s = setup()
    expect(await s.send('Target.attachToTarget', { targetId: 'tab-page' })).toMatchObject({
      error: { message: 'Only your session preview is available' }
    })
    expect(s.debuggerApi.sendCommand).toHaveBeenCalledTimes(1)
  })

  it('allows explicit methods only on page and child sessions', () => {
    for (const [domain, methods] of Object.entries(CDP_ALLOWLIST)) {
      expect(methods).not.toContain('*')
      for (const name of methods) {
        const method = `${domain}.${name}`
        for (const scope of ['browser', 'tab', 'page', 'child'] as const) {
          const result = decideCommand(
            method,
            { url: 'https://preview.test' },
            { scope, targetId: 'page', browserContextId: 'space', chromeVersion: '145' }
          )
          expect(result.kind).toBe(
            scope === 'page' || scope === 'child'
              ? 'forward'
              : scope === 'tab' && method === 'Runtime.runIfWaitingForDebugger'
                ? 'shim'
                : 'refuse'
          )
        }
      }
    }
  })
})
