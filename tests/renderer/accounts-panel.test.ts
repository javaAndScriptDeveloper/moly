import { stubScrollIntoView } from '../fixtures/dom'
// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaultState } from '../../src/main/store'
import { clockTime, resetTime } from '../../src/renderer/src/format'
import { plural, t } from '../../src/renderer/src/strings/t'
import { AccountUsageCard } from '../../src/renderer/src/components/AccountUsageCard'
import { AccountsPanel } from '../../src/renderer/src/components/AccountsPanel'
import { apply, startAccountLogin, useMoly } from '../../src/renderer/src/store'
import { render, button, click, change, flush, get, mockMoly } from '../fixtures/dom'
import type { AccountKind, LimitSnapshot, LoginPrompt, MolyApi } from '../../src/shared/types'

afterEach(() => vi.useRealTimers())

beforeEach(() => {
  mockMoly({
    checkAccounts: vi.fn(async () => []),
    openAccountLoginPage: vi.fn(async () => {}),
    submitAccountLoginCode: vi.fn(async () => {}),
    cancelAccountLogin: vi.fn(async () => {})
  })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => {}) }
  })
  useMoly.setState({
    settingsFocus: null,
    appError: null,
    accountLogin: null,
    accountLoginKind: null,
    accountLoginAccountId: null
  })
})
function panel(
  kind: AccountKind,
  prompt?: LoginPrompt,
  message?: string
): ReturnType<typeof render> {
  useMoly.setState({
    accountLoginKind: kind,
    accountLogin: { loginId: 'l1', status: 'waiting', prompt, message }
  })
  return render(createElement(AccountsPanel, { state: defaultState() }))
}
it("lists this computer's Claude and Codex sign-ins, with what they are for reachable by keyboard", () => {
  useMoly.setState({
    accountHealth: {
      'default:claude': {
        kind: 'claude',
        id: 'default:claude',
        state: 'ok',
        detail: null,
        checkedAt: '2026-12-02T10:00:00.000Z',
        email: 'me@example.com'
      },
      'default:codex': {
        kind: 'codex',
        id: 'default:codex',
        state: 'signed-out',
        detail: null,
        checkedAt: '2026-12-02T10:00:00.000Z'
      }
    }
  })
  const { container } = render(createElement(AccountsPanel, { state: defaultState() }))
  const claude = get(container, 'li[data-default-login="claude"]')
  expect(claude.textContent).toContain(t('accounts.defaultLogin'))
  expect(claude.textContent).toContain('me@example.com')
  expect(claude.textContent).toContain(t('accounts.signedIn'))
  const use = get(claude, 'span[aria-describedby]')
  expect(use.textContent).toBe(t('accounts.defaultLoginUse', { vendor: 'Claude' }))
  expect(use.tabIndex).toBe(0)
  const detail = document.getElementById(use.getAttribute('aria-describedby') ?? '')
  expect(detail?.getAttribute('role')).toBe('tooltip')
  expect(detail?.textContent).toBe(t('accounts.defaultLoginDetail', { vendor: 'Claude' }))
  const codex = get(container, 'li[data-default-login="codex"]')
  expect(codex.textContent).toContain(t('accounts.signedOut'))
  expect(codex.textContent).toContain(t('accounts.defaultSignedOut', { vendor: 'Codex' }))
  expect(codex.querySelector('button')).toBeNull()
  expect(container.querySelector('[data-default-login="grok"]')).toBeNull()
})
it('shows and copies the GitHub code and opens its page by login id', async () => {
  const { container } = panel('github', { code: 'ABCD-1234', pasteCode: false })
  expect(container.textContent).toContain('Code copied. Paste it on the GitHub page that opened.')
  expect(container.textContent).toContain('ABCD-1234')
  await click(button(container, 'Copy code'))
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('ABCD-1234')
  await click(button(container, 'Open GitHub'))
  expect(window.moly.openAccountLoginPage).toHaveBeenCalledWith('l1')
})
it('reveals Claude password field after fallback, submits once and clears it', async () => {
  const { container } = panel('claude', { code: null, pasteCode: true })
  expect(container.textContent).toContain('Use your browser to finish signing in.')
  expect(container.querySelector('input[aria-label="Code from the sign-in page"]')).toBeNull()
  await click(button(container, "Browser didn't open? Open the sign-in page"))
  expect(window.moly.openAccountLoginPage).toHaveBeenCalledWith('l1')
  const input = get(container, 'input[aria-label="Code from the sign-in page"]') as HTMLInputElement
  expect(input.autocomplete).toBe('off')
  expect(input.getAttribute('aria-label')).toBe('Code from the sign-in page')
  await change(input, 'ok#state')
  await click(button(container, 'Continue'))
  expect(window.moly.submitAccountLoginCode).toHaveBeenCalledWith('l1', 'ok#state')
  expect(input.value).toBe('')
})
it('Codex shows only a browser fallback and cancel', async () => {
  const { container } = panel('codex', { code: null, pasteCode: false })
  await click(button(container, "Browser didn't open? Open the sign-in page"))
  expect(container.querySelector('input[aria-label="Code from the sign-in page"]')).toBeNull()
  await click(button(container, 'Cancel'))
  expect(window.moly.cancelAccountLogin).toHaveBeenCalledWith('l1')
})
it('shows waiting warnings and starting text before the prompt', () => {
  const { container } = panel('github', undefined, 'Could not open the browser')
  expect(container.textContent).toContain('Starting sign-in…')
  expect(container.textContent).toContain('Could not open the browser')
})
it('clears the Claude code even when submission fails and reports the safe error', async () => {
  vi.mocked(window.moly.submitAccountLoginCode).mockRejectedValue(
    new Error('Could not pass the code to claude')
  )
  const { container } = panel('claude', { code: null, pasteCode: true })
  await click(button(container, "Browser didn't open? Open the sign-in page"))
  const input = get(container, 'input[aria-label="Code from the sign-in page"]') as HTMLInputElement
  await change(input, 'ok#state')
  await click(button(container, 'Continue'))
  expect(input.value).toBe('')
  expect(useMoly.getState().appError).toContain('Could not pass the code')
})

