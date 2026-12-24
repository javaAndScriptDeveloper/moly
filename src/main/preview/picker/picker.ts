import { MONO_FONT_STACK } from '../../../shared/fonts'
import { rekey } from '../../../shared/rekey'
import { randomUUID } from 'node:crypto'
import type { PickerMode } from '../../../shared/frontend-mode'
import { t } from '../../../renderer/src/strings/t'
import { assemblePageScript, runInPage } from '../page-script'
import { AREA_FUNCTIONS } from './page/area'
import { DESCRIBE_FUNCTIONS } from './page/describe'
import { DRAW_FUNCTIONS } from './page/draw'
import { FREEZE_FUNCTIONS } from './page/freeze'
import { PATCH_FUNCTIONS } from './page/patch'
import {
  commandPicker,
  disposePicker,
  installPicker,
  pollPicker,
  type PickerPageOptions
} from './page/install'
import {
  PAGE_LIMITS,
  parseCommandReply,
  parsePagePoll,
  type CaptureBoxReply,
  type CssEntriesReply,
  type FreezeReply,
  type InlineStyleReply,
  type RootVariablesReply,
  type PageDescription,
  type PagePoll
} from './page-events'

export type PickerCommand =
  | { type: 'mode'; mode: PickerMode | null }
  | { type: 'markers'; pins: { id: string; n: number; targetIds: string[]; selectors: string[] }[] }
  | { type: 'describePage' }
  // Hides the overlay so a capture shows the page alone.
  | { type: 'captureMode'; on: boolean }
  // Scrolls the targets into view and measures them; no targets measures nothing. With drawings,
  // the box also holds the drawings of the pin and they stay visible.
  | { type: 'captureBox'; pinId: string; targetIds: string[]; drawings: boolean }
  | { type: 'freeze'; on: boolean }
  // The pin new drawings attach to; null when there are no pins.
  | { type: 'activePin'; pinId: string | null }
  // Shows an edit on every element the target's source line made, replacing any earlier patch. The
  // page reports `patched` once a change it did not make shows `expect` on those elements.
  | {
      type: 'patch'
      editId: string
      targetId: string
      css: Record<string, string>
      text: string | null
      expect: PatchExpect
    }
  | { type: 'unpatch'; editId: string }
  | { type: 'rootVariables' }
  | { type: 'cssEntries' }
  | { type: 'inlineStyle'; targetId: string }

export interface PatchExpect {
  classIncludes: string[]
  text: string | null
}

interface CommandReplies {
  mode: { ok: true }
  markers: { ok: true }
  captureMode: { ok: true }
  describePage: PageDescription
  captureBox: CaptureBoxReply
  freeze: FreezeReply
  activePin: { ok: true }
  // 0: the target is no longer on the page.
  patch: { patched: number }
  unpatch: { ok: true }
  rootVariables: RootVariablesReply
  cssEntries: CssEntriesReply
  inlineStyle: InlineStyleReply
}

export type CommandReply<C extends PickerCommand> = CommandReplies[C['type']]

export const PICKER_IDLE_MS = 25_000
export const PICKER_COMMAND_MS = 5_000
export const PICKER_DISPOSE_MS = 1_000
const POLL_DEADLINE_MS = PICKER_IDLE_MS + 5_000
const FAST_POLL_MS = 100
const FAST_POLLS = 3
const BACKOFF_MS = 1_000
const POLL_REPLY_CHARS = 1_000_000
const COMMAND_REPLY_CHARS = 1_000
const REPLY_CHARS: Partial<Record<PickerCommand['type'], number>> = {
  describePage: 100_000,
  cssEntries: 100_000,
  rootVariables: 500_000,
  inlineStyle: 10_000
}

const PAGE_OPTIONS: PickerPageOptions = {
  idleMs: PICKER_IDLE_MS,
  captureMs: PICKER_COMMAND_MS / 2,
  events: PAGE_LIMITS.events,
  servedFrom: PAGE_LIMITS.servedFrom,
  describe: PAGE_LIMITS,
  patch: PAGE_LIMITS,
  markerFont: MONO_FONT_STACK
}

function readJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

export interface PickerContents {
  executeJavaScript(code: string): Promise<unknown>
  isDestroyed(): boolean
  isLoading(): boolean
  on(event: 'did-finish-load' | 'destroyed', listener: () => void): unknown
  removeListener(event: 'did-finish-load' | 'destroyed', listener: () => void): unknown
}

interface Channel {
  sessionId: string
  wc: PickerContents
  key: string
  generation: string
  // Bumped by every injection and by the end of the channel; work of an older run stops.
  run: number
  wake: (() => void) | null
  cleanup: () => void
}

export class Picker {
  private readonly channels = new Map<string, Channel>()

  constructor(
    private readonly deps: {
      webContentsFor: (sessionId: string) => PickerContents | null
      onPoll: (sessionId: string, poll: PagePoll, dropped: number) => void
      onPatched: (sessionId: string, editId: string, generation: string) => void
      onReset: (sessionId: string, generation: string) => void
      // The poll loop stopped on a page that is not loading; it resumes after the next load.
      onStall: (sessionId: string) => void
      onClosed: (sessionId: string) => void
    }
  ) {}

  moveSession(from: string, to: string): void {
    rekey(this.channels, from, to)
  }

