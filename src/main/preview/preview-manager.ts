import { devServerAddress } from '../../shared/dev-url'
import { rekey } from '../../shared/rekey'
import { BrowserWindow, WebContentsView, session } from 'electron'
import { openExternalLogged, recordOpen, UNKNOWN_APP } from '../open-log'
import type { NativeImage, WebContents, WebPreferences } from 'electron'
import type {
  DeviceId,
  MolyEvent,
  PreviewHistoryAction,
  PreviewRect,
  PreviewCapture,
  PreviewState
} from '../../shared/types'
import { t } from '../../renderer/src/strings/t'
import { byId } from '../../shared/by-id'
import type { StateStore } from '../store'
import { hasCode } from '../errno'
import { isWebUrl } from '../../shared/web-url'
import { modifiersHeld, sessionSwitchStep, shortcutFromKey } from '../../shared/shortcuts'
import { platform } from '../platform'
import { hideMenuBar } from '../window-chrome'
import { fitDevice } from './device'
import { capturePreviewImage } from './capture'
import {
  chromeUserAgent,
  isAllowedPreviewUrl,
  normalizeTypedUrl,
  partitionForSpace,
  savedPreviewUrl
} from './urls'
import { previewSessionIds } from '../../shared/session-preview'

const DEFAULT_VIEWPORT = { width: 1000, height: 750 }
const NET_ERR_ABORTED = -3
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt'])

type ConsoleErrorListener = (sessionId: string, url: string, message: string) => void

interface Entry {
  state: PreviewState
  body: PreviewRect | null
  view: WebContentsView | null
  parent: BrowserWindow | null
  detached: BrowserWindow | null
  popups: Set<BrowserWindow>
  downloadListeners: Set<(message: string) => void>
  cleanup: (() => void)[]
}

function preferences(partition: string): WebPreferences {
  return {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    devTools: false
  }
}

function guardNavigation(wc: WebContents): () => void {
  const guard = (event: Electron.Event, url: string): void => {
    if (!isAllowedPreviewUrl(url)) event.preventDefault()
  }
  wc.on('will-navigate', guard)
  wc.on('will-redirect', guard)
  return () => {
    wc.removeListener('will-navigate', guard)
    wc.removeListener('will-redirect', guard)
  }
}

function freshState(sessionId: string, partition: string): PreviewState {
  return {
    sessionId,
    partition,
    device: null,
    deviceClamped: false,
    url: null,
    open: true,
    title: '',
    loading: false,
    error: null,
    driven: false,
    placement: 'panel'
  }
}

function restrictPopups(
  wc: WebContents,
  partition: string,
  popups: Set<BrowserWindow>
): () => void {
  wc.setWindowOpenHandler(({ url }) =>
    isAllowedPreviewUrl(url)
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: { webPreferences: preferences(partition) }
        }
      : { action: 'deny' }
  )
  const popup = (child: BrowserWindow): void => {
    popups.add(child)
    const unguard = guardNavigation(child.webContents)
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.once('closed', () => {
      unguard()
      popups.delete(child)
    })
  }
  wc.on('did-create-window', popup)
  return () => {
    wc.removeListener('did-create-window', popup)
  }
}

export class PreviewManager {
  private selectedSessionId: string | null | undefined
  private disposing = false
  private readonly entries = new Map<string, Entry>()
  private readonly consoleErrorListeners = new Set<ConsoleErrorListener>()
  private readonly partitions = new Map<string, () => void>()

  constructor(
    private readonly deps: {
      store: StateStore
      emit: (event: MolyEvent) => void
      showWindow: (window: BrowserWindow) => void
      hostWindow: () => BrowserWindow | null
      createView?: (partition: string) => WebContentsView
    }
  ) {}

  ensure(sessionId: string): WebContents {
    return this.ensureEntry(sessionId).wc
  }

  open(sessionId: string): PreviewState {
    return this.snapshot(this.ensureEntry(sessionId).entry)
  }