it.each([false, true])(
  'disables Remove during setup and CLI sign-in (confirming=%s)',
  async (confirming) => {
    const start = Promise.withResolvers<{ loginId: string }>()
    mockMoly({
      checkAccounts: vi.fn(async () => []),
      startAccountLogin: vi.fn(() => start.promise),
      removeAccount: vi.fn()
    })
    const state = defaultState()
    state.aiAccounts = ['c1', 'c2'].map((id) => ({
      id,
      vendor: 'claude',
      label: id,
      email: null,
      configDir: `/accounts/${id}`,
      createdAt: ''
    }))
    const { container } = render(createElement(AccountsPanel, { state }))
    const rows = container.querySelectorAll('li[data-account-id]:not([data-default-login])')
    if (confirming) await click(button(rows[0], 'Remove'))
    act(() => startAccountLogin('claude', { accountId: 'c1' }))
    const remove = button(rows[0], 'Remove')
    expect(remove.disabled).toBe(true)
    expect(remove.title).toBe('Finish signing in to this account before removing it')
    expect(button(rows[1], 'Remove').disabled).toBe(false)
    expect(rows[0].textContent).toContain('Signing in…')
    expect(rows[1].textContent).not.toContain('Signing in…')
    act(() => apply({ type: 'login-status', loginId: 'l1', status: 'waiting' }))
    expect(remove.disabled).toBe(true)
    expect(rows[0].textContent).toContain('Signing in…')
    expect(rows[1].textContent).not.toContain('Signing in…')
    await click(remove)
    expect(window.moly.removeAccount).not.toHaveBeenCalled()
    act(() => apply({ type: 'login-status', loginId: 'l1', status: 'cancelled' }))
    expect(remove.disabled).toBe(false)
    expect(rows[0].textContent).not.toContain('Signing in…')
    start.resolve({ loginId: 'l1' })
  }
)

it.each(['claude', 'codex'] as const)(
  'offers sign in again for an existing %s duplicate',
  async (kind) => {
    mockMoly({
      checkAccounts: vi.fn(async () => []),
      startAccountLogin: vi.fn(async () => ({ loginId: 'l2' }))
    })
    const { container } = panel(kind)
    act(() =>
      apply({
        type: 'login-status',
        loginId: 'l1',
        status: 'failed',
        message: 'Already added as Work',
        existingAccountId: 'existing'
      })
    )
    expect(container.textContent).toContain('Already added as Work')
    await click(button(container, 'Sign in again'))
    expect(window.moly.startAccountLogin).toHaveBeenCalledWith(kind, { accountId: 'existing' })
  }
)

