import { describe, expect, it, vi, type Mock } from 'vitest'
import { PinBoard } from '../../src/main/frontend/pins'
import { PreviewResizedError } from '../../src/main/preview/capture'
import {
  parseCommandReply,
  type FrameworkHints,
  type PageElement,
  type PageEvent,
  type PagePoll
} from '../../src/main/preview/picker/page-events'
import type { PickerCommand } from '../../src/main/preview/picker/picker'
import type { LocateResult, SourceLocation } from '../../src/main/preview/source-locator'
import type { MolyEvent, PromptImage } from '../../src/shared/types'
import { pinElements, type FreezeReport } from '../../src/shared/frontend-mode'

type Locate = ConstructorParameters<typeof PinBoard>[0]['locate']
type Capture = ConstructorParameters<typeof PinBoard>[0]['capture']

const CROP: PromptImage = { mimeType: 'image/jpeg', data: 'Y3JvcA==' }
const VIEWPORT = { width: 800, height: 600 }

const SERVED_FROM = ['/w/src/styles.css']

function pageElement(
  targetId: string,
  tag = 'li',
  react: FrameworkHints['react'] = null
): PageElement {
  return {
    targetId,
    tag,
    id: null,
    classes: ['item'],
    text: 'Item',
    box: { x: 0, y: 0, width: 10, height: 10 },
    styles: {
      color: 'rgb(0, 0, 0)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      fontSize: '14px',
      fontFamily: 'system-ui',
      display: 'list-item',
      position: 'static'
    },
    selector: `#${targetId}`,
    components: ['App'],
    hints: { react, svelte: null, vue: null }
  }
}

interface Setup {
  board: PinBoard
  picker: { attach: Mock<() => Promise<void>>; detach: Mock<() => Promise<void>> }
  sent: PickerCommand[]
  events: MolyEvent[]
  focusPreview: Mock<(taskId: string) => void>
  locate: Mock<Locate>
  capture: Mock<Capture>
  replies: Partial<Record<PickerCommand['type'], unknown>>
  poll(pageEvents: PageEvent[], dropped?: number, from?: string): void
  pick(targetId: string, additive?: boolean): PageEvent
  setGeneration(next: string): void
}

function setup(): Setup {
  let generation = 'g1'
  const sent: PickerCommand[] = []
  const replies: Setup['replies'] = {}
  const picker = {
    attach: vi.fn(async () => {}),
    detach: vi.fn(async () => {}),
    generation: vi.fn(() => generation),
    send: async <C extends PickerCommand>(_taskId: string, command: C) => {
      sent.push(command)
      const reply = parseCommandReply(command, replies[command.type] ?? { ok: true })
      if (!reply) throw new Error('Unexpected command')
      return reply
    }
  }
  const events: MolyEvent[] = []
  const focusPreview = vi.fn<(taskId: string) => void>()
  const locate = vi.fn<Locate>(() => new Promise<LocateResult>(() => {}))
  const capture = vi.fn<Capture>(async () => CROP)
  const board = new PinBoard({
    picker,
    emit: (event) => events.push(event),
    focusPreview,
    locate,
    capture
  })
  const poll = (pageEvents: PageEvent[], dropped = 0, from = generation): void => {
    const raw: PagePoll = { generation: from, events: pageEvents, servedFrom: SERVED_FROM }
    board.onPoll('t', raw, dropped)
  }
  const pick = (targetId: string, additive = false): PageEvent => ({
    kind: 'select',
    additive,
    element: pageElement(targetId)
  })
  return {
    board,
    picker,
    sent,
    events,
    focusPreview,
    locate,
    capture,
    replies,
    poll,
    pick,
    setGeneration: (next) => {
      generation = next
    }
  }
}

