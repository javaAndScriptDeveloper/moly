// @vitest-environment jsdom
import { AssistantRuntimeProvider, useExternalStoreRuntime } from '@assistant-ui/react'
import { COPY_FEEDBACK_MS } from '../../src/renderer/src/hooks'
import { t } from '../../src/renderer/src/strings/t'
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Thread } from '../../src/renderer/src/components/aui/Thread'
import { TaskLinkContext } from '../../src/renderer/src/task-links'
import { render, mockMoly, get, click, button } from '../fixtures/dom'

function Chat({
  text,
  role = 'assistant',
  chatTextSize = 100
}: {
  text: string
  chatTextSize?: number
  role?: 'assistant' | 'user'
}): React.JSX.Element {
  const runtime = useExternalStoreRuntime({
    messages: [{ id: 'message', role, content: [{ type: 'text' as const, text }] }],
    convertMessage: (message) => message,
    onNew: async () => undefined
  })
  return createElement(
    AssistantRuntimeProvider,
    { runtime },
    createElement(
      Thread,
      {
        agent: 'claude',
        streaming: false,
        handoverFile: null,
        chatTextSize,
        onToggleFold: () => undefined
      },
      null
    )
  )
}

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn<() => void>()
    unobserve = vi.fn<() => void>()
    disconnect = vi.fn<() => void>()
  }
)
HTMLElement.prototype.scrollTo = vi.fn()
afterEach(() => vi.restoreAllMocks())

it.each([
  ['**bold**', 'strong', 'bold'],
  ['*italic*', 'em', 'italic'],
  ['`path`', 'code', 'path'],
  ['# Heading', 'h1', 'Heading'],
  ['- one\n  - two', 'ul ul li', 'two'],
  ['1. first', 'ol li', 'first'],
  ['> quoted', 'blockquote', 'quoted'],
  ['| A | B |\n| --- | --- |\n| one | two |', 'tbody td', 'one'],
  ['[site](https://example.com)', 'a', 'site'],
  ['file:///tmp/prototype.html', 'a', 'file:///tmp/prototype.html'],
  ['<file:///tmp/prototype.html>', 'a', 'file:///tmp/prototype.html'],
  ['[prototype](file:///tmp/my%20prototype.html#section)', 'a', 'prototype'],
  ['http://127.0.0.1:8931/', 'a', 'http://127.0.0.1:8931/']
])('renders %s as Markdown', (text, selector, content) => {
  const { container } = render(createElement(Chat, { text: text }))
  expect(container.querySelector(selector)?.textContent).toContain(content)
})

it('leaves HTML inert and visible', () => {
  const text = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>'
  const { container } = render(createElement(Chat, { text: text }))
  expect(container.querySelector('script, img[onerror]')).toBeNull()
  expect(container.textContent).toContain('<script>')
  expect(container.textContent).toContain('<img')
})

it("links the task titles in the orchestrator's replies and the author's words, but not in code", async () => {
  const open = vi.fn<(taskId: string) => void>()
  const chat = (role: 'assistant' | 'user', text: string): ReturnType<typeof render> =>
    render(
      createElement(
        TaskLinkContext.Provider,
        { value: { tasks: [{ id: 'store', title: 'Run state store' }], open } },
        createElement(Chat, { role, text })
      )
    )
  const reply = chat('assistant', 'Run state store is in main; `Run state store` is code.')
  await click(get(reply.container, 'span[role="button"]'))
  expect(open).toHaveBeenCalledWith('store')
  expect(reply.container.querySelectorAll('.task-link')).toHaveLength(1)
  expect(reply.container.querySelector('code')?.textContent).toBe('Run state store')
  const words = chat('user', 'Pause Run state store')
  expect(words.container.querySelector('.task-link')?.textContent).toBe('Run state store')
  expect(
    render(createElement(Chat, { text: 'Run state store' })).container.querySelector('.task-link')
  ).toBeNull()
})

it('keeps user text literal', () => {
  const { container } = render(createElement(Chat, { role: 'user', text: '**x**' }))
  expect(container.textContent).toContain('**x**')
  expect(container.querySelector('strong')).toBeNull()
})

it('renders growing streamed text', () => {
  const { container, rerender } = render(createElement(Chat, { text: '**start' }))
  rerender(createElement(Chat, { text: '**start done**' }))
  expect(container.querySelector('strong')?.textContent).toBe('start done')
})