  close(sessionId: string): void {
    const entry = this.entries.get(sessionId)
    if (!entry?.view) return
    const wc = entry.view.webContents
    this.move(entry, null)
    for (const cleanup of entry.cleanup.splice(0)) cleanup()
    for (const popup of entry.popups) popup.destroy()
    entry.downloadListeners.clear()
    const detached = entry.detached
    entry.detached = null
    detached?.destroy()
    entry.view = null
    if (!wc.isDestroyed()) wc.close()
    entry.state = {
      ...freshState(sessionId, entry.state.partition),
      device: entry.state.device,
      placement: entry.state.placement,
      open: false
    }
    this.publish(entry)
  }

  forget(sessionId: string): void {
    this.close(sessionId)
    const partition = this.entries.get(sessionId)?.state.partition
    this.entries.delete(sessionId)
    if (
      partition &&
      ![...this.entries.values()].some((entry) => entry.state.partition === partition)
    ) {
      this.partitions.get(partition)?.()
      this.partitions.delete(partition)
    }
  }

  select(sessionId: string | null): void {
    if (this.selectedSessionId === sessionId) return
    this.selectedSessionId = sessionId
    for (const entry of this.entries.values()) {
      if (entry.state.sessionId === sessionId) {
        if (entry.detached) {
          entry.view?.setVisible(true)
          entry.detached.showInactive()
        }
      } else {
        entry.body = null
        entry.view?.setVisible(false)
        entry.detached?.hide()
      }
    }
  }

  moveSession(from: string, to: string): PreviewState | null {
    const entry = rekey(this.entries, from, to)
    if (!entry) return null
    entry.state.driven = false
    if (this.selectedSessionId === from) this.selectedSessionId = to
    return this.snapshot(entry)
  }

  reconcile(sessionIds: ReadonlySet<string>): void {
    for (const sessionId of this.entries.keys()) {
      if (!sessionIds.has(sessionId)) this.forget(sessionId)
    }
    this.restore()
  }

  navigate(sessionId: string, input: string): void {
    const url = normalizeTypedUrl(input)
    const entry = this.entries.get(sessionId)
    if (entry?.view) this.load(entry, url)
    else this.ensureEntry(sessionId, url)
  }

  history(sessionId: string, action: PreviewHistoryAction): void {
    const wc = this.ensure(sessionId)
    if (action === 'reload') wc.reload()
    else if (action === 'back') wc.navigationHistory.goBack()
    else wc.navigationHistory.goForward()
  }

  async captureOverlay(sessionId: string): Promise<PreviewCapture | null> {
    const entry = this.entries.get(sessionId)
    if (!entry?.view || !entry.body || entry.detached) return null
    const body = entry.body
    const { bounds } = fitDevice(body, entry.state.device)
    const url = await capturePreviewImage(entry.view.webContents, { deadlineMs: 1_500 }).then(
      (image) => image.toDataURL(),
      () => null
    )
    return url ? { url, bounds: { ...bounds, x: bounds.x - body.x, y: bounds.y - body.y } } : null
  }

  setBounds(sessionId: string, rect: PreviewRect | null): void {
    const entry = this.entries.get(sessionId)
    if (!entry?.view || entry.detached) return
    entry.body = rect
    if (this.fit(entry)) this.publish(entry)
  }

  setDevice(sessionId: string, device: DeviceId | null): PreviewState {
    const { entry } = this.ensureEntry(sessionId)
    entry.state.device = device
    this.fit(entry)
    this.publish(entry)
    return this.snapshot(entry)
  }

  async openInBrowser(sessionId: string): Promise<void> {
    const url = this.webContentsFor(sessionId)?.getURL() ?? ''
    if (!isWebUrl(url)) {
      recordOpen({ feature: 'preview', kind: 'web-link', app: UNKNOWN_APP, outcome: 'failed' })
      throw new Error(t('preview.browserUrlRefused'))
    }
    await openExternalLogged('preview', 'web-link', url)
  }

  onDownloadBlocked(sessionId: string, listener: (message: string) => void): () => void {
    const { entry } = this.ensureEntry(sessionId)
    entry.downloadListeners.add(listener)
    return () => entry.downloadListeners.delete(listener)
  }

