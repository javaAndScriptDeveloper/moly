import { expect, it, vi } from 'vitest'
import { registerIpc, type IpcDeps } from '../../src/main/ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  open: vi.fn(async () => {})
}))
vi.mock('electron', () => ({
  app: {},
  BrowserWindow: {},
  dialog: {},
  shell: { openExternal: mocks.open },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, handler)
  }
}))

it('opens a valid URL in the browser', async () => {
  const frame = {}
  registerIpc({
    skills: { api: {} },
    store: { get: () => ({ projects: [] }) },
    window: { isDestroyed: () => false, webContents: { id: 1, mainFrame: frame } }
  } as unknown as IpcDeps)
  const handler = mocks.handlers.get('moly:openExternal')
  if (!handler) throw new Error('Missing browser handler')
  const sender = { sender: { id: 1, mainFrame: frame }, senderFrame: frame }
  await handler(sender, 'http://127.0.0.1:8931/')
  expect(mocks.open).toHaveBeenCalledWith('http://127.0.0.1:8931/')
})

it('reports browser launch failure without exposing OS details', async () => {
  const frame = {}
  registerIpc({
    skills: { api: {} },
    store: { get: () => ({ projects: [] }) },
    window: { isDestroyed: () => false, webContents: { id: 1, mainFrame: frame } }
  } as unknown as IpcDeps)
  const handler = mocks.handlers.get('moly:openExternal')
  if (!handler) throw new Error('Missing browser handler')
  mocks.open.mockRejectedValueOnce(new Error('private OS detail'))
  await expect(
    handler({ sender: { id: 1, mainFrame: frame }, senderFrame: frame }, 'https://example.com')
  ).rejects.toThrow('Could not open the link in your browser')
})
