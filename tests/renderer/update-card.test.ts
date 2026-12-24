// @vitest-environment jsdom
import { act, createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { defaultState } from '../../src/main/store'
import { UpdateCard } from '../../src/renderer/src/components/UpdateCard'
import { useMoly } from '../../src/renderer/src/store'
import { plural, t } from '../../src/renderer/src/strings/t'
import type { CliUpdate, MolyEvent } from '../../src/shared/types'
import { NO_READ_ERRORS } from '../fixtures/cli-check'
import { button, click, flush, get, mockMoly, render } from '../fixtures/dom'

async function shown(
  api: object,
  state = defaultState()
): Promise<{ container: HTMLElement; emit: (event: MolyEvent) => void; unmount: () => void }> {
  const handlers = new Set<(event: MolyEvent) => void>()
  mockMoly({
    onEvent: (handler: (event: MolyEvent) => void) => {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    ...api
  })
  const { container, unmount } = render(createElement(UpdateCard, { state }))
  await flush()
  return {
    container,
    emit: (event) => act(() => handlers.forEach((handler) => handler(event))),
    unmount: () => {
      unmount()
      expect(handlers.size).toBe(0)
    }
  }
}

function saveUpdates(claude: Partial<CliUpdate>): void {
  const { cliUpdates } = defaultState()
  useMoly.setState({
    cliUpdateStatus: {
      updates: { ...cliUpdates, claude: { ...cliUpdates.claude, ...claude } },
      running: [],
      updating: []
    }
  })
}

it('updates, puts off and retries a CLI update from the card', async () => {
  const updateCli = vi.fn(async () => {})
  const postponeCliUpdate = vi.fn(async () => {})
  saveUpdates({ installed: '2.1.353', latest: '2.1.357' })
  const { container } = await shown({ updateCli, postponeCliUpdate })

  await click(button(container, t('updateCard.update')))
  expect(updateCli).toHaveBeenCalledWith('claude')
  await click(button(container, t('updateCard.later')))
  expect(postponeCliUpdate).toHaveBeenCalledWith('claude')

  act(() =>
    saveUpdates({
      installed: '2.1.353',
      latest: '2.1.357',
      failure: { at: '2026-12-23T08:00:00.000Z', reason: 'npm failed', duringUpdate: true }
    })
  )
  expect(container.textContent).toContain('npm failed')
  await click(button(container, t('updateCard.tryAgain')))
  expect(updateCli).toHaveBeenCalledTimes(2)
})

it('starts the self-check after an update, leads a failed one to About and can be closed', async () => {
  const runSelfCheck = vi.fn(async () => {})
  const updateSettings = vi.fn(async () => {})
  const cliCheck = {
    current: { claude: '2', codex: '1', grok: null },
    readErrors: NO_READ_ERRORS,
    verified: { claude: '1', codex: '1' },
    state: 'unverified' as const,
    results: []
  }
  useMoly.setState({ cliUpdateStatus: null, cliCheck })
  const { container } = await shown({ runSelfCheck, updateSettings })

  await click(button(container, t('updateCard.check')))
  expect(runSelfCheck).toHaveBeenCalledOnce()
  await click(button(container, t('common.close')))
  expect(updateSettings).toHaveBeenCalledWith({ cliNoticeClosed: { claude: '2', codex: null } })

  const results = [{ id: 'limit-event', ok: false, detail: 'no event' }]
  act(() => useMoly.setState({ cliCheck: { ...cliCheck, results } }))
  await click(button(container, t('updateCard.checkFailed')))
  expect(useMoly.getState().settingsView).toBe('about')
})

it('restarts into a Moly update, retries a failed one and follows its events', async () => {
  useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
  const softRestart = vi.fn(async () => {})
  const retryMolyUpdate = vi.fn(async () => {})
  const postponeMolyUpdate = vi.fn(async () => {})
  const ready = { shortCommit: 'bbbbbbb', tasks: 3, failure: null }
  const { container, emit, unmount } = await shown({
    readyUpdate: async () => ready,
    softRestart,
    retryMolyUpdate,
    postponeMolyUpdate
  })

  await click(button(container, t('updateCard.restart')))
  expect(softRestart).toHaveBeenCalledOnce()
  await click(button(container, t('updateCard.later')))
  expect(postponeMolyUpdate).toHaveBeenCalledWith('bbbbbbb')

  emit({ type: 'restart-state', running: 'restart' })
  expect(container.textContent).toContain(t('restart.restarting'))
  expect(container.querySelector('button')).toBeNull()
  emit({ type: 'restart-state', running: null })

  emit({ type: 'update-ready', update: { ...ready, failure: 'no space left' } })
  await click(button(container, t('updateCard.tryAgain')))
  expect(retryMolyUpdate).toHaveBeenCalledOnce()

  emit({ type: 'update-ready', update: null })
  expect(container.textContent).toBe('')
  emit({ type: 'installed-build', version: 'ccccccc' })
  expect(container.textContent).toContain('Moly ccccccc is ready')
  unmount()
})

it('keeps an event that lands before the first read', async () => {
  useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
  const read = Promise.withResolvers<string | null>()
  const { container, emit } = await shown({ installedVersion: () => read.promise })
  emit({ type: 'installed-build', version: 'ccccccc' })
  await act(async () => read.resolve('bbbbbbb'))
  expect(container.textContent).toContain('Moly ccccccc is ready')
})

it('offers a downloaded release and retries a failed one', async () => {
  useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
  const softRestart = vi.fn(async () => {})
  const retryMolyUpdate = vi.fn(async () => {})
  const version = '0.1.3'
  const check = { state: 'done' } as const
  const { container, emit } = await shown({
    releaseUpdate: async () => ({
      check,
      found: { version, changelog: null, state: 'downloaded' }
    }),
    softRestart,
    retryMolyUpdate
  })
  expect(container.textContent).toContain('Moly 0.1.3 is ready')
  await click(button(container, t('updateCard.restart')))
  expect(softRestart).toHaveBeenCalledOnce()

  const found = { version, state: 'install-failed', reason: 'it did not finish.' } as const
  emit({ type: 'release-update', update: { check, found } })
  expect(container.textContent).toContain('it did not finish.')
  await click(button(container, t('updateCard.tryAgain')))
  expect(retryMolyUpdate).toHaveBeenCalledOnce()
})

describe('the changes of a Moly version', () => {
  const changelog = `## 0.1.4 · 2027-01-03
### New
- **Main.**
### Fixed
- Mended.
## 0.1.3 · 2027-01-02
- Older.
`
  const about = { version: '0.1.2', release: true, canGoBack: false, builtAt: '', changelog }
  const allChanges = plural('updateCard.allChanges', 3)

  async function offered(softRestart = vi.fn(async () => {})): Promise<HTMLElement> {
    useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
    const found = { version: '0.1.4', changelog, state: 'downloaded' }
    const { container } = await shown({
      getAbout: async () => about,
      releaseUpdate: async () => ({ check: { state: 'done' }, found }),
      softRestart
    })
    return container
  }

  it('lists the main ones on the card and every one in the window', async () => {
    const container = await offered()
    expect(container.textContent).toContain('Main.')
    expect(container.textContent).not.toContain('Mended.')
    await click(button(container, allChanges))
    const window = get(container, 'dialog')
    expect(window.open).toBe(true)
    expect(window.textContent).toContain(t('updateCard.whatsNewIn', { version: '0.1.4' }))
    for (const text of ['Main.', 'Mended.', '0.1.3', 'Older.'])
      expect(window.textContent).toContain(text)
  })

  it.each<[string, (window: HTMLDialogElement) => void]>([
    ['the cross', (window) => get(get(window, 'header'), 'button').click()],
    ['Close', (window) => button(get(window, 'footer'), t('common.close')).click()],
    // Esc and a click outside both arrive as cancel.
    ['Esc', (window) => window.dispatchEvent(new Event('cancel', { cancelable: true }))]
  ])('returns to the card and its link by %s', async (_, close) => {
    const container = await offered()
    const link = button(container, allChanges)
    link.focus()
    await click(link)
    const window = get(container, 'dialog')
    button(window, t('updateCard.restart')).focus()
    await act(async () => close(window))
    expect(container.querySelector('dialog')).toBeNull()
    expect(document.activeElement).toBe(link)
  })

  it('shows only the link beside an agent update', async () => {
    const container = await offered()
    act(() => saveUpdates({ installed: '2.1.353', latest: '2.1.357' }))
    expect(container.textContent).not.toContain('Main.')
    expect(button(container, allChanges)).toBeDefined()
  })

  it('leaves the open window as it is when a newer release turns up', async () => {
    useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
    const check = { state: 'done' } as const
    const { container, emit } = await shown({
      getAbout: async () => about,
      releaseUpdate: async () => ({
        check,
        found: { version: '0.1.4', changelog, state: 'downloaded' }
      })
    })
    await click(button(container, allChanges))
    const next = { version: '0.1.5', changelog: `## 0.1.5 · 2027-01-04\n- Next.\n${changelog}` }
    for (const state of ['downloading', 'downloaded'] as const) {
      emit({ type: 'release-update', update: { check, found: { ...next, state } } })
      const window = get(container, 'dialog')
      expect(window.textContent).toContain(t('updateCard.whatsNewIn', { version: '0.1.4' }))
      expect(window.textContent).not.toContain('Next.')
      // It would restart into another version, or into none.
      expect(window.textContent).not.toContain(t('updateCard.restart'))
    }
  })

  it('restarts from the window', async () => {
    const softRestart = vi.fn(async () => {})
    const container = await offered(softRestart)
    await click(button(container, allChanges))
    await click(button(get(container, 'dialog'), t('updateCard.restart')))
    expect(softRestart).toHaveBeenCalledOnce()
    expect(container.querySelector('dialog')).toBeNull()
  })

  it('shows the same window without a restart once updated, until the card is closed', async () => {
    useMoly.setState({ cliUpdateStatus: null, cliCheck: null })
    const closeMolyUpdatedCard = vi.fn(async () => {})
    const { container } = await shown(
      { getAbout: async () => ({ ...about, version: '0.1.4' }), closeMolyUpdatedCard },
      { ...defaultState(), ranRelease: { version: '0.1.4', updatedFrom: '0.1.2' } }
    )
    expect(container.textContent).toContain('You’re on Moly 0.1.4')
    await click(button(container, allChanges))
    const window = get(container, 'dialog')
    expect(window.textContent).toContain('Older.')
    expect(window.textContent).not.toContain(t('updateCard.restart'))
    await click(button(get(window, 'footer'), t('common.close')))
    await click(button(container, t('common.close')))
    expect(closeMolyUpdatedCard).toHaveBeenCalledOnce()
  })
})