  onConsoleError(listener: ConsoleErrorListener): () => void {
    this.consoleErrorListeners.add(listener)
    return () => {
      this.consoleErrorListeners.delete(listener)
    }
  }

  private fit(entry: Entry): boolean {
    const body = entry.detached ? { ...entry.detached.getContentBounds(), x: 0, y: 0 } : entry.body
    const zoom = entry.detached ? 1 : (this.deps.hostWindow()?.webContents.getZoomFactor() ?? 1)
    const wasClamped = entry.state.deviceClamped
    if (entry.state.device === null) entry.state.deviceClamped = false
    if (body) {
      const { bounds, clamped } = fitDevice(body, entry.state.device)
      entry.state.deviceClamped = clamped
      entry.view?.setBounds({
        x: Math.round(bounds.x * zoom),
        y: Math.round(bounds.y * zoom),
        width: Math.round(bounds.width * zoom),
        height: Math.round(bounds.height * zoom)
      })
    }
    entry.view?.setVisible(body !== null)
    return wasClamped !== entry.state.deviceClamped
  }

  setDriver(sessionId: string, driven: boolean): void {
    if (driven) this.ensure(sessionId)
    const entry = this.entries.get(sessionId)
    if (!entry?.view) return
    entry.state.driven = driven
    this.publish(entry)
  }

  detach(sessionId: string): PreviewState {
    const { entry } = this.ensureEntry(sessionId)
    if (entry.detached) return this.snapshot(entry)
    const state = this.deps.store.get()
    const owner = byId(state.sessions, sessionId, 'session')
    const task = byId(state.tasks, owner.taskId, 'task')
    const window = new BrowserWindow({
      show: false,
      ...DEFAULT_VIEWPORT,
      title: task.title,
      webPreferences: preferences(entry.state.partition)
    })
    hideMenuBar(window, platform)
    entry.detached = window
    this.move(entry, window)
    const resize = (): void => {
      if (this.fit(entry)) this.publish(entry)
    }
    const close = (event: Electron.Event): void => {
      event.preventDefault()
      this.dock(entry.state.sessionId)
    }
    window.on('resize', resize)
    window.on('close', close)
    window.once('closed', () => {
      window.removeListener('resize', resize)
      window.removeListener('close', close)
    })
    resize()
    entry.view?.setVisible(true)
    if (this.selectedSessionId === undefined || this.selectedSessionId === sessionId)
      this.deps.showWindow(window)
    entry.state.placement = 'window'
    this.publish(entry)
    return this.snapshot(entry)
  }

  dock(sessionId: string): PreviewState {
    const host = this.deps.hostWindow()
    if (!host || host.isDestroyed()) throw new Error(t('preview.hostUnavailable'))
    const { entry } = this.ensureEntry(sessionId)
    const window = entry.detached
    entry.detached = null
    entry.body = null
    this.move(entry, host)
    entry.view?.setVisible(false)
    window?.destroy()
    entry.state.placement = 'panel'
    this.publish(entry)
    return this.snapshot(entry)
  }

  webContentsFor(sessionId: string): WebContents | null {
    return this.entries.get(sessionId)?.view?.webContents ?? null
  }

  get(sessionId: string): PreviewState | null {
    const entry = this.entries.get(sessionId)
    return entry ? this.snapshot(entry) : null
  }

  restore(): void {
    const state = this.deps.store.get()
    const live = previewSessionIds(state)
    for (const owner of state.sessions)
      if (owner.preview?.open && live.has(owner.id)) this.open(owner.id)
  }

  list(): PreviewState[] {
    return [...this.entries.values()].map((entry) => this.snapshot(entry))
  }
  capture(sessionId: string, signal: AbortSignal): Promise<NativeImage> {
    return capturePreviewImage(this.ensure(sessionId), { signal })
  }
  uiHasFocus(): boolean {
    return this.deps.hostWindow()?.webContents.isFocused() ?? false
  }
  restoreUiFocus(): void {
    this.deps.hostWindow()?.webContents.focus()
  }
  disposeAll(): void {
    this.disposing = true
    for (const sessionId of this.entries.keys()) this.forget(sessionId)
  }