it.each(['existing', 'default:claude'])(
  'scrolls to and highlights %s from the Board',
  async (accountId) => {
    const scrollIntoView = stubScrollIntoView()
    {
      const state = defaultState()
      state.aiAccounts = [
        {
          id: 'existing',
          vendor: 'claude',
          label: 'Work',
          email: null,
          configDir: '/a',
          createdAt: ''
        }
      ]
      useMoly.setState({
        settingsFocus: { accountId },
        accountHealth: {
          existing: {
            id: 'existing',
            kind: 'claude',
            state: 'signed-out',
            checkedAt: '',
            detail: null
          }
        }
      })
      const { container } = render(createElement(AccountsPanel, { state }))
      const target = get(container, `li[data-account-id="${accountId}"]`)
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
      expect(scrollIntoView.mock.instances[0]).toBe(target)
      expect(target.classList.contains('outline')).toBe(true)
      expect(document.activeElement).toBe(target)
      if (accountId === 'existing') {
        mockMoly({ startAccountLogin: vi.fn(async () => ({ loginId: 'login' })) })
        await click(button(target, 'Sign in again'))
        expect(window.moly.startAccountLogin).toHaveBeenCalledWith('claude', {
          accountId: 'existing'
        })
      }
    }
  }
)

it('adds Linear keys through the shared account list and displays workspace and email', async () => {
  const state = defaultState()
  state.linearAccounts = [
    {
      id: 'linear',
      label: 'Work workspace',
      email: 'operator@example.test',
      secretRef: 'ref',
      createdAt: ''
    }
  ]
  const add = vi.fn().mockRejectedValue(new Error('Linear rejected this API key'))
  mockMoly({ addLinearAccount: add, removeLinearAccount: vi.fn().mockResolvedValue(state) })
  const view = render(createElement(AccountsPanel, { state }))
  const group = view.container.querySelector<HTMLElement>('section[aria-label="Linear"]')
  if (!group) throw new Error('Missing Linear section')
  expect(group.textContent).not.toContain('Signed in')
  expect(group.querySelector('[aria-label="Done"]')).toBeNull()
  expect(group.textContent).toContain('Work workspace')
  expect(group.textContent).toContain('operator@example.test')
  const input = get(group, 'input')
  expect(input.type).toBe('password')
  await change(input, 'fixture-key')
  await click(button(group, 'Add account'))
  expect(add).toHaveBeenCalledExactlyOnceWith('fixture-key')
  expect(input.value).toBe('')
  expect(group.querySelector('[role="alert"]')?.textContent).toBe('Linear rejected this API key')
  await click(button(group, 'Remove'))
  await click(button(group, 'Remove'))
  expect(window.moly.removeLinearAccount).toHaveBeenCalledExactlyOnceWith('linear')
})

it('adds a Jira site with address, email and token, keeping only the token out after a send', async () => {
  const state = defaultState()
  state.jiraAccounts = [
    {
      id: 'jira',
      label: 'team.atlassian.net',
      site: 'https://team.atlassian.net',
      email: 'operator@example.test',
      secretRef: 'ref',
      createdAt: ''
    }
  ]
  const add = vi.fn().mockRejectedValue(new Error('Jira rejected this email or API token'))
  mockMoly({ addJiraAccount: add, removeJiraAccount: vi.fn().mockResolvedValue(state) })
  const view = render(createElement(AccountsPanel, { state }))
  const group = view.container.querySelector<HTMLElement>('section[aria-label="Jira"]')
  if (!group) throw new Error('Missing Jira section')
  expect(group.textContent).toContain('team.atlassian.net')
  expect(group.textContent).toContain('operator@example.test')
  const field = (name: string): HTMLInputElement => get(group, `input[aria-label="${name}"]`)
  const [site, email, token] = [
    'jira.accounts.site',
    'jira.accounts.email',
    'jira.accounts.token'
  ].map((name) => field(t(name as Parameters<typeof t>[0])))
  expect(token.type).toBe('password')
  await change(site, 'https://team.atlassian.net')
  await change(email, 'operator@example.test')
  expect(button(group, 'Add account').disabled).toBe(true)
  await change(token, 'fixture-token')
  await click(button(group, 'Add account'))
  expect(add).toHaveBeenCalledExactlyOnceWith(
    'https://team.atlassian.net',
    'operator@example.test',
    'fixture-token'
  )
  expect([site.value, email.value, token.value]).toEqual([
    'https://team.atlassian.net',
    'operator@example.test',
    ''
  ])
  expect(group.querySelector('[role="alert"]')?.textContent).toBe(
    'Jira rejected this email or API token'
  )
  await click(button(group, 'Remove'))
  expect(group.textContent).toContain(t('jira.accounts.removeConfirm'))
  await click(button(group, 'Remove'))
  expect(window.moly.removeJiraAccount).toHaveBeenCalledExactlyOnceWith('jira')
})

