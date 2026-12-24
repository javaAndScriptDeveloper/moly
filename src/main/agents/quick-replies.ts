import { randomUUID } from 'node:crypto'
import type { CreateElicitationResponse } from '@agentclientprotocol/sdk'
import type { ChatItem, QuickReply, QuickReplyState } from '../../shared/types'
import { isRecord } from '../../shared/record'
import { textOf } from '../../shared/content'
import { tEnglish } from '../../renderer/src/strings/t'
import { splitLines } from '../../shared/lines'

interface Question {
  key: string
  question: string
  label?: string
  replies: QuickReply[]
  choices: string[]
  secret: boolean
  multiple: boolean
  custom?: string
}

const RECOMMENDED = /\s*\(recommended\)/i

function withoutRecommended(label: string): string {
  return label.replace(RECOMMENDED, '').trim() || label
}

function ordered(replies: QuickReply[]): QuickReply[] {
  return [...replies].sort((a, b) => Number(b.recommended) - Number(a.recommended))
}

export function codexMeta(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !isRecord(value._meta) || !isRecord(value._meta.codex)) return {}
  return value._meta.codex
}

export function formQuestions(schema: unknown, message: string): Question[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return []
  const fields = Object.entries(schema.properties)
  return fields.flatMap(([key, field]) => {
    if (!isRecord(field)) return []
    const codex = codexMeta(field)
    if (key.endsWith('_custom') || codex.role === 'user_note') return []
    const items = isRecord(field.items) ? field.items : {}
    const secret = codex.isSecret === true || field.format === 'password'
    const choices = secret ? [] : (field.oneOf ?? items.anyOf ?? field.enum)
    const options = Array.isArray(choices)
      ? choices.flatMap((choice) => {
          const value = typeof choice === 'string' ? choice : isRecord(choice) ? choice.const : null
          if (typeof value !== 'string') return []
          const label = isRecord(choice) && typeof choice.title === 'string' ? choice.title : value
          if (/^none of the above$/i.test(label)) return []
          const description =
            isRecord(choice) && typeof choice.description === 'string' && choice.description
              ? choice.description
              : undefined
          return [{ value, label, description }]
        })
      : []
    const entries = options
      .map(({ value, label, description }) => {
        const stripped = withoutRecommended(label)
        const clash =
          options.filter((option) => withoutRecommended(option.label) === stripped).length > 1
        const reply: QuickReply = {
          text: clash ? label : stripped,
          recommended: RECOMMENDED.test(label),
          ...(description ? { description } : {})
        }
        return { reply, value }
      })
      .sort((a, b) => Number(b.reply.recommended) - Number(a.reply.recommended))
    const custom = fields.find(([id, entry]) => {
      if (id === `${key}_custom`) return true
      const meta = codexMeta(entry)
      return meta.questionId === key && meta.role === 'user_note'
    })?.[0]
    if (field.type !== 'string' && field.type !== 'array') return []
    const title = typeof field.title === 'string' ? field.title : undefined
    const description = typeof field.description === 'string' ? field.description : undefined
    // Codex puts the full question in the title and its short header in the description; Claude does the reverse.
    const [question, label] =
      typeof codex.isSecret === 'boolean'
        ? [title || message, description]
        : [description ?? (title && /[?？]$/.test(title) ? title : message || title || ''), title]
    return [
      {
        key,
        question,
        ...(label && label !== question ? { label } : {}),
        secret,
        replies: entries.map(({ reply }) => reply),
        choices: entries.map(({ value }) => value),
        multiple: field.type === 'array',
        custom
      }
    ]
  })
}

export function askingLine(message: string): string {
  const lines = splitLines(message)
    .map((line) => line.trim())
    .filter(Boolean)
  const asked = lines.findLast((line) => /[?？]$/.test(line))
  return (asked ?? lines[0] ?? '').slice(0, 240)
}