  private ensureEntry(sessionId: string, initialUrl?: string): { entry: Entry; wc: WebContents } {
    if (!previewSessionIds(this.deps.store.get()).has(sessionId))
      throw new Error(t('frontend.noPreview'))
    const existing = this.entries.get(sessionId)
    if (existing?.view) return { entry: existing, wc: existing.view.webContents }
    const state = this.deps.store.get()
    const owner = byId(state.sessions, sessionId, 'session')
    const task = byId(state.tasks, owner.taskId, 'task')
    const project = byId(state.projects, task.projectId, 'project')
    const partition = partitionForSpace(project.spaceId)
    this.prepareSession(partition)
    const view =
      this.deps.createView?.(partition) ??
      new WebContentsView({ webPreferences: preferences(partition) })
    const entries = this.entries
    const entry: Entry = {
      state: {
        ...freshState(sessionId, partition),
        ...owner.preview,
        open: true,
        get sessionId() {
          return [...entries].find(([, value]) => value === entry)?.[0] ?? sessionId
        }
      },
      body: null,
      view,
      parent: null,
      detached: null,
      popups: new Set(),
      downloadListeners: new Set(),
      cleanup: []
    }
    this.entries.set(sessionId, entry)
    const wc = view.webContents
    entry.cleanup.push(
      guardNavigation(wc),
      restrictPopups(wc, partition, entry.popups),
      this.track(entry, wc)
    )
    this.move(entry, this.deps.hostWindow())
    view.setBounds({ x: 0, y: 0, ...DEFAULT_VIEWPORT })
    view.setVisible(false)
    this.load(
      entry,
      initialUrl ??
        (owner.preview?.url && isAllowedPreviewUrl(owner.preview.url)
          ? owner.preview.url
          : 'about:blank')
    )
    if (entry.state.placement === 'window') this.detach(sessionId)
    this.publish(entry)
    return { entry, wc }
  }

  private track(entry: Entry, wc: WebContents): () => void {
    const navigated = (_event: Electron.Event, url: string): void => {
      entry.state.url = url
      this.publish(entry)
    }
    const inPage = (event: Electron.Event, url: string, isMainFrame: boolean): void => {
      if (isMainFrame) navigated(event, url)
    }
    const title = (_event: Electron.Event, title: string): void => {
      entry.state.title = title
      this.publish(entry)
    }
    const loading = (): void => {
      entry.state.loading = true
      this.publish(entry)
    }
    const loaded = (): void => {
      entry.state.loading = false
      this.publish(entry)
    }
    const started = ({
      isMainFrame
    }: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
      if (!isMainFrame) return
      entry.state.error = null
      this.publish(entry)
    }
    const failed = (
      _event: Electron.Event,
      code: number,
      _description: string,
      url: string,
      main: boolean
    ): void => {
      if (!main || code === NET_ERR_ABORTED) return
      entry.state.url = url
      entry.state.error = t('preview.loadFailed')
      this.publish(entry)
    }
    const blurred = (): void => {
      const host = this.deps.hostWindow()
      if (!host || host.isDestroyed()) return
      if (!host.isFocused()) this.deps.emit({ type: 'session-switch-cancel' })
    }
    const input = (event: Electron.Event, input: Electron.Input): void => {
      const binding = this.deps.store.read((state) => state.settings.shortcuts.sessionSwitch)
      const held = { metaKey: input.meta, ctrlKey: input.control, altKey: input.alt }
      if (input.type === 'keyUp') {
        if (MODIFIER_KEYS.has(input.key) && !modifiersHeld(binding, held))
          this.deps.emit({ type: 'session-switch-end' })
        return
      }
      if (input.type !== 'keyDown') return
      if (input.key === 'Escape')
        this.deps.emit({ type: 'preview-escape', sessionId: entry.state.sessionId })
      const step = sessionSwitchStep(
        binding,
        shortcutFromKey(
          { key: input.key, code: input.code, shiftKey: input.shift, ...held },
          platform
        )
      )
      if (step) {
        event.preventDefault()
        if (!input.isAutoRepeat) this.deps.emit({ type: 'session-switch', step })
      }
    }
    const consoleError = ({
      level,
      message,
      frame
    }: Electron.Event<Electron.WebContentsConsoleMessageEventParams>): void => {
      if (level !== 'error' || (frame && !devServerAddress(frame.url))) return
      for (const listener of this.consoleErrorListeners)
        listener(entry.state.sessionId, wc.getURL(), message)
    }
    wc.on('console-message', consoleError)
    wc.on('did-start-navigation', started)
    wc.on('did-fail-load', failed)
    wc.on('before-input-event', input)
    wc.on('blur', blurred)
    wc.on('did-navigate', navigated)
    wc.on('did-navigate-in-page', inPage)
    wc.on('page-title-updated', title)
    wc.on('did-start-loading', loading)
    wc.on('did-stop-loading', loaded)
    return () => {
      wc.removeListener('console-message', consoleError)
      wc.removeListener('did-start-navigation', started)
      wc.removeListener('did-fail-load', failed)
      wc.removeListener('before-input-event', input)
      wc.removeListener('blur', blurred)
      wc.removeListener('did-navigate', navigated)
      wc.removeListener('did-navigate-in-page', inPage)
      wc.removeListener('page-title-updated', title)
      wc.removeListener('did-start-loading', loading)
      wc.removeListener('did-stop-loading', loaded)
    }
  }

