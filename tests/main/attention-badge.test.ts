import { expect, it, vi } from 'vitest'
import type { NativeImage } from 'electron'
import { attentionBadge } from '../../src/main/attention-badge'

const dot = {} as NativeImage

function deps(destroyed = false): {
  dock: { setBadge: ReturnType<typeof vi.fn<(text: string) => void>> }
  window: {
    setOverlayIcon: ReturnType<typeof vi.fn<(icon: NativeImage | null, text: string) => void>>
    isDestroyed: () => boolean
  }
  tray: { setWaiting: ReturnType<typeof vi.fn<(count: number) => void>> }
} {
  return {
    dock: { setBadge: vi.fn() },
    window: { setOverlayIcon: vi.fn(), isDestroyed: () => destroyed },
    tray: { setWaiting: vi.fn() }
  }
}

it('macOS counts on the Dock and clears it at zero', () => {
  const d = deps()
  const badge = attentionBadge('mac', {
    ...d,
    dot: () => {
      throw new Error('macOS has no overlay')
    },
    tray: () => d.tray
  })
  badge(2)
  badge(0)
  expect(d.dock.setBadge.mock.calls).toEqual([['2'], ['']])
  expect(d.window.setOverlayIcon).not.toHaveBeenCalled()
  expect(d.tray.setWaiting).not.toHaveBeenCalled()
})

it('Windows marks the taskbar button and counts in the tray tooltip', () => {
  const d = deps()
  const badge = attentionBadge('windows', { ...d, dot: () => dot, tray: () => d.tray })
  badge(2)
  expect(d.window.setOverlayIcon).toHaveBeenLastCalledWith(dot, 'Moly · 2 sessions need you')
  expect(d.tray.setWaiting).toHaveBeenLastCalledWith(2)
  badge(0)
  expect(d.window.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  expect(d.tray.setWaiting).toHaveBeenLastCalledWith(0)
  expect(d.dock.setBadge).not.toHaveBeenCalled()
})

it('Windows without a tray or with its window gone still counts what it can', () => {
  const noTray = deps()
  expect(() =>
    attentionBadge('windows', { ...noTray, dot: () => dot, tray: () => null })(1)
  ).not.toThrow()
  const gone = deps(true)
  attentionBadge('windows', { ...gone, dot: () => dot, tray: () => gone.tray })(1)
  expect(gone.window.setOverlayIcon).not.toHaveBeenCalled()
  expect(gone.tray.setWaiting).toHaveBeenCalledWith(1)
})
