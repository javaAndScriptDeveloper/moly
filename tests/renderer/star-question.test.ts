// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { StarQuestion } from '../../src/renderer/src/components/StarQuestion'
import { dialogOpen } from '../../src/renderer/src/dom'
import { useMoly } from '../../src/renderer/src/store'
import { t } from '../../src/renderer/src/strings/t'
import type { StarScene } from '../../src/shared/star-scenes'
import type { GithubAccount, StarOffer } from '../../src/shared/types'
import { button, click, flush, get, mockMoly, render, stubMatchMedia } from '../fixtures/dom'

const account = (login: string): GithubAccount => ({
  id: login,
  login,
  ghConfigDir: '',
  createdAt: ''
})
const HOME = [account('home')]
const dialog = (): Element | null => document.querySelector('dialog.star-dialog')
// The flush first, so an answer from main is in before time passes.
const wait = async (ms = 1000): Promise<void> => {
  await flush()
  await act(async () => void vi.advanceTimersByTime(ms))
}
// jsdom never matches :active, so a held pointer is stubbed.
function holdPointer(): () => void {
  const matches = vi
    .spyOn(document.documentElement, 'matches')
    .mockImplementation((selector) => selector === ':active')
  return () => matches.mockRestore()
}

const offerOf = (accountIds: string[], scene: StarScene = 'medal'): StarOffer => ({
  accountIds,
  scene
})

function mockStar(offer: StarOffer | null = offerOf(['home'])): {
  offerStar: Mock<() => Promise<StarOffer | null>>
  starShown: Mock<(scene: StarScene) => Promise<void>>
  giveStar: Mock<(id: string) => Promise<void>>
} {
  const api = {
    offerStar: vi.fn(async (): Promise<StarOffer | null> => offer),
    starShown: vi.fn<(scene: StarScene) => Promise<void>>(async () => {}),
    giveStar: vi.fn<(id: string) => Promise<void>>(async () => {})
  }
  mockMoly(api)
  return api
}

// jsdom has no AnimationEvent, so React listens for the prefixed name.
function endAnimation(selector: string, animationName: string): void {
  const event = Object.assign(new Event('webkitAnimationEnd', { bubbles: true }), { animationName })
  act(() => void document.querySelector(selector)?.dispatchEvent(event))
}

// jsdom has no animations.
function stubAnimate(animate: () => { cancel: () => void }): void {
  Object.defineProperty(SVGElement.prototype, 'animate', { configurable: true, value: animate })
}

function mount(element: string): HTMLElement {
  const node = document.createElement(element)
  document.body.append(node)
  return node
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  useMoly.setState({ starOffer: null, shownStarOffer: null })
  stubMatchMedia(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(SVGElement.prototype, 'animate')
  document.body.replaceChildren()
})

it('opens when an account is connected and gives the star from the chosen one', async () => {
  const api = mockStar(offerOf(['home', 'work']))
  api.giveStar.mockRejectedValueOnce(new Error('refused'))
  const { rerender } = render(createElement(StarQuestion, { accounts: [] }))
  await flush()
  expect(api.offerStar).not.toHaveBeenCalled()

  rerender(createElement(StarQuestion, { accounts: [account('home'), account('work')] }))
  await wait()
  expect(api.starShown.mock.calls).toEqual([['medal']])
  expect(document.activeElement).toBe(button(document.body, t('star.later')))
  const [home, work] = document.querySelectorAll<HTMLInputElement>('input[type="radio"]')
  expect(home.checked).toBe(true)
  await click(work)
  await click(button(document.body, t('star.give')))
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('refused')
  expect(dialog()?.textContent).toContain(t('star.medal.title'))

  await click(button(document.body, t('star.give')))
  expect(api.giveStar.mock.calls).toEqual([['work'], ['work']])
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(dialog()?.textContent).toContain(t('star.medal.thanks'))
  expect(dialog()?.textContent).toContain(t('star.from', { login: 'work' }))
  await click(button(document.body, t('star.close')))
  expect(dialog()).toBeNull()
})

it('stays open, still asking, until GitHub takes the star', async () => {
  const api = mockStar()
  const { promise, resolve } = Promise.withResolvers<void>()
  api.giveStar.mockReturnValueOnce(promise)
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  expect(document.querySelector('[role="radiogroup"]')).toBeNull()

  await click(button(document.body, t('star.give')))
  const modal = get(document.body, 'dialog')
  expect(modal.getAttribute('closedby')).toBe('none')
  act(() => void modal.dispatchEvent(new Event('cancel', { cancelable: true })))
  expect(button(document.body, t('star.later')).disabled).toBe(true)
  expect(dialog()?.textContent).toContain(t('star.medal.title'))

  await act(async () => resolve())
  expect(dialog()?.textContent).toContain(t('star.medal.thanks'))
  expect(document.activeElement).toBe(button(document.body, t('star.close')))
})

