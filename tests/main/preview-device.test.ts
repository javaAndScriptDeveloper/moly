import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shell } from 'electron'
import { fitDevice } from '../../src/main/preview/device'
import { parsePayload } from '../../src/main/ipc-payload'
import type { BrowserWindow, WebContentsView } from 'electron'
import type { Mock } from 'vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StateStore } from '../../src/main/store'
import { sessionOf, taskOf } from '../fixtures/session'
import { PreviewManager } from '../../src/main/preview/preview-manager'
import { appendStartLog } from '../../src/main/start-log'

vi.mock('../../src/main/start-log', () => ({ appendStartLog: vi.fn() }))

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
  session: {
    fromPartition: vi.fn(() =>
      Object.assign(new EventEmitter(), {
        getUserAgent: () => 'Chrome/142',
        setUserAgent: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn()
      })
    )
  },
  WebContentsView: vi.fn(),
  BrowserWindow: class extends EventEmitter {
    contentView = { addChildView: vi.fn(), removeChildView: vi.fn() }
    getContentBounds = (): Electron.Rectangle => ({ x: 0, y: 0, width: 800, height: 600 })
    destroy = vi.fn(() => this.emit('closed'))
    isDestroyed = (): boolean => false
    close = (): boolean => this.emit('close', { preventDefault: vi.fn() })
  }
}))

type FakeView = {
  webContents: EventEmitter & {
    id: number
    loadURL: Mock
    close: Mock
    isDestroyed: () => boolean
    setWindowOpenHandler: Mock
  }
  setVisible: Mock
  setBounds: Mock
}

let nextId = 1
function fakeView(): FakeView {
  const wc = Object.assign(new EventEmitter(), {
    id: nextId++,
    loadURL: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    isDestroyed: () => false,
    setWindowOpenHandler: vi.fn()
  })
  return { webContents: wc, setVisible: vi.fn(), setBounds: vi.fn() }
}