  private snapshot(entry: Entry): PreviewState {
    return structuredClone(entry.state)
  }
  private publish(entry: Entry): void {
    const { sessionId, device, open, placement } = entry.state
    const owner = this.deps.store.get().sessions.find(({ id }) => id === sessionId)
    if (!this.disposing && owner && previewSessionIds(this.deps.store.get()).has(sessionId)) {
      const saved = {
        url: savedPreviewUrl(entry.state.url) ?? owner.preview?.url ?? null,
        device,
        open,
        placement
      }
      if (JSON.stringify(owner.preview) !== JSON.stringify(saved))
        this.deps.store.update((draft) => {
          const session = draft.sessions.find(({ id }) => id === sessionId)
          if (session) session.preview = saved
        })
    }
    this.deps.emit({ type: 'preview', preview: this.snapshot(entry) })
  }
  private move(entry: Entry, parent: BrowserWindow | null): void {
    if (!entry.view || entry.parent === parent) return
    if (entry.parent && !entry.parent.isDestroyed())
      entry.parent.contentView.removeChildView(entry.view)
    entry.parent = parent
    if (parent && !parent.isDestroyed()) parent.contentView.addChildView(entry.view)
  }
  private load(entry: Entry, url: string): void {
    const view = entry.view
    if (!view) return
    void view.webContents.loadURL(url).catch((error: unknown) => {
      // A newer navigation cancels the previous load with ERR_ABORTED.
      if (hasCode(error, 'ERR_ABORTED')) return
      if (entry.view !== view) return
      entry.state.error = t('preview.loadFailed')
      entry.state.loading = false
      this.publish(entry)
    })
  }
  private prepareSession(partition: string): void {
    if (this.partitions.has(partition)) return
    const ses = session.fromPartition(partition)
    ses.setUserAgent(chromeUserAgent(ses.getUserAgent()))
    const allowed = (permission: string): boolean =>
      ['clipboard-sanitized-write', 'fullscreen'].includes(permission)
    ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed(permission)))
    ses.setPermissionCheckHandler((_wc, permission) => allowed(permission))
    const download = (
      event: Electron.Event,
      item: Electron.DownloadItem,
      wc: WebContents
    ): void => {
      event.preventDefault()
      const entry = [...this.entries.values()].find(
        (entry) =>
          entry.view?.webContents === wc ||
          [...entry.popups].some((popup) => popup.webContents === wc)
      )
      if (!entry) return
      const filename = item.getFilename()
      const message = t('preview.downloadBlocked', { filename })
      entry.state.error = message
      this.publish(entry)
      for (const listener of entry.downloadListeners) listener(message)
    }
    ses.on('will-download', download)
    this.partitions.set(partition, () => ses.removeListener('will-download', download))
  }
}