async function key(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }))
  })
}

function renamePanel(): ReturnType<typeof render> {
  const state = defaultState()
  state.aiAccounts = [
    {
      id: 'c1',
      vendor: 'claude',
      label: 'Claude 1',
      email: 'a@x.test',
      configDir: '/fake',
      createdAt: ''
    }
  ]
  function Connected(): React.JSX.Element {
    const current = useMoly((store) => store.state)
    return createElement(AccountsPanel, { state: current ?? state })
  }
  useMoly.setState({ state })
  mockMoly({
    renameAccount: vi.fn(async (_vendor: string, id: string, name: string) => {
      const next = structuredClone(state)
      next.aiAccounts[0].label = name.trim()
      expect(id).toBe('c1')
      apply({ type: 'state', state: next })
      return next
    })
  })
  return render(createElement(Connected))
}

it('renames on Enter, cancels on Escape, and keeps the email visible', async () => {
  const { container } = renamePanel()
  await click(button(container, 'Claude 1'))
  let input = get(container, 'input[aria-label="Account name"]')
  expect(document.activeElement).toBe(input)
  await change(input, 'Discard')
  await key(input, 'Escape')
  expect(window.moly.renameAccount).not.toHaveBeenCalled()
  await click(button(container, 'Claude 1'))
  input = get(container, 'input[aria-label="Account name"]')
  await change(input, 'Work')
  await key(input, 'Enter')
  expect(window.moly.renameAccount).toHaveBeenCalledWith('claude', 'c1', 'Work')
  expect(button(container, 'Work')).toBeDefined()
  expect(container.textContent).toContain('a@x.test')
})