it('fades out before it closes', async () => {
  stubMatchMedia(false)
  mockStar()
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  await click(button(document.body, t('star.later')))
  endAnimation('dialog', 'star-pop')
  expect(dialog()).not.toBeNull()
  endAnimation('dialog', 'star-leave')
  expect(dialog()).toBeNull()
})

it('stops the burst and lets go of the pointer when it goes away', async () => {
  stubMatchMedia(false)
  mockStar()
  const cancel = vi.fn()
  stubAnimate(() => ({ cancel }))
  const added = vi.spyOn(window, 'addEventListener')
  const removed = vi.spyOn(window, 'removeEventListener')
  const pointer = (spy: typeof added | typeof removed): unknown[] =>
    spy.mock.calls.filter(([type]) => type === 'pointermove').map(([, listener]) => listener)
  const { unmount } = render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  expect(pointer(added)).toHaveLength(1)
  await click(button(document.body, t('star.give')))
  expect(document.querySelector('.is-joy')).toBeNull()
  endAnimation('.star-medal-pin', 'star-stamp')
  expect(document.querySelector('.is-joy')).not.toBeNull()
  const flying = document.querySelectorAll('.star-piece').length
  expect(flying).toBeGreaterThan(0)

  unmount()
  expect(cancel).toHaveBeenCalledTimes(flying)
  expect(pointer(removed)).toEqual(pointer(added))
})

it('peeks out, hides from Not now, is glad about the star and keeps it once given', async () => {
  const api = mockStar(offerOf(['home'], 'peek'))
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  expect(api.starShown.mock.calls).toEqual([['peek']])
  expect(dialog()?.textContent).toContain(t('star.peek.title'))
  const mood = (): string | undefined => document.querySelector('.star-moly')?.classList[1]
  const point = (type: 'pointerover' | 'pointerout', name: string): void =>
    act(() => void button(document.body, name).dispatchEvent(new Event(type, { bubbles: true })))
  expect(mood()).toBe('is-calm')
  point('pointerover', t('star.later'))
  expect(mood()).toBe('is-sad')
  point('pointerout', t('star.later'))
  expect(mood()).toBe('is-calm')
  point('pointerover', t('star.give'))
  expect(mood()).toBe('is-hopeful')

  await click(button(document.body, t('star.give')))
  expect(mood()).toBe('is-joy')
  expect(document.querySelector('.star-peek-held.is-caught')).not.toBeNull()
  expect(dialog()?.textContent).toContain(t('star.peek.thanks'))
})

it.each(['catch', 'sky'] as const)(
  'opens %s with its own text and ends in its thanks',
  async (scene) => {
    const api = mockStar(offerOf(['home'], scene))
    render(createElement(StarQuestion, { accounts: HOME }))
    await wait()
    expect(api.starShown.mock.calls).toEqual([[scene]])
    expect(dialog()?.textContent).toContain(t(`star.${scene}.title`))
    expect(dialog()?.textContent).toContain(t(`star.${scene}.body`))
    expect(document.querySelector('.is-joy')).toBeNull()

    await click(button(document.body, t('star.give')))
    expect(document.querySelector('.is-joy')).not.toBeNull()
    expect(dialog()?.textContent).toContain(t(`star.${scene}.thanks`))
    expect(dialog()?.textContent).toContain(t(`star.${scene}.thanksBody`))
  }
)

it('is glad about the swinging star only once it has dropped', async () => {
  stubMatchMedia(false)
  mockStar(offerOf(['home'], 'catch'))
  stubAnimate(() => ({ cancel: () => {} }))
  const { unmount } = render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  await click(button(document.body, t('star.give')))
  expect(document.querySelector('.is-joy')).toBeNull()
  endAnimation('.star-catch-string .star-piece', 'star-drop')
  expect(document.querySelector('.is-joy')).not.toBeNull()
  expect(document.querySelectorAll('dialog > .star-piece').length).toBeGreaterThan(0)
  unmount()
})

