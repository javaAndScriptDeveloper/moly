import { expect, it, vi } from 'vitest'
import { sessionOf } from '../fixtures/session'
import { sessionNeedsYou } from '../../src/renderer/src/board-model'
import {
  askingLine,
  formQuestions,
  needsReplyCheck,
  parseReplies,
  QuickReplies,
  replyPrompt,
  savedQuestion
} from '../../src/main/agents/quick-replies'

const schema = {
  type: 'object',
  properties: {
    question_0: {
      type: 'string',
      title: 'Issue',
      oneOf: [
        { const: 'no', title: 'No' },
        { const: 'yes', title: 'Yes (Recommended)' }
      ]
    },
    question_0_custom: { type: 'string' }
  }
}
const output = JSON.stringify([
  { text: 'Yes, file it', recommended: false },
  { text: 'Yes, but without item 6', recommended: true },
  { text: 'No', recommended: false }
])

it('orders native options by recommendation and returns the selected protocol value', async () => {
  const emit = vi.fn()
  const replies = new QuickReplies(emit, vi.fn())
  const response = replies.ask('s', schema, 'File the issue?')
  expect(replies.snapshot().s).toMatchObject({
    loading: false,
    question: 'File the issue?',
    label: 'Issue',
    replies: [
      { text: 'Yes', recommended: true },
      { text: 'No', recommended: false }
    ]
  })
  replies.answer('s', 'Yes')
  expect(await response).toEqual({ action: 'accept', content: { question_0: 'yes' } })
  expect(emit).toHaveBeenLastCalledWith('s', null)
})

it('says which question on show was answered and how, but never a secret answer', async () => {
  const answered = vi.fn()
  const replies = new QuickReplies(vi.fn(), answered)
  const chosen = replies.ask('s', schema, 'File the issue?')
  const { id } = replies.snapshot().s
  replies.answerChoice('s', id, [0])
  await chosen
  expect(answered).toHaveBeenLastCalledWith('s', id, 'Yes')
  const typed = replies.ask('s', schema, 'File the issue?')
  const next = replies.snapshot().s.id
  replies.other('s', next)
  replies.answer('s', 'Only the first one')
  await typed
  expect(answered).toHaveBeenLastCalledWith('s', next, 'Only the first one')
  const secret = replies.ask(
    's',
    { properties: { key: { type: 'string', format: 'password' } } },
    'Paste the key'
  )
  replies.answer('s', 'hunter2')
  await secret
  expect(answered).toHaveBeenCalledTimes(2)
})

it('reads the full question from the title in Codex questions and keeps the header as the label', () => {
  const field = (extra: object): object => ({
    type: 'string',
    title: 'Which destination should we use?',
    oneOf: [{ const: 'a', title: 'A' }],
    _meta: { codex: { isSecret: false } },
    ...extra
  })
  expect(
    formQuestions({ properties: { q: field({ description: 'Destination' }) } }, 'Keep working')
  ).toMatchObject([{ question: 'Which destination should we use?', label: 'Destination' }])
  const [headerless] = formQuestions({ properties: { q: field({}) } }, 'Keep working')
  expect(headerless.question).toBe('Which destination should we use?')
  expect(headerless.label).toBeUndefined()
})

it('does not mark an option recommended when it says not recommended', () => {
  const [question] = formQuestions(
    {
      properties: {
        q: {
          type: 'string',
          oneOf: [
            { const: 'skip', title: 'Skip (not recommended)' },
            { const: 'go', title: 'Go (Recommended)' }
          ]
        }
      }
    },
    'Go?'
  )
  expect(question.replies).toMatchObject([
    { text: 'Go', recommended: true },
    { text: 'Skip (not recommended)', recommended: false }
  ])
})

it('leaves on screen a question whose process goes away, unless its answer is a secret', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const secret = { properties: { key: { type: 'string', format: 'password' } } }
  void replies.ask('secret', secret, 'Paste the key')
  expect(replies.isSecret('secret')).toBe(true)
  expect(replies.detachable('secret')).toBe(false)
  const response = replies.ask('plain', schema, 'File the issue?')
  expect(replies.detachable('plain')).toBe(true)
  replies.detach('plain')
  expect(await response).toEqual({ action: 'cancel' })
  expect(replies.snapshot().plain).toMatchObject({ question: 'File the issue?', restored: true })
})

it('only explicit Other hides a native question and permits a custom answer', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const response = replies.ask('s', schema, 'File it?')
  replies.dismiss('s')
  expect(replies.snapshot().s.kind).toBe('native')
  replies.other('s', replies.snapshot().s.id)
  expect(replies.snapshot()).toEqual({})
  expect(replies.hasQuestion('s')).toBe(true)
  replies.answer('s', 'Yes, without item 6')
  expect(await response).toEqual({
    action: 'accept',
    content: { question_0_custom: 'Yes, without item 6' }
  })
})