describe('pins', () => {
  it('opens the dock, turns Select on and focuses the preview', async () => {
    const { board, picker, sent, focusPreview } = setup()
    expect((await board.setOpen('t', true)).open).toBe(true)
    expect(picker.attach).toHaveBeenCalledWith('t')
    expect((await board.setMode('t', 'element')).picker).toBe('element')
    expect(sent).toContainEqual({ type: 'mode', mode: 'element' })
    expect(focusPreview).toHaveBeenCalledWith('t')
    const closed = await board.setOpen('t', false)
    expect(closed).toMatchObject({ open: false, picker: null })
    expect(picker.detach).toHaveBeenCalledWith('t')
  })

  it('makes pins, appends additive picks and refuses over the caps', async () => {
    const { board, sent, events, poll, pick } = setup()
    await board.setOpen('t', true)
    events.length = 0
    sent.length = 0
    poll([pick('a')])
    expect(board.state('t').pins.map(({ n }) => n)).toEqual([1])
    expect(events.at(-1)).toEqual({ type: 'frontend-pins', pins: board.state('t') })
    expect(sent.at(-1)).toEqual({
      type: 'markers',
      pins: [{ id: expect.any(String), n: 1, targetIds: ['a'], selectors: ['#a'] }]
    })
    poll(['b', 'c', 'd', 'e'].map((id) => pick(id, true)))
    expect(board.state('t').pins).toHaveLength(1)
    expect(board.records('t')[0].raw).toHaveLength(5)
    poll([pick('f', true)])
    expect(board.records('t')[0].raw).toHaveLength(5)
    expect(board.state('t').notice).toBe('A pin holds at most 5 elements')
    poll(Array.from({ length: 30 }, (_, index) => pick(`p${index}`)))
    expect(board.state('t').pins).toHaveLength(30)
    expect(board.state('t').notice).toBe('At most 30 pins per worktree')
  })

  it('renumbers after a removal and clears', async () => {
    const { board, sent, events, poll, pick } = setup()
    await board.setOpen('t', true)
    poll([pick('a'), pick('b'), pick('c')])
    const before = events.length
    board.forgetPins('t', [board.state('t').pins[0].id])
    expect(board.state('t').pins.map(({ n }) => n)).toEqual([1, 2])
    expect(board.records('t').map(({ raw }) => raw[0].targetId)).toEqual(['b', 'c'])
    expect(events.length).toBe(before + 1)
    expect(sent.at(-1)).toEqual({
      type: 'markers',
      pins: [
        { id: expect.any(String), n: 1, targetIds: ['b'], selectors: ['#b'] },
        { id: expect.any(String), n: 2, targetIds: ['c'], selectors: ['#c'] }
      ]
    })
    board.clear('t')
    expect(board.state('t').pins).toEqual([])
    expect(sent.at(-1)).toEqual({ type: 'markers', pins: [] })
  })

  it('ignores an older generation, reports dropped replies and tracks markers', async () => {
    const { board, poll, pick, setGeneration } = setup()
    await board.setOpen('t', true)
    poll([pick('a'), pick('b')])
    poll([pick('old')], 0, 'g0')
    expect(board.state('t').pins).toHaveLength(2)
    poll([], 2)
    expect(board.state('t').notice).toBe('The page sent a selection Moly could not read')
    poll([{ kind: 'markers', missing: ['b'] }])
    expect(board.state('t').pins.map(({ onPage }) => onPage)).toEqual([true, false])
    setGeneration('g2')
    board.onReset('t', 'g2')
    expect(board.state('t').pins.map(({ onPage }) => onPage)).toEqual([true, true])
    expect(board.records('t')[1].generation).toBe('g1')
  })

  it('leaves Select when the page exits it', async () => {
    const { board, poll } = setup()
    await board.setOpen('t', true)
    await board.setMode('t', 'element')
    poll([{ kind: 'exit' }])
    expect(board.state('t').picker).toBeNull()
  })

  it('leaves Select when the page stalls and closes with the preview', async () => {
    const { board, sent, poll, pick } = setup()
    await board.setOpen('t', true)
    await board.setMode('t', 'element')
    board.onStall('t')
    expect(board.state('t')).toMatchObject({
      open: true,
      picker: null,
      notice: 'The page stopped answering. Select works again after the page reloads.'
    })
    expect(sent.at(-1)).toEqual({ type: 'mode', mode: null })
    board.onClosed('t')
    expect(board.state('t')).toMatchObject({ open: false, picker: null })
    poll([pick('a')])
    expect(board.state('t').pins).toEqual([])
  })

  it('checks pins on the page again when the dock reopens', async () => {
    const { board, poll, pick } = setup()
    await board.setOpen('t', true)
    poll([pick('a')])
    poll([{ kind: 'markers', missing: ['a'] }])
    expect(board.state('t').pins[0].onPage).toBe(false)
    await board.setOpen('t', false)
    await board.setOpen('t', true)
    expect(board.state('t').pins[0].onPage).toBe(true)
  })

  it('finds the source of each element and drops a result from an older page', async () => {
    const { board, locate, poll, pick, setGeneration } = setup()
    const answers: ((result: LocateResult) => void)[] = []
    locate.mockImplementation(() => new Promise<LocateResult>((resolve) => answers.push(resolve)))
    const located = (pin: number): unknown =>
      pinElements(board.state('t').pins[pin].target)[0].located
    const card: SourceLocation = { file: 'src/Card.tsx', line: 5, via: 'react', verified: true }
    await board.setOpen('t', true)

    poll([pick('a')])
    expect(located(0)).toEqual({ source: null, note: null, shared: null, producerCount: 1 })
    expect(locate).toHaveBeenCalledWith(
      't',
      expect.objectContaining({ targetId: 'a' }),
      SERVED_FROM
    )
    answers[0]({ location: card })
    await vi.waitFor(() => expect(located(0)).toMatchObject({ source: card, note: null }))
    expect(board.records('t')[0].locations).toEqual([card])

    poll([pick('b'), pick('c')])
    answers[1]({ none: 'No source found. The agent gets the selector.' })
    await vi.waitFor(() =>
      expect(located(1)).toMatchObject({
        source: null,
        note: 'No source found. The agent gets the selector.'
      })
    )
    expect(board.records('t')[1].locations).toEqual([null])

    setGeneration('g2')
    board.onReset('t', 'g2')
    answers[2]({ location: card })
    await vi.waitFor(() =>
      expect(located(2)).toMatchObject({
        source: null,
        note: 'The page reloaded before its source was found. Pick the element again.'
      })
    )
    expect(board.records('t')[2].locations).toEqual([null])
  })

  it('shows why a source lookup failed', async () => {
    const { board, locate, poll, pick } = setup()
    locate.mockRejectedValue(new Error('http://h/a.js answered 404'))
    await board.setOpen('t', true)
    poll([pick('a')])
    await vi.waitFor(() =>
      expect(pinElements(board.state('t').pins[0].target)[0].located.note).toBe(
        'http://h/a.js answered 404'
      )
    )
  })

  it('marks shared components from the owner count', async () => {
    const { board, poll } = setup()
    await board.setOpen('t', true)
    const react = (ownerInstances: number | null, producerCount = 1): FrameworkHints['react'] => ({
      debugStack: null,
      owner: 'Card',
      ownerInstances,
      producerCount
    })
    poll(
      [react(2), react(null), react(1, 5)].map((hints, index) => ({
        kind: 'select',
        additive: false,
        element: pageElement(`e${index}`, 'button', hints)
      }))
    )
    expect(
      board.state('t').pins.map(({ target }) => {
        const { shared, producerCount } = pinElements(target)[0].located
        return { shared, producerCount }
      })
    ).toEqual([
      { shared: { component: 'Card', places: 2 }, producerCount: 1 },
      { shared: 'unknown', producerCount: 1 },
      { shared: null, producerCount: 5 }
    ])
  })

  describe('area and page', () => {
    const area = (container = pageElement('ul', 'ul')): PageEvent => ({
      kind: 'area',
      container,
      summary: ['li.item ×5']
    })
    const wholePage = (page: PageElement | null): unknown => ({
      route: '/',
      title: 'Plans',
      component: 'App',
      page,
      tree: ['App: Card ×2']
    })
    const captureModes = (sent: PickerCommand[]): boolean[] =>
      sent.flatMap((command) => (command.type === 'captureMode' ? [command.on] : []))

    it('makes an area pin and crops its container', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 1, y: 2, width: 30, height: 40 }, viewport: VIEWPORT }
      await board.setOpen('t', true)
      poll([area()])
      const pin = board.state('t').pins[0]
      expect(pin.target).toMatchObject({
        kind: 'area',
        summary: ['li.item ×5'],
        container: { element: { tag: 'ul' } }
      })
      await vi.waitFor(() => expect(board.state('t').pins[0].crop).toBe(true))
      expect(sent.filter(({ type }) => type !== 'markers' && type !== 'activePin')).toEqual([
        { type: 'captureMode', on: true },
        { type: 'captureBox', pinId: expect.any(String), targetIds: ['ul'], drawings: false },
        { type: 'captureMode', on: false }
      ])
      expect(capture).toHaveBeenCalledWith('t', { x: 1, y: 2, width: 30, height: 40 }, VIEWPORT, {
        width: 600,
        height: 300
      })
      expect(board.records('t')[0].crop).toEqual(CROP)
    })

    it('makes a page pin with exactly one snapshot', async () => {
      const { board, sent, replies, capture, locate } = setup()
      replies.describePage = wholePage(pageElement('main', 'main'))
      replies.captureBox = { box: null, viewport: VIEWPORT }
      await board.setOpen('t', true)
      await board.pinPage('t')
      expect(board.state('t').pins).toHaveLength(1)
      expect(board.state('t').pins[0]).toMatchObject({
        crop: true,
        target: {
          kind: 'page',
          route: '/',
          title: 'Plans',
          component: 'App',
          tree: ['App: Card ×2']
        }
      })
      expect(capture).toHaveBeenCalledTimes(1)
      expect(capture).toHaveBeenCalledWith('t', null, VIEWPORT, { width: 640, height: 400 })
      expect(sent).toContainEqual({
        type: 'captureBox',
        pinId: expect.any(String),
        targetIds: [],
        drawings: false
      })
      expect(locate).toHaveBeenCalledTimes(1)
    })

    it('turns capture mode off after each capture, also when it fails', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      capture.mockRejectedValueOnce(new Error('Capture failed'))
      await board.setOpen('t', true)
      poll([area(pageElement('a', 'ul')), area(pageElement('b', 'ul'))])
      await vi.waitFor(() => expect(board.state('t').pins[1].crop).toBe(true))
      expect(board.state('t').pins[0].crop).toBe(false)
      expect(captureModes(sent)).toEqual([true, false, true, false])
    })

    it('measures again when the preview resized during the capture', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      capture.mockRejectedValueOnce(new PreviewResizedError())
      await board.setOpen('t', true)
      poll([area()])
      await vi.waitFor(() => expect(board.state('t').pins[0].crop).toBe(true))
      expect(sent.filter(({ type }) => type === 'captureBox')).toHaveLength(2)
      expect(capture).toHaveBeenCalledTimes(2)
      expect(captureModes(sent)).toEqual([true, false])
      expect(board.state('t').notice).toBeNull()
    })

    it('gives up with the crop notice when the preview keeps resizing', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      capture.mockRejectedValue(new PreviewResizedError())
      await board.setOpen('t', true)
      poll([area()])
      await vi.waitFor(() =>
        expect(board.state('t').notice).toBe(
          'The preview kept resizing, so the area has no crop. Pin it again.'
        )
      )
      expect(capture).toHaveBeenCalledTimes(3)
      expect(board.state('t').pins[0].crop).toBe(false)
      expect(captureModes(sent)).toEqual([true, false])
    })

    it('keeps no crop and shows a notice when the box reply is unreadable', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.captureBox = { box: 'wide', viewport: VIEWPORT }
      await board.setOpen('t', true)
      poll([area()])
      await vi.waitFor(() => expect(board.state('t').notice).toBe('Unexpected command'))
      expect(board.state('t').pins[0].crop).toBe(false)
      expect(capture).not.toHaveBeenCalled()
      expect(captureModes(sent)).toEqual([true, false])
    })

    it('drops a crop that finishes after the page reloaded', async () => {
      const { board, replies, capture, poll, setGeneration } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      const taken = Promise.withResolvers<PromptImage>()
      capture.mockReturnValueOnce(taken.promise)
      await board.setOpen('t', true)
      poll([area()])
      await vi.waitFor(() => expect(capture).toHaveBeenCalled())
      setGeneration('g2')
      taken.resolve(CROP)
      await vi.waitFor(() =>
        expect(board.state('t').notice).toBe(
          'The page reloaded before the crop was taken. Pin it again.'
        )
      )
      expect(board.state('t').pins[0].crop).toBe(false)
    })

    it('settles captured() after each listed pin is captured, and fails for a pin left without its picture', async () => {
      const { board, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      const taken = Promise.withResolvers<PromptImage>()
      capture.mockReturnValueOnce(taken.promise).mockRejectedValueOnce(new Error('No frame'))
      await board.setOpen('t', true)
      poll([area(pageElement('a', 'ul')), area(pageElement('b', 'ul'))])
      const [first, second] = board.state('t').pins.map(({ id }) => id)
      let settled = false
      const waiting = board.captured('t', [first]).then(() => (settled = true))
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1))
      expect(settled).toBe(false)
      taken.resolve(CROP)
      await waiting
      expect(board.records('t')[0].crop).toEqual(CROP)
      await expect(board.captured('t', [first, second])).rejects.toThrow(
        'Pin 2 has no picture because its capture failed. Pin it again or remove it.'
      )
    })

    it('keeps captured() waiting for a drawing capture queued while it waited', async () => {
      const { board, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      const first = Promise.withResolvers<PromptImage>()
      const second = Promise.withResolvers<PromptImage>()
      capture.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
      await board.setOpen('t', true)
      poll([area()])
      const [pin] = board.state('t').pins.map(({ id }) => id)
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1))
      let settled = false
      const waiting = board.captured('t', [pin]).then(() => (settled = true))
      poll([
        {
          kind: 'drawing',
          pinId: pin,
          shape: { type: 'arrow', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
          area: null
        }
      ])
      first.resolve(CROP)
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2))
      await Promise.resolve()
      expect(settled).toBe(false)
      second.resolve({ ...CROP, data: 'later' })
      await waiting
      expect(board.records('t')[0].crop?.data).toBe('later')
    })

    it('keeps captured() waiting on an earlier pin that is drawn on while it waits for a later one', async () => {
      const { board, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      const results = Array.from({ length: 3 }, () => Promise.withResolvers<PromptImage>())
      for (const { promise } of results) capture.mockReturnValueOnce(promise)
      await board.setOpen('t', true)
      poll([area()])
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(1))
      poll([area()])
      const [a, b] = board.state('t').pins.map(({ id }) => id)
      let settled = false
      const waiting = board.captured('t', [a, b]).then(() => (settled = true))
      results[0].resolve(CROP)
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2))
      poll([
        {
          kind: 'drawing',
          pinId: a,
          shape: { type: 'arrow', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
          area: null
        }
      ])
      results[1].resolve(CROP)
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(3))
      await Promise.resolve()
      expect(settled).toBe(false)
      results[2].resolve({ ...CROP, data: 'later' })
      await waiting
      expect(board.records('t')[0].crop?.data).toBe('later')
    })

    it('settles captured() without a capture error for a pin removed while it was captured', async () => {
      const { board, replies, capture, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      const taken = Promise.withResolvers<PromptImage>()
      capture.mockReturnValueOnce(taken.promise)
      await board.setOpen('t', true)
      poll([area()])
      const [pin] = board.state('t').pins.map(({ id }) => id)
      await vi.waitFor(() => expect(capture).toHaveBeenCalled())
      const waiting = board.captured('t', [pin])
      board.forgetPins('t', [pin])
      taken.resolve(CROP)
      await expect(waiting).resolves.toBeUndefined()
    })
  })

  describe('freeze and drawing', () => {
    const SHAPE = { type: 'arrow', from: { x: 1, y: 2 }, to: { x: 30, y: 40 } } as const
    const drawing = (
      pinId: string,
      area: { container: PageElement; summary: string[] } | null = null
    ): PageEvent => ({ kind: 'drawing', pinId, shape: SHAPE, area })
    const captures = (sent: PickerCommand[]): PickerCommand[] =>
      sent.filter(({ type }) => type === 'captureBox')

    it('re-crops the pin a drawing was made for, padded, with its drawings', async () => {
      const { board, sent, replies, capture, poll, pick } = setup()
      replies.captureBox = { box: { x: 20, y: 30, width: 40, height: 50 }, viewport: VIEWPORT }
      await board.setOpen('t', true)
      poll([pick('a'), pick('b')])
      const [first] = board.state('t').pins
      sent.length = 0
      poll([drawing(first.id)])
      expect(board.state('t').pins.map(({ drawings }) => drawings)).toEqual([1, 0])
      await vi.waitFor(() => expect(board.state('t').pins[0].crop).toBe(true))
      expect(captures(sent)).toEqual([
        { type: 'captureBox', pinId: first.id, targetIds: ['a'], drawings: true }
      ])
      expect(capture).toHaveBeenCalledWith('t', { x: 4, y: 14, width: 72, height: 82 }, VIEWPORT, {
        width: 600,
        height: 300
      })
    })

    it('bumps a pin revision on every drawing, added element and stored crop', async () => {
      const { board, replies, poll, pick } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      await board.setOpen('t', true)
      poll([pick('a')])
      const [record] = board.records('t')
      await board.captured('t', [record.view.id])
      const settled = record.revision
      poll([drawing(record.view.id)])
      expect(record.revision).toBe(settled + 1)
      await board.captured('t', [record.view.id])
      expect(record.revision).toBe(settled + 2)
      poll([pick('b', true)])
      expect(record.revision).toBe(settled + 3)
    })

    it('makes an area pin under the id the page named when there are no pins', async () => {
      const { board, replies, poll } = setup()
      replies.captureBox = { box: { x: 0, y: 0, width: 5, height: 5 }, viewport: VIEWPORT }
      await board.setOpen('t', true)
      poll([drawing('g:pin:1', { container: pageElement('ul', 'ul'), summary: ['li.item ×5'] })])
      const [pin] = board.state('t').pins
      expect(pin).toMatchObject({
        id: 'g:pin:1',
        drawings: 1,
        target: { kind: 'area', summary: ['li.item ×5'] }
      })
      await vi.waitFor(() => expect(board.state('t').pins[0].crop).toBe(true))
      poll([drawing('g:pin:1')])
      expect(board.state('t').pins).toHaveLength(1)
      expect(board.state('t').pins[0].drawings).toBe(2)
      poll([drawing('unknown')])
      expect(board.state('t').pins).toHaveLength(1)
    })

    it('keeps one image on each page pin and measures no box for it', async () => {
      const { board, sent, replies, capture, poll } = setup()
      replies.describePage = {
        route: '/',
        title: 'Plans',
        component: 'App',
        page: pageElement('main', 'main'),
        tree: []
      }
      replies.captureBox = { box: null, viewport: VIEWPORT }
      await board.setOpen('t', true)
      await board.pinPage('t')
      await board.pinPage('t')
      const [, second] = board.state('t').pins
      poll([drawing(second.id)])
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(3))
      expect(captures(sent).at(-1)).toEqual({
        type: 'captureBox',
        pinId: second.id,
        targetIds: [],
        drawings: true
      })
      expect(capture).toHaveBeenLastCalledWith('t', null, VIEWPORT, { width: 640, height: 400 })
      expect(board.state('t').pins.map(({ drawings }) => drawings)).toEqual([0, 1])
      expect(board.records('t').map(({ crop }) => crop)).toEqual([CROP, CROP])
    })

    it('tells the page which pin drawings attach to', async () => {
      const { board, sent, poll, pick } = setup()
      await board.setOpen('t', true)
      const active = (): unknown => sent.filter(({ type }) => type === 'activePin').at(-1)
      expect(active()).toEqual({ type: 'activePin', pinId: null })
      poll([pick('a'), pick('b')])
      const [first, second] = board.state('t').pins
      expect(active()).toEqual({ type: 'activePin', pinId: second.id })
      board.setActivePin('t', first.id)
      expect(board.state('t').activePinId).toBe(first.id)
      expect(active()).toEqual({ type: 'activePin', pinId: first.id })
      board.forgetPins('t', [first.id])
      expect(board.state('t').activePinId).toBeNull()
    })

    it('holds the freeze report, drops it on reload and on close', async () => {
      const { board, sent, replies, poll, setGeneration } = setup()
      const report: FreezeReport = {
        animations: 1,
        videos: 0,
        hoverRules: 2,
        skipped: [{ kind: 'iframe', count: 2 }]
      }
      replies.freeze = { report }
      await board.setOpen('t', true)
      await board.setFrozen('t', true)
      expect(sent).toContainEqual({ type: 'freeze', on: true })
      expect(board.state('t').frozen).toEqual(report)
      replies.freeze = { report: null }
      await board.setFrozen('t', false)
      expect(board.state('t').frozen).toBeNull()
      poll([{ kind: 'freeze', report }])
      expect(board.state('t').frozen).toEqual(report)
      setGeneration('g2')
      board.onReset('t', 'g2')
      expect(board.state('t').frozen).toBeNull()
      poll([{ kind: 'freeze', report }], 0, 'g2')
      await board.setOpen('t', false)
      expect(board.state('t').frozen).toBeNull()
    })
  })
})