it('keeps the editor open and explains empty and duplicate names', async () => {
  const { container } = renamePanel()
  await click(button(container, 'Claude 1'))
  const input = get(container, 'input[aria-label="Account name"]')
  vi.mocked(window.moly.renameAccount).mockRejectedValueOnce(new Error('Enter an account name.'))
  await change(input, '  ')
  await key(input, 'Enter')
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Enter an account name.')
  expect(window.moly.renameAccount).toHaveBeenCalledWith('claude', 'c1', '  ')
  vi.mocked(window.moly.renameAccount).mockRejectedValue(
    new Error('Another account for this agent already uses that name.')
  )
  await change(input, 'Taken')
  await key(input, 'Enter')
  expect(container.textContent).toContain('Another account for this agent already uses that name.')
  expect(input.value).toBe('Taken')
  await key(input, 'Escape')
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('shows the window switch for Claude only, next start, verified status and the new-account default', async () => {
  const state = defaultState()
  state.aiAccounts = ['claude', 'codex', 'grok'].map((vendor) => ({
    id: vendor,
    vendor: vendor as 'claude' | 'codex' | 'grok',
    label: vendor,
    email: null,
    configDir: `/${vendor}`,
    createdAt: '',
    startWindow: true
  }))
  mockMoly({
    setAccountWindowStart: vi.fn(async () => state),
    updateSettings: vi.fn(async () => state)
  })
  useMoly.setState({
    limits: [
      {
        accountId: 'claude',
        fiveHour: { usedPct: 0, resetsAt: '2099-11-14T11:02:00Z' },
        weekly: null,
        fetchedAt: '',
        source: 'oauth-usage',
        stale: false,
        windowStart: { startedAt: '2099-11-14T06:02:00Z', resetsAt: '2099-11-14T11:02:00Z' }
      }
    ]
  })
  const { container } = render(createElement(AccountsPanel, { state }))
  const switches = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
  expect(switches).toHaveLength(2)
  expect(switches.some((item) => item.closest('[data-account-id="codex"]'))).toBe(false)
  expect(container.textContent).not.toContain('Next start ')
  expect(container.textContent).toContain('Started\u00a0')
  const accountSwitch = switches.find((item) => item.closest('[data-account-id="claude"]'))
  expect(accountSwitch).toBeDefined()
  if (accountSwitch) await click(accountSwitch)
  expect(window.moly.setAccountWindowStart).toHaveBeenCalledWith('claude', false)
  const defaultSwitch = switches.find(
    (item) => item.getAttribute('aria-label') === 'On for new accounts'
  )
  expect(defaultSwitch?.getAttribute('aria-checked')).toBe('true')
  if (defaultSwitch) await click(defaultSwitch)
  expect(window.moly.updateSettings).toHaveBeenCalledWith({ startWindowForNewAccounts: false })
})

it('shows the exact next start, updates with the current clock, and hides expired verification', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 14, 11, 1))
  try {
    const state = defaultState()
    state.aiAccounts = [
      {
        id: 'a',
        vendor: 'claude',
        label: 'Work',
        email: null,
        configDir: '/fake',
        createdAt: '',
        startWindow: true
      }
    ]
    const reset = new Date(2026, 10, 14, 11, 2).toISOString()
    const snapshot = {
      accountId: 'a',
      fiveHour: { usedPct: 0, resetsAt: reset },
      weekly: null,
      fetchedAt: new Date(2026, 10, 14, 6, 2).toISOString(),
      source: 'oauth-usage' as const,
      stale: false
    }
    useMoly.setState({ limits: [snapshot] })
    const { container } = render(createElement(AccountsPanel, { state }))
    const row = get(container, 'li[data-account-id="a"]')
    expect.soft(row.textContent).toContain('Next start 11:02')
    const toggle = get(row, 'button[role="switch"]')
    expect.soft(toggle.getAttribute('aria-label')).toBe('Auto-start the 5-hour limit')
    expect.soft(row.textContent).toContain('Auto-start the 5-hour limit')
    expect.soft(toggle.parentElement?.classList.contains('ml-6')).toBe(true)
    expect.soft(row.classList.contains('items-start')).toBe(true)
    expect.soft(row.children[1].classList.contains('min-h-6')).toBe(true)
    const defaultToggle = get(container, 'button[aria-label="On for new accounts"]')
    expect
      .soft(defaultToggle.parentElement?.parentElement?.classList.contains('justify-between'))
      .toBe(true)
    act(() =>
      useMoly.setState({
        limits: [
          {
            ...snapshot,
            windowStart: { startedAt: snapshot.fetchedAt, resetsAt: reset }
          }
        ]
      })
    )
    expect.soft(row.textContent).toContain('Started\u00a006:02 · resets\u00a011:02')
    expect.soft(row.textContent).not.toContain('Next start')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect.soft(row.textContent).not.toContain('Started\u00a0')
    expect.soft(row.textContent).toContain('Next start now')
    act(() => useMoly.setState({ limits: [] }))
    expect.soft(row.textContent).not.toContain('Next start')
    expect.soft(row.textContent).not.toContain('Started\u00a0')
    act(() =>
      useMoly.setState({
        limits: [
          {
            ...snapshot,
            fiveHour: { usedPct: 20, resetsAt: null }
          }
        ]
      })
    )
    expect.soft(row.textContent).not.toContain('Next start')
  } finally {
    vi.useRealTimers()
  }
})

