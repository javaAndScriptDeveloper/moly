import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, vi } from 'vitest'
import { t } from '../../src/renderer/src/strings/t'

const intersectionObservers = new Set<FakeIntersectionObserver>()

class FakeIntersectionObserver implements IntersectionObserver {
  readonly root = null
  readonly rootMargin = '0px'
  readonly thresholds = [0]
  readonly targets = new Set<Element>()

  constructor(readonly callback: IntersectionObserverCallback) {
    intersectionObservers.add(this)
  }

  observe(target: Element): void {
    this.targets.add(target)
  }

  unobserve(target: Element): void {
    this.targets.delete(target)
  }

  disconnect(): void {
    this.targets.clear()
    intersectionObservers.delete(this)
  }

  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
}

globalThis.IntersectionObserver = FakeIntersectionObserver

export function reportIntersection(target: Element, isIntersecting: boolean): void {
  for (const observer of intersectionObservers) {
    if (!observer.targets.has(target)) continue
    const rect = target.getBoundingClientRect()
    observer.callback(
      [
        {
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: 0
        }
      ],
      observer
    )
  }
}

export function stubResizeObserver(): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
  )
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// jsdom has dialog elements but does not implement their native methods.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement): void {
    this.open = true
  },
  close(this: HTMLDialogElement): void {
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
})

const cleanups = new Set<() => void>()
afterEach(() => {
  for (const cleanup of [...cleanups].reverse()) cleanup()
})

export function render(node: ReactNode): {
  container: HTMLDivElement
  rerender: (node: ReactNode) => void
  unmount: () => void
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const rerender = (next: ReactNode): void => act(() => root.render(next))
  const unmount = (): void => {
    act(() => root.unmount())
    container.remove()
    cleanups.delete(unmount)
  }
  cleanups.add(unmount)
  rerender(node)
  return { container, rerender, unmount }
}

export function get<K extends keyof HTMLElementTagNameMap>(
  container: ParentNode,
  selector: K | `${K}[${string}]`
): HTMLElementTagNameMap[K] {
  const element = container.querySelector<HTMLElementTagNameMap[K]>(selector)
  if (!element) throw new Error(`Missing ${selector}`)
  return element
}

export function button(container: ParentNode, name: string): HTMLButtonElement {
  const matches = [...container.querySelectorAll('button')].filter(
    (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name
  )
  if (matches.length !== 1) throw new Error(`Expected one button: ${name}, got ${matches.length}`)
  return matches[0]
}

// The button in the row of that name; a space page also names accounts in rows of their own.
export function rowButton(container: ParentNode, name: string, label: string): HTMLButtonElement {
  const rows = [...container.querySelectorAll<HTMLElement>('div.min-h-12')].filter(
    (row) => row.querySelector('span.font-medium')?.textContent === name
  )
  const [match, ...more] = rows.flatMap((row) => {
    try {
      return [button(row, label)]
    } catch {
      return []
    }
  })
  if (!match || more.length) throw new Error(`Expected one ${label} button in ${name}`)
  return match
}

export async function flush(): Promise<void> {
  await act(async () => {})
}

export async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click())
}

export async function change(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string
): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set
    if (!setter) throw new Error('Missing native value setter')
    setter.call(element, value)
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
    )
  })
}

const emptySkills = {
  presets: [],
  skillFlows: [],
  skills: [],
  scopes: [],
  packs: [],
  packErrors: []
}
const noUsage = { skills: [], days: [], projects: [] }

export function mockMoly(api: object): void {
  Object.defineProperty(window, 'moly', {
    configurable: true,
    value: {
      platform: 'mac',
      searchConversations: async () => [],
      higgsfieldStatus: async () => 'connected',
      getAbout: async () => null,
      checkAccounts: async () => {},
      rememberSelection: async () => {},
      installedVersion: async () => null,
      sleepSwitchAllowed: async () => false,
      readyUpdate: async () => null,
      releaseUpdate: async () => null,
      onEvent: () => () => {},
      readSkillRequests: async () => [],
      readLimitHistory: async () => ({}),
      readSecretRequests: async () => [],
      readWorkDestination: async () => ({ kind: 'this-mac', folder: '~/project' }),
      readTaskTestCommands: async () => [],
      gitCommitAuthor: async () => ({ name: null, email: null }),
      readFullRunSteps: async () => [],
      readSetupCommand: async () => null,
      readIsMolyLabSource: async () => false,
      projectHasRemote: async () => true,
      readLocalMerge: async () => ({ kind: 'none' }),
      readSkills: async () => emptySkills,
      readSkillsCache: async () => null,
      peekSkillsCache: async () => null,
      refreshSkills: () =>
        'readSkills' in api && typeof api.readSkills === 'function'
          ? api.readSkills()
          : Promise.resolve(emptySkills),
      readCommandCounts: async () => [],
      readSkillFlowTotals: async () => [],
      readSkillUsageCache: async () => noUsage,
      refreshSkillUsage: async () => noUsage,
      listPlugins: async () => [],
      readProjectSkills: async () => [],
      listConfigScopes: async () => [],
      beginAdoptRun: async () => {},
      endAdoptRun: async () => {},
      readConfig: async () => [],
      getOptions: async () => [],
      readSkillUpdates: async () => ({
        mode: 'notify',
        autoUpdated: [],
        lastCheck: null,
        checking: false,
        updates: [],
        errors: [],
        results: {}
      }),
      ...api
    }
  })
}

export function stubScrollIntoView(): ReturnType<typeof vi.fn> {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  const mock = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: mock
  })
  const cleanup = (): void => {
    if (previous) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previous)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    cleanups.delete(cleanup)
  }
  cleanups.add(cleanup)
  return mock
}

export function stubMatchMedia(matches: boolean): void {
  const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  })
  const cleanup = (): void => {
    if (previous) Object.defineProperty(window, 'matchMedia', previous)
    else Reflect.deleteProperty(window, 'matchMedia')
    cleanups.delete(cleanup)
  }
  cleanups.add(cleanup)
}

export function skillsSidebar(container: ParentNode): HTMLElement {
  return get(container, `nav[aria-label="${t('skills.sidebar')}"]`)
}

export async function clickSkillsSidebar(container: ParentNode, name: string): Promise<void> {
  await click(button(skillsSidebar(container), name))
}

export function openInSkillsSidebar(container: ParentNode): string[] {
  return [...skillsSidebar(container).querySelectorAll('[aria-current="page"]')].map(
    (element) => element.getAttribute('aria-label') ?? element.textContent ?? ''
  )
}

export function limitsRowOf(container: ParentNode, label: string): HTMLTableRowElement {
  const found = [...container.querySelectorAll<HTMLTableRowElement>('.limits-row')].find(
    (row) => row.querySelector('th')?.firstElementChild?.textContent === label
  )
  if (!found) throw new Error(`Missing limits row: ${label}`)
  return found
}