it('answers each question independently and uses Codex custom notes correctly', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const response = replies.ask(
    's',
    {
      properties: {
        destination: {
          type: 'string',
          title: 'Where?',
          oneOf: [{ const: 'Local', title: 'Local' }]
        },
        destination_note: {
          type: 'string',
          _meta: { codex: { role: 'user_note', questionId: 'destination' } }
        },
        ...schema.properties
      }
    },
    'Choose'
  )
  const firstId = replies.snapshot().s.id
  replies.answer('s', 'Remote')
  expect(replies.current('s', firstId)).toBe(false)
  replies.answer('s', 'No')
  expect(await response).toEqual({
    action: 'accept',
    content: { destination_note: 'Remote', question_0: 'no' }
  })
})

it('cancels pending forms and removes the abort listener on answer or cancellation', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const controller = new AbortController()
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const response = replies.ask('s', schema, 'File it?', controller.signal)
  controller.abort()
  expect(await response).toEqual({ action: 'cancel' })
  expect(replies.snapshot()).toEqual({})
  expect(remove).toHaveBeenCalledOnce()
  expect(replies.answer('s', 'Yes')).toBe(false)
})

it('does not offer secret fields as questions', () => {
  expect(
    formQuestions(
      { properties: { token: { type: 'string', _meta: { codex: { isSecret: true } } } } },
      'Token?'
    )
  ).toMatchObject([{ secret: true, replies: [] }])
})

it('gates generation on a question or Waiting on you and lets the model decline', async () => {
  const run = vi.fn(async () => '[]')
  const replies = new QuickReplies(vi.fn(), vi.fn())
  expect(needsReplyCheck('Done.')).toBe(false)
  await replies.generate('s', 'Done.', run)
  expect(run).not.toHaveBeenCalled()
  await replies.generate('s', 'The README example says “Ready?” but all work is done.', run)
  expect(run).toHaveBeenCalledOnce()
  expect(replies.snapshot()).toEqual({})
  await replies.generate('s', 'Waiting on you', run)
  expect(run).toHaveBeenCalledTimes(2)
})

it('preserves plain and content-specific replies and puts the named recommendation first', () => {
  expect(parseReplies(output)).toEqual([
    { text: 'Yes, but without item 6', recommended: true },
    { text: 'Yes, file it', recommended: false },
    { text: 'No', recommended: false }
  ])
  const prompt = replyPrompt([
    {
      kind: 'user',
      id: 'u',
      turnId: 't',
      content: [{ type: 'text', text: 'File these six issues' }]
    },
    {
      kind: 'agent',
      id: 'a',
      turnId: 't',
      content: [{ type: 'text', text: 'File it? Skip item 6.' }]
    }
  ])
  expect(prompt).toContain('File these six issues')
  expect(prompt).toContain('File it? Skip item 6.')
  expect(prompt).toContain('plain affirmative')
  expect(prompt).toContain('do not invent a recommendation')
})

it('shows a loading line and discards late results when typing or agent output dismisses it', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const pending = Promise.withResolvers<string>()
  let signal: AbortSignal | undefined
  const generation = replies.generate('s', 'File it?', async (abort) => {
    signal = abort
    return pending.promise
  })
  expect(replies.snapshot().s.loading).toBe(true)
  replies.dismiss('s')
  expect(signal?.aborted).toBe(true)
  pending.resolve(output)
  await generation
  expect(replies.snapshot()).toEqual({})
})

it('silently removes suggestions on failed generation or malformed model output', async () => {
  const emit = vi.fn()
  const replies = new QuickReplies(emit, vi.fn())
  await replies.generate('s', 'File it?', async () => {
    throw new Error('Unavailable')
  })
  expect(replies.snapshot()).toEqual({})
  expect(emit).toHaveBeenLastCalledWith('s', null)
  for (const invalid of [
    'not json',
    '[]',
    '[{"text":"Yes"}]',
    '[1,2]',
    JSON.stringify(Array(5).fill({ text: 'Yes', recommended: false }))
  ])
    expect(parseReplies(invalid)).toEqual([])
})

it('extracts the last JSON array surrounded by prose and handles brackets in strings', () => {
  expect(parseReplies(`Status: ready\n[]\nResult:\n${output}\nDone.`)).toEqual(parseReplies(output))
  expect(
    parseReplies(
      'Prose [{"text":"[Yes]","recommended":true},{"text":"No","recommended":false}] trailing'
    )
  ).toHaveLength(2)
  expect(parseReplies(`${output}\n[]`)).toEqual([])
})