describe('preview devices', () => {
  let dir: string
  let store: StateStore
  let manager: PreviewManager
  let views: FakeView[]
  const emit = vi.fn()
  const host = {
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    webContents: { getZoomFactor: () => 1.25 },
    isDestroyed: () => false
  }
  beforeEach(() => {
    vi.clearAllMocks()
    dir = mkdtempSync(join(tmpdir(), 'moly-preview-'))
    store = new StateStore(join(dir, 'state.json'))
    store.update((s) => {
      s.projects = ['a'].map((id) => ({
        id,
        spaceId: id,
        name: id,
        slug: id,
        repoPath: '/repo',
        secrets: [],
        overrides: {}
      }))
      s.tasks = [taskOf('one', { projectId: 'a' })]
      s.sessions = [sessionOf('one', { taskId: 'one' })]
    })
    views = []
    manager = new PreviewManager({
      store,
      emit,
      showWindow: vi.fn(),
      hostWindow: () => host as unknown as BrowserWindow,
      createView: () => {
        const view = fakeView()
        views.push(view)
        return view as unknown as WebContentsView
      }
    })
  })
  afterEach(async () => {
    manager.disposeAll()
    await store.flush()
    rmSync(dir, { recursive: true, force: true })
  })
  it('fits and centres devices without zoom or stretching', () => {
    const body = { x: 0, y: 40, width: 800, height: 700 }
    expect(fitDevice(body, 'phone')).toEqual({
      bounds: { x: 205, y: 40, width: 390, height: 700 },
      clamped: false
    })
    expect(fitDevice({ ...body, width: 600 }, 'tablet')).toEqual({
      bounds: { x: 0, y: 40, width: 600, height: 700 },
      clamped: true
    })
    expect(fitDevice(body, null)).toEqual({ bounds: body, clamped: false })
    expect(fitDevice({ x: 10, y: 20, width: 1000, height: 1400 }, 'tablet')).toEqual({
      bounds: { x: 100, y: 20, width: 820, height: 1180 },
      clamped: false
    })
    expect(fitDevice({ ...body, height: 1000 }, 'phone').bounds.height).toBe(844)
    expect(fitDevice({ ...body, width: 390 }, 'phone').clamped).toBe(false)
  })
  it('applies the device before UI scaling and restores the retained body immediately', () => {
    manager.setDevice('one', 'phone')
    manager.setBounds('one', { x: 0, y: 40, width: 800, height: 700 })
    expect(views[0].setBounds).toHaveBeenLastCalledWith({ x: 256, y: 50, width: 488, height: 875 })
    expect(manager.get('one')).toMatchObject({ device: 'phone', deviceClamped: false })
    manager.setDevice('one', 'tablet')
    expect(manager.get('one')?.deviceClamped).toBe(true)
    manager.setBounds('one', { x: 10, y: 40, width: 1000, height: 700 })
    expect(manager.get('one')?.deviceClamped).toBe(false)
    expect(manager.setDevice('one', null)).toMatchObject({ device: null, deviceClamped: false })
    expect(views[0].setBounds).toHaveBeenLastCalledWith({ x: 13, y: 50, width: 1250, height: 875 })
  })
  it('keeps a parked view hidden when changing devices', () => {
    manager.open('one')
    manager.setBounds('one', { x: 0, y: 40, width: 600, height: 700 })
    manager.setBounds('one', null)
    manager.setDevice('one', 'tablet')
    manager.setBounds('one', { x: 0, y: 40, width: 600, height: 700 })
    expect(manager.get('one')?.deviceClamped).toBe(true)
    manager.setBounds('one', null)
    expect(manager.setDevice('one', null).deviceClamped).toBe(false)
    manager.setDevice('one', 'phone')
    expect(views[0].setVisible).toHaveBeenLastCalledWith(false)
    manager.setBounds('one', { x: 0, y: 40, width: 600, height: 700 })
    expect(views[0].setVisible).toHaveBeenLastCalledWith(true)
    expect(views[0].setBounds).toHaveBeenLastCalledWith({ x: 131, y: 50, width: 488, height: 875 })
  })
  it('applies devices in a detached window and after docking', () => {
    manager.detach('one')
    manager.setDevice('one', 'phone')
    expect(views[0].setBounds).toHaveBeenLastCalledWith({ x: 205, y: 0, width: 390, height: 600 })
    manager.setDevice('one', 'tablet')
    expect(manager.get('one')?.deviceClamped).toBe(true)
    manager.dock('one')
    manager.setBounds('one', { x: 0, y: 40, width: 1000, height: 700 })
    expect(manager.get('one')?.deviceClamped).toBe(false)
    expect(views[0].setBounds).toHaveBeenLastCalledWith({ x: 113, y: 50, width: 1025, height: 875 })
  })
  it.each(['http://localhost:3000/current?x=1#part', 'https://example.com/current'])(
    'opens the current URL %s',
    async (url) => {
      manager.ensure('one')
      Object.assign(views[0].webContents, { getURL: () => url })
      await manager.openInBrowser('one')
      expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(url)
    }
  )
  it.each(['about:blank', 'file:///etc/passwd', 'javascript:alert(1)', '', 'https:'])(
    'refuses browser navigation to %s',
    async (url) => {
      manager.ensure('one')
      Object.assign(views[0].webContents, { getURL: () => url })
      await expect(manager.openInBrowser('one')).rejects.toThrow(
        'Only http and https pages open in the browser'
      )
      expect(shell.openExternal).not.toHaveBeenCalled()
      expect(vi.mocked(appendStartLog).mock.lastCall?.[0]).toMatch(
        / open feature=preview kind=web-link app=unknown outcome=failed$/
      )
    }
  )
  it('propagates external browser failures', async () => {
    manager.ensure('one')
    Object.assign(views[0].webContents, { getURL: () => 'https://example.com/' })
    vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error('Browser unavailable'))
    await expect(manager.openInBrowser('one')).rejects.toThrow('Browser unavailable')
  })
  it('validates devices at the IPC boundary', () => {
    for (const device of [null, 'phone', 'tablet']) {
      expect(parsePayload('setPreviewDevice', ['one', device])).toEqual(['one', device])
    }
    for (const device of ['desktop', 'unknown', {}, 390, undefined]) {
      expect(() => parsePayload('setPreviewDevice', ['one', device])).toThrow()
    }
    expect(parsePayload('openPreviewInBrowser', ['one'])).toEqual(['one'])
    expect(() => parsePayload('openPreviewInBrowser', [''])).toThrow()
  })
})