export function needsReplyCheck(message: string): boolean {
  return /[?？]|\bwaiting on you\b/i.test(
    message
      .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '')
      .replace(/(`+)[\s\S]*?\1/g, '')
      .replace(/https?:\/\/[^\s<>]+/g, '')
  )
}

export function replyPrompt(items: readonly ChatItem[]): string {
  const context = items
    .filter(
      (item): item is Extract<ChatItem, { kind: 'agent' | 'user' }> =>
        item.kind === 'agent' || item.kind === 'user'
    )
    .slice(-4)
    .map((item) => ({ role: item.kind, text: textOf(item.content).slice(-1500) }))
  return tEnglish('prompts.generateReplies', { context: JSON.stringify(context) })
}

function lastArray(output: string): unknown {
  let last: unknown = null
  for (let start = 0; start < output.length; start++) {
    if (output[start] !== '[') continue
    for (let end = start + 1; end < output.length; end++) {
      if (output[end] !== ']') continue
      try {
        const value: unknown = JSON.parse(output.slice(start, end + 1))
        last = value
        start = end
        break
      } catch {
        /* A closing bracket can occur inside a JSON string. */
      }
    }
  }
  return last
}

export function parseReplies(output: string): QuickReply[] {
  try {
    const value: unknown = lastArray(output)
    if (!Array.isArray(value) || value.length < 2 || value.length > 4) return []
    const replies: QuickReply[] = []
    for (const entry of value) {
      if (
        !isRecord(entry) ||
        typeof entry.text !== 'string' ||
        typeof entry.recommended !== 'boolean'
      )
        return []
      const text = withoutRecommended(entry.text.trim())
      if (!text || text.length > 160 || replies.some((reply) => reply.text === text)) return []
      replies.push({ text, recommended: entry.recommended })
    }
    return ordered(replies)
  } catch {
    return []
  }
}

function validChoice(choice: readonly number[], count: number): boolean {
  return (
    choice.length > 0 &&
    new Set(choice).size === choice.length &&
    choice.every((index) => Number.isInteger(index) && index >= 0 && index < count)
  )
}

interface PendingQuestion {
  // The id the question on show has, kept after Other hides it.
  shownId: string
  other: boolean
  blocking: boolean
  questions: Question[]
  content: Record<string, string | string[]>
  resolve: (response: CreateElicitationResponse) => void
}

export function savedQuestion(value: QuickReplyState | null): QuickReplyState | undefined {
  if (!value || value.loading) return undefined
  if (value.kind === 'native' && value.secret)
    return {
      kind: 'native',
      id: value.id,
      question: '',
      loading: false,
      multiple: value.multiple,
      secret: true,
      replies: []
    }
  return value
}

export class QuickReplies {
  private readonly states = new Map<string, QuickReplyState>()
  private readonly generations = new Map<string, AbortController>()
  private readonly pending = new Map<string, PendingQuestion>()

  constructor(
    private readonly emit: (sessionId: string, value: QuickReplyState | null) => void,
    private readonly answered: (sessionId: string, questionId: string, answer: string) => void
  ) {}

  restore(sessionId: string, saved: QuickReplyState): void {
    this.states.set(sessionId, { ...saved, restored: true })
  }

  restored(sessionId: string): boolean {
    return this.states.get(sessionId)?.restored === true
  }

  forget(sessionId: string): void {
    this.states.delete(sessionId)
    this.cancel(sessionId)
  }

  restoredAnswer(sessionId: string, answer: string): string | null {
    const state = this.states.get(sessionId)
    return state?.restored
      ? tEnglish('quickReplies.restoredAnswer', { question: state.question, answer })
      : null
  }

  snapshot(): Record<string, QuickReplyState> {
    return Object.fromEntries(this.states)
  }

  hasQuestion(sessionId: string): boolean {
    return this.pending.has(sessionId)
  }

  blocks(sessionId: string): boolean {
    return this.pending.get(sessionId)?.blocking === true
  }

  canAnswer(sessionId: string): boolean {
    const pending = this.pending.get(sessionId)
    return Boolean(pending && (pending.other || this.states.get(sessionId)?.kind === 'native'))
  }

  isSecret(sessionId: string): boolean {
    return this.pending.get(sessionId)?.questions[0]?.secret === true
  }

  other(sessionId: string, id: string): void {
    if (!this.current(sessionId, id)) return
    const pending = this.pending.get(sessionId)
    if (pending) pending.other = true
    this.clear(sessionId)
  }

  stop(sessionId: string): void {
    if (this.generations.has(sessionId) || this.pending.has(sessionId)) this.cancel(sessionId)
  }

  current(sessionId: string, id: string): boolean {
    return this.states.get(sessionId)?.id === id
  }

  // Whether the agent waits for one answer that can also reach it later as a message; a form of
  // several questions cannot, since a message answers only the question on screen, and a secret
  // must not become a message.
  detachable(sessionId: string): boolean {
    const pending = this.pending.get(sessionId)
    return (
      pending?.blocking === true &&
      pending.questions.length === 1 &&
      !pending.questions[0].secret &&
      Object.keys(pending.content).length === 0 &&
      this.states.has(sessionId)
    )
  }

  // The process that asked is going away: the question stays on screen, and its answer goes to the
  // session as a message.
  detach(sessionId: string): void {
    const state = this.states.get(sessionId)
    const pending = this.pending.get(sessionId)
    if (!state || !pending) return
    this.pending.delete(sessionId)
    pending.resolve({ action: 'cancel' })
    this.publish(sessionId, { ...state, restored: true })
  }

  dismiss(sessionId: string, id?: string): void {
    if (id !== undefined && !this.current(sessionId, id)) return
    if (this.pending.has(sessionId)) return
    this.clear(sessionId)
  }

  private clear(sessionId: string): void {
    this.generations.get(sessionId)?.abort()
    this.generations.delete(sessionId)
    if (this.states.delete(sessionId)) this.emit(sessionId, null)
  }

  cancel(sessionId: string): void {
    this.clear(sessionId)
    const pending = this.pending.get(sessionId)
    this.pending.delete(sessionId)
    pending?.resolve({ action: 'cancel' })
  }

  ask(
    sessionId: string,
    schema: unknown,
    message: string,
    signal?: AbortSignal,
    blocking = true
  ): Promise<CreateElicitationResponse> {
    const questions = formQuestions(schema, message)
    if (!questions.length || signal?.aborted) return Promise.resolve({ action: 'cancel' })
    this.cancel(sessionId)
    return new Promise((resolve) => {
      const cancel = (): void => this.cancel(sessionId)
      signal?.addEventListener('abort', cancel, { once: true })
      this.pending.set(sessionId, {
        shownId: '',
        other: false,
        blocking,
        questions,
        content: {},
        resolve: (response) => {
          signal?.removeEventListener('abort', cancel)
          resolve(response)
        }
      })
      this.showQuestion(sessionId)
    })
  }

  replyTexts(sessionId: string, choice: readonly number[]): string[] | null {
    const state = this.states.get(sessionId)
    if (!state || state.loading || !validChoice(choice, state.replies.length)) return null
    if (choice.length > 1 && !(state.kind === 'native' && state.multiple)) return null
    return choice.map((index) => state.replies[index].text)
  }

  answerChoice(sessionId: string, id: string, choice: readonly number[]): boolean {
    const pending = this.pending.get(sessionId)
    const question = pending?.questions[0]
    if (!pending || !question || !this.current(sessionId, id) || !this.canAnswer(sessionId))
      return false
    if (!validChoice(choice, question.choices.length) || (choice.length > 1 && !question.multiple))
      return false
    const values = choice.map((index) => question.choices[index])
    const said = choice.map((index) => question.replies[index].text).join(', ')
    this.settle(sessionId, pending, question.key, question.multiple ? values : values[0], said)
    return true
  }

  answer(sessionId: string, text: string): boolean {
    const pending = this.pending.get(sessionId)
    const question = pending?.questions[0]
    if (!pending || !question || !this.canAnswer(sessionId)) return false
    const i = question.replies.findIndex((reply) => reply.text === text)
    const value = i < 0 ? undefined : question.choices[i]
    const key = value === undefined && question.custom ? question.custom : question.key
    const typed = value ?? text
    this.settle(
      sessionId,
      pending,
      key,
      question.multiple && key === question.key ? [typed] : typed,
      text
    )
    return true
  }

  private settle(
    sessionId: string,
    pending: PendingQuestion,
    key: string,
    answer: string | string[],
    said: string
  ): void {
    pending.content[key] = answer
    // A secret answer goes only to the agent.
    if (!pending.questions[0]?.secret) this.answered(sessionId, pending.shownId, said)
    pending.questions.shift()
    pending.other = false
    this.clear(sessionId)
    if (pending.questions.length) this.showQuestion(sessionId)
    else {
      this.pending.delete(sessionId)
      pending.resolve({ action: 'accept', content: pending.content })
    }
  }

  async generate(
    sessionId: string,
    message: string,
    run: (signal: AbortSignal) => Promise<string>
  ): Promise<void> {
    if (!needsReplyCheck(message) || this.pending.has(sessionId)) return
    this.dismiss(sessionId)
    const controller = new AbortController()
    this.generations.set(sessionId, controller)
    const value: QuickReplyState = {
      kind: 'generated',
      id: randomUUID(),
      question: askingLine(message),
      loading: true,
      replies: []
    }
    this.publish(sessionId, value)
    let replies: QuickReply[] = []
    try {
      replies = parseReplies(await run(controller.signal))
    } catch {
      if (!controller.signal.aborted) console.warn('Quick reply generation failed')
    }
    if (this.generations.get(sessionId) !== controller) return
    this.generations.delete(sessionId)
    if (replies.length) this.publish(sessionId, { ...value, loading: false, replies })
    else this.dismiss(sessionId)
  }

  private showQuestion(sessionId: string): void {
    const pending = this.pending.get(sessionId)
    const question = pending?.questions[0]
    if (!pending || !question) return
    pending.shownId = randomUUID()
    this.publish(sessionId, {
      kind: 'native',
      multiple: question.multiple,
      secret: question.secret,
      id: pending.shownId,
      question: question.question,
      ...(question.label ? { label: question.label } : {}),
      loading: false,
      replies: question.replies
    })
  }

  private publish(sessionId: string, value: QuickReplyState): void {
    this.states.set(sessionId, value)
    this.emit(sessionId, value)
  }
}