it.each(['```js\nready?\n```', '~~~\nready?\n~~~', '`ready?`', 'https://example.test/?q=ready'])(
  'ignores non-conversational question marks in %s',
  (text) => {
    expect(needsReplyCheck(text)).toBe(false)
    expect(needsReplyCheck(`${text}\nProceed?`)).toBe(true)
  }
)

it('keeps completed generated replies across adapter stop, but aborts an in-flight request', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  await replies.generate('s', 'Proceed?', async () => output)
  const ready = replies.snapshot().s
  replies.stop('s')
  expect(replies.snapshot().s).toEqual(ready)
  const pending = Promise.withResolvers<string>()
  const run = replies.generate('s', 'Proceed?', async () => pending.promise)
  replies.stop('s')
  pending.resolve(output)
  await run
  expect(replies.snapshot()).toEqual({})
})

it('returns every multi-select choice as a protocol value', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const response = replies.ask(
    's',
    {
      properties: { picks: { type: 'array', items: { anyOf: schema.properties.question_0.oneOf } } }
    },
    'Pick'
  )
  const [yes, no] = replies.snapshot().s.replies.map(({ text }) => text)
  expect([yes, no]).toEqual(['Yes', 'No'])
  expect(replies.answerChoice('s', replies.snapshot().s.id, [1, 0])).toBe(true)
  expect(await response).toEqual({ action: 'accept', content: { picks: ['no', 'yes'] } })
})

it('uses question titles and removes the built-in None of the above option', () => {
  const questions = formQuestions(
    {
      properties: {
        question_0: { type: 'string', title: 'Choose a path?', enum: ['A', 'None of the above'] }
      }
    },
    'Generic'
  )
  expect(questions[0].question).toBe('Choose a path?')
  expect(questions[0].replies.map(({ text }) => text)).toEqual(['A'])
})

it('logs generation failures without logging model output or credentials', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const replies = new QuickReplies(vi.fn(), vi.fn())
  await replies.generate('s', 'Proceed?', async () => {
    throw new Error('secret-token')
  })
  expect(warn).toHaveBeenCalledExactlyOnceWith('Quick reply generation failed')
  warn.mockRestore()
})

it('caps recent context to four short messages', () => {
  const prompt = replyPrompt(
    Array.from({ length: 20 }, (_, i) => ({
      kind: 'agent' as const,
      id: `${i}`,
      turnId: 't',
      content: [{ type: 'text' as const, text: `${i}:` + 'x'.repeat(6000) }]
    }))
  )
  expect(prompt.length).toBeLessThan(7000)
})

it('keeps the full question, the short label and each option explanation', () => {
  const [question] = formQuestions(
    {
      properties: {
        q: {
          type: 'string',
          title: 'ENG-47',
          description: 'Create ticket ENG-47?',
          oneOf: [
            { const: 'yes', title: 'Yes (Recommended)', description: 'Adds it to the plan' },
            { const: 'no', title: 'No' }
          ]
        }
      }
    },
    'Generic'
  )
  expect(question).toMatchObject({ question: 'Create ticket ENG-47?', label: 'ENG-47' })
  expect(question.replies).toEqual([
    { text: 'Yes', recommended: true, description: 'Adds it to the plan' },
    { text: 'No', recommended: false }
  ])
})

it('uses the message as the question when the title is only a short label', () => {
  const [question] = formQuestions(
    { properties: { q: { type: 'string', title: 'Issue', enum: ['A'] } } },
    'File it?'
  )
  expect(question).toMatchObject({ question: 'File it?', label: 'Issue' })
})

it('removes the Recommended marker from generated replies', () => {
  expect(
    parseReplies(
      JSON.stringify([
        { text: 'Yes (Recommended)', recommended: true },
        { text: 'No', recommended: false }
      ])
    )
  ).toEqual([
    { text: 'Yes', recommended: true },
    { text: 'No', recommended: false }
  ])
})

it('a generated state keeps the asking line, so the text question needs the operator', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  await replies.generate(
    's',
    'Done with the plan.\nWhich colour should I use?\nI can start afterwards.',
    async () =>
      JSON.stringify([
        { text: 'Blue', recommended: true },
        { text: 'Green', recommended: false }
      ])
  )
  const snapshot = replies.snapshot()
  expect(snapshot.s.question).toBe('Which colour should I use?')
  expect(sessionNeedsYou(sessionOf('s'), [], snapshot)).toBe(true)
})