it('keeps window startup notices out of usage cards', () => {
  const { container } = render(
    createElement(AccountUsageCard, {
      vendor: 'claude',
      snapshot: {
        accountId: 'a',
        fiveHour: null,
        weekly: null,
        fetchedAt: '',
        stale: false,
        source: 'oauth-usage',
        windowStart: { error: 'Model discovery failed' }
      }
    })
  )
  expect(container.textContent).not.toContain('Model discovery failed')
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('shows a reached window as reached and a window whose reset passed as not started', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2099-11-16T15:30:00Z'))
    const { container } = render(
      createElement(AccountUsageCard, {
        vendor: 'claude',
        snapshot: {
          accountId: 'a',
          fiveHour: { usedPct: 100, resetsAt: '2099-11-16T17:10:00Z' },
          weekly: { usedPct: 100, resetsAt: '2099-11-16T15:02:00Z' },
          fetchedAt: '2099-11-16T13:40:00Z',
          stale: true,
          source: 'live-event'
        }
      })
    )
    const text = container.textContent ?? ''
    expect(text).toContain(t('limits.reachedReset', { time: resetTime('2099-11-16T17:10:00Z') }))
    expect(text).toContain(t('limits.resetAt', { time: resetTime('2099-11-16T15:02:00Z') }))
    expect(text).toContain(t('limits.asOf', { time: clockTime('2099-11-16T13:40:00Z') }))
    expect(text).not.toContain(t('limits.unavailable'))
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['claude', 'signed-out', true],
  ['codex', 'signed-out', true],
  ['claude', 'ok', false],
  ['grok', 'signed-out', false]
] as const)('%s account %s: usage notice shown is %s', (vendor, state, shown) => {
  const signedOutSince = '2026-11-16T10:30:00.000Z'
  const base = defaultState()
  useMoly.setState({
    accountHealth: {
      a1: { id: 'a1', kind: vendor, state, checkedAt: '', detail: null, signedOutSince }
    }
  })
  const { container } = render(
    createElement(AccountsPanel, {
      state: {
        ...base,
        aiAccounts: [
          { id: 'a1', vendor, label: 'Work', email: null, configDir: '/a', createdAt: '' }
        ]
      }
    })
  )
  const text = get(container, 'li[data-account-id="a1"]').textContent ?? ''
  expect(text.includes(t('accounts.usageNotRead'))).toBe(shown)
  expect(text.includes(t('accounts.signedOutSince', { time: clockTime(signedOutSince) }))).toBe(
    shown
  )
  expect(text.includes(t('accounts.signInAgain'))).toBe(state === 'signed-out')
})

function meteredPanel(
  snapshot: Partial<LimitSnapshot>,
  options: { signedOut?: boolean; startWindow?: boolean } = {}
): ReturnType<typeof render> {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-14T10:00:00Z'))
  const state = defaultState()
  state.aiAccounts = [
    {
      id: 'a',
      vendor: 'claude',
      label: 'Work',
      email: null,
      configDir: '/fake',
      createdAt: '',
      startWindow: options.startWindow ?? true
    }
  ]
  useMoly.setState({
    limits: [
      {
        accountId: 'a',
        fiveHour: { usedPct: 34, resetsAt: '2099-11-14T17:10:00Z' },
        weekly: { usedPct: 61, resetsAt: '2099-11-17T09:00:00Z' },
        fetchedAt: new Date().toISOString(),
        source: 'oauth-usage',
        stale: false,
        ...snapshot
      }
    ],
    accountHealth: {
      a: {
        kind: 'claude',
        id: 'a',
        state: options.signedOut ? 'signed-out' : 'ok',
        detail: null,
        checkedAt: ''
      }
    }
  })
  return render(createElement(AccountsPanel, { state }))
}

it('shows an account row its limits, when usage was read, and the box above the list', () => {
  const { container } = meteredPanel({})
  const row = get(container, 'li[data-account-id="a"]')
  expect(row.textContent).toContain('5h34% · resets')
  expect(row.textContent).toContain('Week61% · resets')
  expect(row.textContent).toContain('read just now')
  expect(row.querySelectorAll('[role="meter"]')).toHaveLength(2)
  expect(container.textContent).toContain('Auto-start the 5-hour limit')
  expect(container.textContent).toContain(t('limits.autoStartSummary'))
  expect(button(container, 'On for new accounts').getAttribute('role')).toBe('switch')
  expect(container.textContent).toContain('Usage is read every 15 min')
  expect(container.textContent).toContain('Sign-in is checked every 15 min')
  expect(container.textContent).not.toMatch(/\bwindow\b/i)
})

it('shows the 14-day chart under the limit rows and reads it again only for a new reading', async () => {
  const nowS = Date.parse('2026-11-14T10:00:00Z') / 1000
  const readLimitHistory = vi.fn(async () => ({
    fiveHour: [[nowS - 3600, 34, null]],
    weekly: [[nowS - 86_400, 61, null]]
  }))
  mockMoly({ readLimitHistory })
  const { container } = meteredPanel({})
  await flush()
  const row = get(container, 'li[data-account-id="a"]')
  const chart = row.querySelector('svg[role="img"]')
  expect(chart?.getAttribute('aria-label')).toBe(
    plural('limits.history.summary', 14, { account: 'Work', lines: '5h 34%, Week 61%' })
  )
  expect(chart && row.querySelector('[role="meter"]')?.compareDocumentPosition(chart)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  )
  expect(readLimitHistory).toHaveBeenCalledWith('a')
  await act(async () => useMoly.setState({ accountLoginAccountId: null }))
  expect(readLimitHistory).toHaveBeenCalledTimes(1)
  await act(async () =>
    useMoly.setState((store) => ({
      limits: store.limits.map((snapshot) => ({ ...snapshot, fetchedAt: '2026-11-14T10:05:00Z' }))
    }))
  )
  expect(readLimitHistory).toHaveBeenCalledTimes(2)
})

it('gives Claude and Codex accounts the chart and Grok none', async () => {
  const readLimitHistory = vi.fn<MolyApi['readLimitHistory']>(async () => ({}))
  mockMoly({ readLimitHistory })
  const state = defaultState()
  state.aiAccounts = (['claude', 'codex', 'grok'] as const).map((vendor) => ({
    id: vendor,
    vendor,
    label: vendor,
    email: null,
    configDir: `/${vendor}`,
    createdAt: ''
  }))
  const { container } = render(createElement(AccountsPanel, { state }))
  await flush()
  const empty = plural('limits.history.empty', 14)
  expect(get(container, 'li[data-account-id="claude"]').textContent).toContain(empty)
  expect(get(container, 'li[data-account-id="codex"]').textContent).toContain(empty)
  expect(get(container, 'li[data-account-id="grok"]').textContent).not.toContain(empty)
  expect(readLimitHistory.mock.calls.map(([id]) => id).sort()).toEqual(['claude', 'codex'])
})

it('says when the 14-day history cannot be read', async () => {
  mockMoly({ readLimitHistory: vi.fn(async () => Promise.reject(new Error('disk gone'))) })
  const { container } = meteredPanel({})
  await flush()
  expect(get(container, 'li[data-account-id="a"]').textContent).toContain(
    t('limits.history.readFailed', { message: 'disk gone' })
  )
})

it('says why a read failed and Retry reads at once', async () => {
  mockMoly({ refreshLimits: vi.fn(async () => null) })
  const { container } = meteredPanel({
    readFailure: 'refused',
    nextReadAt: '2026-11-14T10:02:00Z'
  })
  const row = get(container, 'li[data-account-id="a"]')
  expect(row.textContent).toContain(
    'Usage unavailable. The provider refused this request. Next try in 2 min.'
  )
  await click(button(row, 'Retry'))
  expect(window.moly.refreshLimits).toHaveBeenCalledWith('a')
})

it('offers Sign in again for that account when its usage read was rejected', async () => {
  mockMoly({
    refreshLimits: vi.fn(async () => null),
    startAccountLogin: vi.fn(async () => ({ loginId: 'login' }))
  })
  const { container } = meteredPanel({ readFailure: 'unauthorized' })
  const row = get(container, 'li[data-account-id="a"]')
  expect(row.textContent).toContain('Usage unavailable. Please sign in again.')
  button(row, 'Retry')
  await click(button(row, 'Sign in again'))
  expect(window.moly.startAccountLogin).toHaveBeenCalledWith('claude', { accountId: 'a' })
  expect(button(row, 'Sign in again').disabled).toBe(true)
})

it('shows one Sign in again when a rejected account is also signed out', () => {
  const { container } = meteredPanel({ readFailure: 'unauthorized' }, { signedOut: true })
  button(get(container, 'li[data-account-id="a"]'), 'Sign in again')
})

it('disables the auto-start and shows no failure while the account is signed out', () => {
  const { container } = meteredPanel({ readFailure: 'error' }, { signedOut: true })
  const row = get(container, 'li[data-account-id="a"]')
  expect(get(row, 'button[role="switch"]').disabled).toBe(true)
  expect(row.textContent).toContain('Usage is not read while this account is signed out')
  expect(row.textContent).not.toContain('Next try')
  expect(row.querySelectorAll('[role="meter"]')).toHaveLength(0)
})

it('says the next start waits while usage cannot be read', () => {
  const { container } = meteredPanel({
    fiveHour: { usedPct: 0, resetsAt: null },
    readFailure: 'error'
  })
  expect(get(container, 'li[data-account-id="a"]').textContent).toContain(
    'Next start when usage can be read'
  )
})