  async attach(sessionId: string): Promise<void> {
    if (this.channels.has(sessionId)) return
    const wc = this.deps.webContentsFor(sessionId)
    if (!wc || wc.isDestroyed()) throw new Error(t('frontend.noPreview'))
    const loaded = (): void => {
      const run = ++channel.run
      void this.inject(channel, run).then(
        (generation) => generation && this.deps.onReset(channel.sessionId, generation),
        () => this.stall(channel, run)
      )
    }
    const destroyed = (): void => {
      const sessionId = channel.sessionId
      this.end(channel)
      this.deps.onClosed(sessionId)
    }
    const channels = this.channels
    const channel: Channel = {
      get sessionId() {
        return [...channels].find(([, value]) => value === channel)?.[0] ?? sessionId
      },
      wc,
      key: '',
      generation: '',
      run: 0,
      wake: null,
      cleanup: () => {
        wc.removeListener('did-finish-load', loaded)
        wc.removeListener('destroyed', destroyed)
      }
    }
    wc.on('did-finish-load', loaded)
    wc.on('destroyed', destroyed)
    this.channels.set(sessionId, channel)
    try {
      await this.inject(channel, ++channel.run)
    } catch (error) {
      this.end(channel)
      throw error
    }
  }

  async detach(sessionId: string): Promise<void> {
    const channel = this.channels.get(sessionId)
    if (!channel) return
    this.end(channel)
    if (channel.wc.isDestroyed()) return
    try {
      await runInPage(
        channel.wc,
        assemblePageScript([disposePicker], disposePicker.name, [channel.key]),
        PICKER_DISPOSE_MS
      )
    } catch {
      // A page that does not answer keeps its overlay until it reloads; the channel is closed.
    }
  }

  attached(sessionId: string): boolean {
    return this.channels.has(sessionId)
  }

  generation(sessionId: string): string | null {
    return this.channels.get(sessionId)?.generation || null
  }

  async send<C extends PickerCommand>(sessionId: string, command: C): Promise<CommandReply<C>> {
    const channel = this.channels.get(sessionId)
    if (!channel) throw new Error(t('frontend.noPreview'))
    const { generation } = channel
    const raw = await runInPage(
      channel.wc,
      assemblePageScript([commandPicker], commandPicker.name, [
        channel.key,
        command,
        REPLY_CHARS[command.type] ?? COMMAND_REPLY_CHARS
      ]),
      PICKER_COMMAND_MS
    )
    if (
      raw === null ||
      this.channels.get(channel.sessionId) !== channel ||
      channel.generation !== generation
    )
      throw new Error(t('frontend.pageChanged'))
    const reply = parseCommandReply(command, readJson(raw))
    if (!reply) throw new Error(t('frontend.unreadableReply'))
    return reply
  }

  disposeAll(): void {
    for (const sessionId of [...this.channels.keys()]) void this.detach(sessionId)
  }

  // Resolves with the new generation, or null when a newer run or the end took over.
  private async inject(channel: Channel, run: number): Promise<string | null> {
    channel.wake?.()
    channel.key = `__molyPicker_${randomUUID().replaceAll('-', '')}`
    channel.generation = randomUUID()
    await runInPage(
      channel.wc,
      assemblePageScript(
        [
          ...DESCRIBE_FUNCTIONS,
          ...AREA_FUNCTIONS,
          ...DRAW_FUNCTIONS,
          ...FREEZE_FUNCTIONS,
          ...PATCH_FUNCTIONS,
          installPicker
        ],
        installPicker.name,
        [channel.key, channel.generation, PAGE_OPTIONS]
      ),
      PICKER_COMMAND_MS
    )
    if (!this.current(channel, run)) return null
    void this.loop(channel, run)
    return channel.generation
  }

  private async loop(channel: Channel, run: number): Promise<void> {
    const script = assemblePageScript([pollPicker], pollPicker.name, [
      channel.key,
      POLL_REPLY_CHARS
    ])
    let fast = 0
    while (this.current(channel, run)) {
      const started = Date.now()
      let raw: unknown
      try {
        raw = await runInPage(channel.wc, script, POLL_DEADLINE_MS)
      } catch {
        this.stall(channel, run)
        return
      }
      if (!this.current(channel, run)) return
      if (raw === null) {
        this.stall(channel, run)
        return
      }
      const { poll, dropped } = parsePagePoll(readJson(raw))
      for (const event of poll?.events ?? [])
        if (event.kind === 'patched')
          this.deps.onPatched(channel.sessionId, event.editId, event.generation)
      this.deps.onPoll(
        channel.sessionId,
        poll ?? { generation: channel.generation, events: [], servedFrom: [] },
        dropped
      )
      const empty = !poll || poll.events.length === 0
      fast = empty && Date.now() - started < FAST_POLL_MS ? fast + 1 : 0
      if (fast >= FAST_POLLS) {
        fast = 0
        await this.pause(channel)
      }
    }
  }

  private stall(channel: Channel, run: number): void {
    if (this.current(channel, run) && !channel.wc.isLoading()) this.deps.onStall(channel.sessionId)
  }

  private pause(channel: Channel): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        if (channel.wake === wake) channel.wake = null
        resolve()
      }
      const timer = setTimeout(wake, BACKOFF_MS)
      channel.wake = wake
    })
  }

  private current(channel: Channel, run: number): boolean {
    return this.channels.get(channel.sessionId) === channel && channel.run === run
  }

  private end(channel: Channel): void {
    if (this.channels.get(channel.sessionId) === channel) this.channels.delete(channel.sessionId)
    channel.run++
    channel.wake?.()
    channel.cleanup()
  }
}