it('holds the star out once it lands, and stops the flight and the burst when it goes away', async () => {
  stubMatchMedia(false)
  mockStar(offerOf(['home'], 'peek'))
  const flights: { cancel: Mock<() => void>; onfinish?: () => void }[] = []
  stubAnimate(() => {
    const flight = { cancel: vi.fn<() => void>() }
    flights.push(flight)
    return flight
  })
  const give = async (): Promise<() => void> => {
    useMoly.setState({ starOffer: null, shownStarOffer: null })
    const { unmount } = render(createElement(StarQuestion, { accounts: HOME }))
    await wait()
    await click(button(document.body, t('star.give')))
    return unmount
  }
  const closeInFlight = await give()
  expect(flights).toHaveLength(1)
  expect(document.querySelector('.is-caught')).toBeNull()
  closeInFlight()
  expect(flights[0].cancel).toHaveBeenCalledTimes(1)

  const closeInBurst = await give()
  act(() => flights[1].onfinish?.())
  expect(document.querySelector('.is-caught')).not.toBeNull()
  const burst = flights.slice(2)
  expect(burst.length).toBeGreaterThan(0)
  closeInBurst()
  for (const { cancel } of burst) expect(cancel).toHaveBeenCalledTimes(1)
})

it.each(['fall', 'corner'] as const)(
  'opens %s as a card that leaves the focus and the shortcuts alone',
  async (scene) => {
    const api = mockStar(offerOf(['home'], scene))
    api.giveStar.mockRejectedValueOnce(new Error('refused'))
    const elsewhere = mount('button')
    elsewhere.focus()
    render(createElement(StarQuestion, { accounts: HOME }))
    await wait()
    const card = get(document.body, 'section[aria-labelledby]')
    expect(api.starShown.mock.calls).toEqual([[scene]])
    expect(document.getElementById(card.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
      t(`star.${scene}.title`)
    )
    expect(card.querySelector('[aria-live="polite"]')?.textContent).toContain(
      t(`star.${scene}.body`)
    )
    expect(document.activeElement).toBe(elsewhere)
    expect(dialogOpen()).toBe(false)
    expect(document.querySelectorAll('.star-card > .star-piece:not(.star-fall-star)')).toHaveLength(
      0
    )
    const give = button(card, t(scene === 'fall' ? 'star.send' : 'star.give'))
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void give.dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)

    await click(give)
    expect(card.querySelector('[role="alert"]')?.textContent).toBe('refused')
    await click(give)
    expect(card.textContent).toContain(t(`star.${scene}.thanks`))
    expect(card.textContent).toContain(t(`star.${scene}.thanksBody`))
    expect(document.querySelector('.is-joy')).not.toBeNull()
    expect(document.activeElement).toBe(elsewhere)

    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('.star-card')).not.toBeNull()
    await click(button(card, t('star.close')))
    expect(document.querySelector('.star-card')).toBeNull()
  }
)

it('gives the focus back to a card the author answered from the keyboard', async () => {
  mockStar(offerOf(['home'], 'corner'))
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  const give = button(document.body, t('star.give'))
  give.focus()
  await click(give)
  expect(document.activeElement).toBe(button(document.body, t('star.close')))
})

it('drops a star with its tail over the window, and stops it with the card', async () => {
  stubMatchMedia(false)
  mockStar(offerOf(['home'], 'fall'))
  const cancel = vi.fn()
  stubAnimate(() => ({ cancel }))
  const { unmount } = render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  const flying = document.querySelectorAll('.star-card > .star-piece:not(.star-fall-star)').length
  expect(flying).toBe(6)
  unmount()
  expect(cancel).toHaveBeenCalledTimes(flying)
})

it('opens a card only once no preview covers the window, and a dialog over it', async () => {
  mockStar(offerOf(['home'], 'corner'))
  const preview = mount('section')
  preview.setAttribute('data-preview-full', 'true')
  const first = render(createElement(StarQuestion, { accounts: HOME }))
  await wait(5000)
  expect(document.querySelector('.star-card')).toBeNull()
  preview.remove()
  await wait()
  expect(document.querySelector('.star-card')).not.toBeNull()
  first.unmount()

  document.body.append(preview)
  mockStar()
  useMoly.setState({ starOffer: null })
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  expect(dialog()).not.toBeNull()
})

it('stays open when the window is drawn anew, and counts as shown once', async () => {
  const api = mockStar(offerOf(['home'], 'corner'))
  const first = render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  first.unmount()
  render(createElement(StarQuestion, { accounts: HOME }))
  expect(document.querySelector('.star-card')).not.toBeNull()
  await wait()
  expect(api.starShown).toHaveBeenCalledTimes(1)
})