it('falls back to the first line when no line ends in a question mark', () => {
  expect(askingLine('Waiting on you.\nSecond line')).toBe('Waiting on you.')
})

it('options whose labels differ only by Recommended keep their own answer', async () => {
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const result = replies.ask(
    's',
    {
      properties: {
        q: {
          type: 'string',
          title: 'Choose?',
          oneOf: [
            { const: 'safe', title: 'Run (Recommended)' },
            { const: 'unsafe', title: 'Run' }
          ]
        }
      }
    },
    'Choose?'
  )
  const [first, second] = replies.snapshot().s.replies
  expect(first.text).not.toBe(second.text)
  expect(first.recommended).toBe(true)
  expect(replies.answerChoice('s', replies.snapshot().s.id, [0])).toBe(true)
  expect(await result).toEqual({ action: 'accept', content: { q: 'safe' } })
})

const colliding = [
  { const: 'c', title: 'Go (Recommended) (b)' },
  { const: 'd', title: 'Go (b)' },
  { const: 'a', title: 'Go (Recommended)' },
  { const: 'b', title: 'Go (Recommended)' }
]

it('answers each colliding option by its position, whatever the display texts are', async () => {
  const schema = { properties: { q: { type: 'string', oneOf: colliding } } }
  const shown = formQuestions(schema, 'Which?')[0].replies.map(({ text }) => text)
  expect(new Set(shown).size).toBeLessThan(shown.length)
  for (const [index, value] of ['c', 'a', 'b', 'd'].entries()) {
    const replies = new QuickReplies(vi.fn(), vi.fn())
    const response = replies.ask('s', schema, 'Which?')
    expect(replies.answerChoice('s', replies.snapshot().s.id, [index])).toBe(true)
    expect(await response).toEqual({ action: 'accept', content: { q: value } })
  }
})

it('answers colliding multi-select options by position', async () => {
  const schema = { properties: { q: { type: 'array', items: { anyOf: colliding } } } }
  const replies = new QuickReplies(vi.fn(), vi.fn())
  const response = replies.ask('s', schema, 'Which?')
  expect(replies.answerChoice('s', replies.snapshot().s.id, [2, 0, 1])).toBe(true)
  expect(await response).toEqual({ action: 'accept', content: { q: ['b', 'c', 'a'] } })
})

it('refuses a choice that is empty, repeated, out of range or too long for a single select', () => {
  const schema = { properties: { q: { type: 'string', oneOf: colliding } } }
  const replies = new QuickReplies(vi.fn(), vi.fn())
  void replies.ask('s', schema, 'Which?')
  for (const choice of [[], [0, 0], [4], [-1], [0, 1], [0.5]]) {
    expect(replies.answerChoice('s', replies.snapshot().s.id, choice)).toBe(false)
    expect(replies.replyTexts('s', choice)).toBeNull()
  }
})

it('saves only ready questions', () => {
  const value = {
    kind: 'generated' as const,
    id: 'question',
    question: 'Proceed?',
    loading: false,
    replies: [{ text: 'Yes', recommended: true }]
  }
  expect(savedQuestion(null)).toBeUndefined()
  expect(savedQuestion({ ...value, loading: true })).toBeUndefined()
  expect(savedQuestion(value)).toEqual(value)
})

it('saves a secret question as a bare marker with no text of the original', () => {
  const secret = {
    kind: 'native' as const,
    id: 'question',
    question: 'Private question text',
    label: 'Private label',
    loading: false as const,
    multiple: false,
    secret: true,
    restored: true,
    replies: [{ text: 'Private option', description: 'Private explanation', recommended: true }]
  }
  const saved = savedQuestion(secret)
  expect(saved).toEqual({
    kind: 'native',
    id: 'question',
    question: '',
    loading: false,
    multiple: false,
    secret: true,
    replies: []
  })
  for (const original of [
    secret.question,
    secret.label,
    secret.replies[0].text,
    secret.replies[0].description
  ])
    expect(JSON.stringify(saved)).not.toContain(original)
  expect(secret.question).toBe('Private question text')
  expect(secret.replies).toHaveLength(1)
})

it('forgets pending questions silently and resolves their requests', async () => {
  const emit = vi.fn()
  const replies = new QuickReplies(emit, vi.fn())
  const pending = replies.ask('session', schema, 'Proceed?')
  emit.mockClear()
  replies.forget('session')
  await expect(pending).resolves.toEqual({ action: 'cancel' })
  expect(replies.snapshot()).toEqual({})
  expect(replies.hasQuestion('session')).toBe(false)
  expect(emit).not.toHaveBeenCalled()
})