it('keeps picks and their captures on the browser owner when a sibling opens its dock', async () => {
  const s = setup()
  await s.board.setOpen('t', true)
  await s.board.setOpen('sibling', true)
  s.poll([s.pick('first')])
  expect(s.board.state('t').pins).toHaveLength(1)
  expect(s.board.state('sibling').pins).toHaveLength(0)
  s.board.onPoll('sibling', { generation: 'g1', events: [s.pick('second')], servedFrom: [] }, 0)
  expect(s.board.state('sibling').pins).toHaveLength(1)
  expect(s.locate.mock.calls.map(([id]) => id)).toEqual(['t', 'sibling'])
  s.board.clear('t')
  expect(s.board.state('sibling').pins).toHaveLength(1)
})

it('moves unsent picks to the successor and reconciles boards without previews', async () => {
  const s = setup()
  await s.board.setOpen('t', true)
  s.poll([s.pick('first')])
  const records = s.board.records('t')
  s.board.moveSession('t', 'next')
  s.board.reconcile(new Set(['next']))
  expect(s.board.records('next')).toBe(records)
  expect(s.board.state('next')).toMatchObject({ sessionId: 'next', open: true })
  expect(s.board.records('t')).toEqual([])
  s.board.reconcile(new Set())
  expect(s.board.records('next')).toEqual([])
})
