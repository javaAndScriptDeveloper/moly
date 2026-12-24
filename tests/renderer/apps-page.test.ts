// @vitest-environment jsdom
import { createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AppState } from '../../src/shared/types'
import { defaultState } from '../../src/main/store'
import { AppsPage } from '../../src/renderer/src/components/settings/AppsPage'
import { button, change, click, get, mockMoly, render } from '../fixtures/dom'

const connect = vi.fn(async () => ({ id: 'connection', snippet: 'one-time-secret' }))
const disconnect = vi.fn(async () => {})
const enable = vi.fn(async () => {})
const copy = vi.fn(async () => {})
beforeEach(() => {
  vi.clearAllMocks()
  mockMoly({
    connectOutsideApp: connect,
    disconnectOutsideApp: disconnect,
    setOutsideAppsEnabled: enable
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
})

function setup(): ReturnType<typeof render> & { state: AppState } {
  const state = defaultState()
  state.outsideApps.enabled = true
  state.outsideApps.connections = [
    {
      id: 'connection',
      label: 'Claude app',
      spaceId: state.spaces[0].id,
      tokenHash: 'hash',
      createdAt: '',
      lastCalledAt: null
    }
  ]
  return { state, ...render(createElement(AppsPage, { state })) }
}

it('starts off and offers the switch before any connect controls', async () => {
  const state = defaultState()
  const { container } = render(createElement(AppsPage, { state }))
  const toggle = get(container, 'button[role="switch"]')
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(container.textContent).not.toContain('Connect the Claude app')
  await click(toggle)
  expect(enable).toHaveBeenCalledWith(true)
})

it('chooses a space, copies the block, and forgets it when dismissed or remounted', async () => {
  const view = setup()
  view.state.spaces.push({ ...view.state.spaces[0], id: 'second', name: 'Second' })
  view.rerender(createElement(AppsPage, { state: view.state }))
  await change(get(view.container, 'select'), 'second')
  await click(button(view.container, 'Connect the Claude app'))
  expect(connect).toHaveBeenCalledWith('claude', 'second')
  expect(view.container.textContent).toContain('disconnect the app and reconnect it')
  expect(get(view.container, 'pre').textContent).toBe('one-time-secret')
  await click(button(view.container, 'Copy setup block'))
  expect(copy).toHaveBeenCalledWith('one-time-secret')
  await click(button(view.container, 'Done'))
  expect(view.container.querySelector('pre')).toBeNull()
  await click(button(view.container, 'Connect ChatGPT'))
  expect(connect).toHaveBeenCalledWith('chatgpt', 'second')
  view.unmount()
  const reopened = render(createElement(AppsPage, { state: view.state }))
  expect(reopened.container.querySelector('pre')).toBeNull()
})

it('shows space and call history and clears the block on disconnect or disable', async () => {
  const view = setup()
  expect(view.container.textContent).toContain(view.state.spaces[0].name)
  expect(view.container.textContent).toContain('No calls yet')
  await click(button(view.container, 'Connect the Claude app'))
  await click(button(view.container, 'Disconnect Claude app'))
  expect(disconnect).toHaveBeenCalledWith('connection')
  expect(view.container.querySelector('pre')).toBeNull()
  await click(button(view.container, 'Connect the Claude app'))
  view.state.outsideApps.enabled = false
  view.rerender(createElement(AppsPage, { state: view.state }))
  view.state.outsideApps.enabled = true
  view.rerender(createElement(AppsPage, { state: view.state }))
  expect(view.container.querySelector('pre')).toBeNull()
})

it('reports copy failure without including the token or raw error', async () => {
  const view = setup()
  await click(button(view.container, 'Connect the Claude app'))
  copy.mockRejectedValueOnce(new Error('one-time-secret raw error'))
  await click(button(view.container, 'Copy setup block'))
  const error = get(view.container, 'p[role="alert"]')
  expect(error.textContent).toBe('Could not copy the setup block. Select and copy it manually.')
})