it('keeps the answer in progress when the window is drawn anew', async () => {
  const api = mockStar(offerOf(['home', 'work'], 'corner'))
  api.giveStar.mockRejectedValueOnce(new Error('refused'))
  const accounts = [account('home'), account('work')]
  let shown = render(createElement(StarQuestion, { accounts }))
  const drawAnew = (): void => {
    shown.unmount()
    shown = render(createElement(StarQuestion, { accounts }))
  }
  await wait()
  await click(document.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1])
  await click(button(document.body, t('star.give')))
  drawAnew()
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('refused')

  const { promise, resolve } = Promise.withResolvers<void>()
  api.giveStar.mockReturnValueOnce(promise)
  await click(button(document.body, t('star.give')))
  drawAnew()
  expect(button(document.body, t('star.give')).disabled).toBe(true)
  await act(async () => resolve())
  expect(api.giveStar.mock.calls).toEqual([['work'], ['work']])
  drawAnew()
  expect(document.querySelector('.star-card')?.textContent).toContain(t('star.corner.thanks'))
  expect(document.querySelector('.star-card')?.textContent).toContain(
    t('star.from', { login: 'work' })
  )
})

it('asks again on return to the window, but not while the question is up', async () => {
  const api = mockStar(null)
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  expect(dialog()).toBeNull()

  api.offerStar.mockResolvedValue(offerOf(['home']))
  act(() => void window.dispatchEvent(new Event('focus')))
  await wait()
  expect(dialog()).not.toBeNull()
  act(() => void window.dispatchEvent(new Event('focus')))
  expect(api.offerStar).toHaveBeenCalledTimes(2)
  await click(button(document.body, t('star.later')))
  await wait()
  expect(dialog()).toBeNull()
})

it.each([
  ['another dialog', 'role', 'dialog'],
  ['a menu', 'role', 'menu'],
  ['the session switcher', 'data-session-switcher', '']
])('waits out %s, then comes up a moment after it closes', async (_, attribute, value) => {
  const api = mockStar()
  const other = mount('div')
  other.setAttribute(attribute, value)
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait(5000)
  expect(dialog()).toBeNull()
  expect(api.starShown).not.toHaveBeenCalled()

  other.remove()
  expect(dialog()).toBeNull()
  await wait()
  expect(dialog()).not.toBeNull()
})

it('waits while a field has focus or the pointer is held, without asking main again', async () => {
  const api = mockStar()
  const field = mount('textarea')
  field.focus()
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait(5000)
  act(() => void window.dispatchEvent(new Event('focus')))
  expect(api.offerStar).toHaveBeenCalledTimes(1)
  expect(dialog()).toBeNull()

  const release = holdPointer()
  field.blur()
  await wait(5000)
  expect(dialog()).toBeNull()
  release()
  await wait()
  expect(dialog()).not.toBeNull()
})

it('waits while something is dragged over the window', async () => {
  mockStar()
  render(createElement(StarQuestion, { accounts: HOME }))
  await flush()
  for (let i = 0; i < 10; i++) {
    act(() => void document.body.dispatchEvent(new Event('dragover')))
    await wait(400)
  }
  expect(dialog()).toBeNull()
  await wait()
  expect(dialog()).not.toBeNull()
})

it('asks again in time without the author leaving the window', async () => {
  const api = mockStar(null)
  render(createElement(StarQuestion, { accounts: HOME }))
  await wait()
  api.offerStar.mockResolvedValue(offerOf(['home']))
  await wait(10 * 60 * 1000)
  await wait()
  expect(dialog()).not.toBeNull()
})

it('keeps a waiting offer across a remount, and drops accounts removed meanwhile', async () => {
  const api = mockStar(offerOf(['home', 'work']))
  const field = mount('textarea')
  field.focus()
  const first = render(
    createElement(StarQuestion, { accounts: [account('home'), account('work')] })
  )
  await wait()
  first.unmount()
  expect(vi.getTimerCount()).toBe(0)

  api.offerStar.mockResolvedValue(null)
  render(createElement(StarQuestion, { accounts: [account('work')] }))
  field.blur()
  await wait()
  expect(api.offerStar).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[role="radiogroup"]')).toBeNull()
  await click(button(document.body, t('star.give')))
  expect(api.giveStar).toHaveBeenCalledWith('work')
})