it.each(['http://127.0.0.1:8931/', 'https://example.com', 'file:///tmp/a.html'])(
  'prevents navigation and asks main to open %s',
  async (url) => {
    const openExternal = vi.fn(async () => null)
    mockMoly({ openExternal })
    const { container } = render(createElement(Chat, { text: url }))
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    await act(async () => get(container, 'a').dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(openExternal).toHaveBeenCalledWith(url)
  }
)

it('highlights TypeScript with token classes and copies the exact block text', async () => {
  const writeText = vi.fn(async () => undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const { container } = render(createElement(Chat, { text: '```ts\nconst answer = 42\n```' }))
  await act(async () => {
    await vi.dynamicImportSettled()
  })
  expect(container.querySelector('pre code .hljs-keyword')?.textContent).toBe('const')
  await click(button(container, 'Copy code'))
  expect(writeText).toHaveBeenCalledWith('const answer = 42\n')
  expect(button(container, t('header.copied'))).toBeDefined()
})

it.each(['mystery', ''])('keeps %s code plain', async (language) => {
  const { container } = render(
    createElement(Chat, { text: '```' + language + '\nconst answer = 42\n```' })
  )
  await act(async () => {
    await vi.dynamicImportSettled()
  })
  expect(get(container, 'pre').textContent).toBe('const answer = 42\n')
  expect(container.querySelector('.hljs-keyword')).toBeNull()
})

it.each(['file://remote/tmp/a', 'javascript:alert%281%29', 'custom:thing', '/relative'])(
  'does not make %s navigable',
  (url) => {
    const { container } = render(createElement(Chat, { text: `[link](${url})` }))
    expect(container.querySelector('a')).toBeNull()
  }
)

it('shows a clear error if opening the browser fails', async () => {
  mockMoly({
    openExternal: vi.fn(async () => {
      throw new Error('OS detail')
    })
  })
  const { container } = render(createElement(Chat, { text: 'https://example.com' }))
  await click(get(container, 'a'))
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Could not open the link in your browser'
  )
})

it('shows a copy failure and resets confirmation with a cleaned-up timer', async () => {
  const writeText = vi.fn<() => Promise<void>>(async () => {
    throw new Error('denied')
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const { container, unmount } = render(createElement(Chat, { text: '```\nhello\n```' }))
  await click(button(container, 'Copy code'))
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not copy the code')
  vi.useFakeTimers()
  try {
    writeText.mockResolvedValue(undefined)
    await click(button(container, 'Copy code'))
    expect(button(container, t('header.copied'))).toBeDefined()
    act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS))
    expect(button(container, 'Copy code')).toBeDefined()
    await click(button(container, 'Copy code'))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('escapes HTML inside highlighted code', async () => {
  const { container } = render(
    createElement(Chat, { text: '```html\n<img src=x onerror=alert(1)>\n```' })
  )
  await act(async () => {
    await vi.dynamicImportSettled()
  })
  expect(container.querySelector('pre img')).toBeNull()
  expect(get(container, 'pre').textContent).toBe('<img src=x onerror=alert(1)>\n')
})

it('renders remote images as alt text without an image element', () => {
  const { container } = render(
    createElement(Chat, { text: '![alt text](https://example.com/x.png)' })
  )
  expect(container.textContent).toContain('alt text')
  expect(container.querySelector('img')).toBeNull()
})

it('shows the missing-file error returned by main', async () => {
  mockMoly({
    openExternal: vi.fn(async () => {
      throw new Error(
        "Error invoking remote method 'moly:openExternal': Error: The linked file does not exist"
      )
    })
  })
  const { container } = render(createElement(Chat, { text: 'file:///tmp/missing.html' }))
  await click(get(container, 'a'))
  expect(get(container, 'span[role="alert"]').textContent).toBe('The linked file does not exist')
})

it('leaves file URLs in code literal and excludes sentence punctuation from bare links', () => {
  const { container } = render(
    createElement(Chat, {
      text: '`file:///tmp/code`\n\n```\nfile:///tmp/block\n```\n\nSee (file:///tmp/my%20page.html#section).'
    })
  )
  expect(container.querySelectorAll('a')).toHaveLength(1)
  expect(get(container, 'a').getAttribute('href')).toBe('file:///tmp/my%20page.html#section')
})

it.each([
  ['See file:///tmp/report(1)', 'file:///tmp/report(1)'],
  ['See file:///tmp/a)b(c)', 'file:///tmp/a)b(c'],
  ['See (file:///tmp/report(1)).', 'file:///tmp/report(1)'],
  ['See file:///tmp/report((1)).', 'file:///tmp/report((1))'],
  ['See (file:///tmp/report).', 'file:///tmp/report']
])('preserves balanced path parentheses in %s', (text, url) => {
  const { container } = render(createElement(Chat, { text }))
  expect(get(container, 'a').getAttribute('href')).toBe(url)
  expect(container.textContent).toContain(text)
})

it('keeps chat size changes at the bottom only when the transcript was at the bottom', () => {
  const { container, rerender } = render(createElement(Chat, { text: 'Hello' }))
  const viewport = get(container, 'div[role="region"]')
  let height = 1000
  Object.defineProperties(viewport, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 400 }
  })
  viewport.scrollTop = 599.5
  act(() => viewport.dispatchEvent(new Event('scroll')))
  height = 1200
  rerender(createElement(Chat, { text: 'Hello', chatTextSize: 110 }))
  expect(viewport.scrollTop).toBe(800)
  viewport.scrollTop = 300
  act(() => viewport.dispatchEvent(new Event('scroll')))
  height = 1400
  rerender(createElement(Chat, { text: 'Hello', chatTextSize: 120 }))
  expect(viewport.scrollTop).toBe(300)
})

it('shows the line main returns when the link went to the built-in browser', async () => {
  const notice = t('chat.openedInBuiltInBrowser', { app: 'Electron', browser: 'Safari' })
  mockMoly({ openExternal: vi.fn(async () => notice) })
  const { container } = render(createElement(Chat, { text: 'file:///tmp/a.html' }))
  await click(get(container, 'a'))
  expect(get(container, 'span[role="status"]').textContent).toBe(notice)
  expect(container.querySelector('[role="alert"]')).toBeNull()
})
