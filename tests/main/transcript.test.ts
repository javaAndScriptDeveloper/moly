import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { promptHash, TOOL_INPUT_STRING_LIMIT, Transcript } from '../../src/main/agents/transcript'
import { plural, t, tEnglish } from '../../src/renderer/src/strings/t'
import { textOf } from '../../src/shared/content'
import { firstOutputLine, TOOL_OUTPUT_LIMIT } from '../../src/shared/tool-output'
import type { ChatEvent, ChatItem } from '../../src/shared/types'

afterEach(() => vi.useRealTimers())

it('reads the images note of an answer as waiting until its queued entry goes out, and drops it when the entry leaves unsent', () => {
  const transcript = new Transcript(() => {})
  const noteOf = (id: string): unknown => {
    const item = transcript.view().find((entry) => entry.id === id)
    return item?.kind === 'user' ? item.answerImages : undefined
  }
  const first = transcript.injectUser([{ type: 'text', text: 'Yes' }])
  const second = transcript.injectUser([{ type: 'text', text: 'No' }])
  const third = transcript.injectUser([{ type: 'text', text: 'Maybe' }])
  transcript.noteAnswerImages(first, 2, 'queued-1')
  transcript.noteAnswerImages(second, 1, 'queued-2')
  transcript.noteAnswerImages(third, 1, 'queued-3')
  expect(noteOf(first)).toEqual({ count: 2, queuedEntryId: 'queued-1' })
  transcript.answerImagesSent('queued-1')
  transcript.dropWaitingAnswerImages(new Set(['queued-3']))
  expect(noteOf(first)).toEqual({ count: 2 })
  expect(noteOf(second)).toBeUndefined()
  expect(noteOf(third)).toEqual({ count: 1, queuedEntryId: 'queued-3' })
})

it('collects only the current turn agent text in order with a blank line between messages', () => {
  const transcript = new Transcript(() => {})
  expect(transcript.turnText()).toBe('')
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Earlier prompt' }])
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Earlier reply' }
  })
  transcript.closeTurn('end_turn')
  expect(transcript.turnText()).toBe('')
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Write the handover' }])
  for (const text of ['Handover: ', 'preserve context.']) {
    transcript.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  }
  transcript.apply({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Prepare status' }
  })
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Run tests',
    kind: 'execute',
    status: 'completed',
    rawOutput: 'all tests passed'
  })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Status: complete.' }
  })
  expect(transcript.turnText()).toBe('Handover: preserve context.\n\nStatus: complete.')
  expect(transcript.finalMessage()).toBe('Status: complete.')
})

it('starts a new item when the agent names another message and keeps the id on agent and thought items', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Go' }])
  const chunk = (
    sessionUpdate: 'agent_message_chunk' | 'agent_thought_chunk',
    text: string,
    messageId?: string
  ): void => transcript.apply({ sessionUpdate, content: { type: 'text', text }, messageId })
  chunk('agent_thought_chunk', 'think ', 'm0')
  chunk('agent_thought_chunk', 'more', 'm0')
  chunk('agent_message_chunk', 'Hel', 'm1')
  chunk('agent_message_chunk', 'lo', 'm1')
  chunk('agent_message_chunk', ' world')
  chunk('agent_message_chunk', 'Notice', 'm2')
  chunk('agent_message_chunk', 'Back', 'm1')
  const [, thought, ...replies] = transcript.snapshot()
  expect(thought).toMatchObject({ kind: 'thought', messageId: 'm0' })
  expect(replies.map((item) => [item.kind, item.kind === 'agent' && item.messageId])).toEqual([
    ['agent', 'm1'],
    ['agent', 'm2'],
    ['agent', 'm1']
  ])
  expect(replies.map((item) => (item.kind === 'agent' ? textOf(item.content) : ''))).toEqual([
    'Hello world',
    'Notice',
    'Back'
  ])
  expect(new Set(replies.map((item) => item.turnId)).size).toBe(1)
})

it('starts a new item when an id follows an item that has none, and still reads adjacent messages as one final reply', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Go' }])
  const say = (text: string, messageId?: string): void =>
    transcript.apply({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
      messageId
    })
  say('Working. ')
  say('Done.', 'final')
  const replies = transcript.snapshot().flatMap((item) => (item.kind === 'agent' ? [item] : []))
  expect(replies.map((item) => [textOf(item.content), item.messageId])).toEqual([
    ['Working. ', undefined],
    ['Done.', 'final']
  ])
  expect(transcript.finalMessage()).toBe('Working. Done.')
  expect(transcript.turnText()).toBe('Working. Done.')
})

it('reads only the messages after a tool call as the final reply', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Go' }])
  const say = (text: string, messageId: string): void =>
    transcript.apply({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
      messageId
    })
  say('Before.', 'a')
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 't',
    title: 'Run',
    status: 'completed'
  })
  say('One. ', 'b')
  say('Two.', 'c')
  expect(transcript.finalMessage()).toBe('One. Two.')
})

it('leaves messageId off replies that arrive without one', () => {
  const transcript = new Transcript(() => {})
  transcript.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'b' },
    messageId: null
  })
  const [reply] = transcript.snapshot()
  expect(reply).not.toHaveProperty('messageId')
  expect(reply).toMatchObject({ content: [{ type: 'text', text: 'ab' }] })
})

it('retains tool identity and renders AIR command output when content is absent', () => {
  const transcript = new Transcript(() => {})
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Bash',
    status: 'pending',
    rawInput: { command: 'npm test' },
    _meta: { claudeCode: { toolName: 'Bash' }, jetbrains: { air: { commandTitle: 'Run tests' } } }
  })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    status: 'completed',
    rawOutput: 'all tests passed'
  })
  expect(transcript.snapshot()).toMatchObject([
    {
      kind: 'tool',
      toolName: 'Bash',
      title: 'Run tests',
      input: { command: 'npm test' },
      output: 'all tests passed'
    }
  ])
})

it('a failed replay restores the previous transcript without publishing partial history', () => {
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'original' }])
  const original = transcript.snapshot()
  events.length = 0
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: 'partial' }
  })
  transcript.abortReplay()
  expect(transcript.snapshot()).toEqual(original)
  expect(events).toEqual([])
})

it('retains one-shot tool metadata while input and output arrive incrementally', () => {
  const transcript = new Transcript(() => {})
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Read',
    _meta: {
      claudeCode: { toolName: 'Read' },
      jetbrains: {
        air: {
          skill: { name: 'Guide' },
          mcp: { server: 'local' },
          subagent: { sessionId: 'child:2' },
          commandTitle: 'Read guide'
        }
      }
    }
  })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    rawInput: { path: 'README.md' },
    _meta: {
      claudeCode: { toolResponse: { status: 'ok' } },
      jetbrains: { air: { permission: 'read' } }
    }
  })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool',
    title: 'Read README.md',
    status: 'completed',
    rawOutput: [{ type: 'text', text: 'guide text' }]
  })
  expect(transcript.snapshot()).toMatchObject([
    {
      title: 'Read guide',
      input: { path: 'README.md' },
      toolName: 'Read',
      meta: {
        claudeCode: { toolName: 'Read', toolResponse: { status: 'ok' } },
        jetbrains: { air: { skill: { name: 'Guide' }, permission: 'read' } }
      },
      output: 'guide text'
    }
  ])
})

it('replaces input on updates and publishes it even alongside an output delta', () => {
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'call',
    title: 'Read',
    rawInput: { path: 'old' }
  })
  events.length = 0
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call',
    rawInput: { path: 'new' },
    _meta: { terminal_output_delta: { data: 'out' } }
  })
  expect(transcript.snapshot()).toMatchObject([{ input: { path: 'new' }, output: 'out' }])
  expect(events).toMatchObject([{ type: 'chat', item: { input: { path: 'new' } } }])
})

it.each([false, true])(
  'caps nested input strings without changing the raw wrapper (replay: %s)',
  (replay) => {
    const transcript = new Transcript(() => {})
    if (replay) transcript.startReplay()
    const long = 'x'.repeat(TOOL_INPUT_STRING_LIMIT + 100)
    const exact = 'y'.repeat(TOOL_INPUT_STRING_LIMIT)
    const rawInput = {
      server: 'molylab',
      tool: 'write_file',
      arguments: { path: '/a', content: long, entries: [long, exact, null, 7, false] }
    }
    transcript.apply({ sessionUpdate: 'tool_call', toolCallId: 'write', title: 'Write', rawInput })
    transcript.apply({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'write',
      status: 'completed'
    })
    if (replay) transcript.endReplay()
    const cut = `${'x'.repeat(TOOL_INPUT_STRING_LIMIT - 1)}…`
    expect(transcript.snapshot()[0]).toMatchObject({
      input: {
        ...rawInput,
        arguments: { path: '/a', content: cut, entries: [cut, exact, null, 7, false] }
      }
    })
    expect(rawInput.arguments.content).toBe(long)
    rawInput.arguments.path = '/changed'
    expect(transcript.snapshot()[0]).toMatchObject({ input: { arguments: { path: '/a' } } })
  }
)

it.each(['raw input', null, ['a', 1]])('keeps non-object raw input: %j', (rawInput) => {
  const transcript = new Transcript(() => {})
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'call', rawInput })
  expect(transcript.snapshot()).toMatchObject([{ input: rawInput }])
})

it('redacts credentials before publishing or storing tool input', () => {
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'call',
    title: 'Run',
    rawInput: {
      command: 'API_TOKEN=example-value command',
      arguments: { api_key: 'example-key', path: '/a' }
    }
  })
  const input = {
    command: 'API_TOKEN=[redacted] command',
    arguments: { api_key: '[redacted]', path: '/a' }
  }
  expect(transcript.snapshot()).toMatchObject([{ input }])
  expect(events).toMatchObject([{ type: 'chat', item: { input } }])
})

it('redacts private keys in named fields and embedded PEM blocks', () => {
  const transcript = new Transcript(() => {})
  const pem = ['-----BEGIN PRIVATE KEY-----', 'example', '-----END PRIVATE KEY-----'].join('\n')
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'call',
    title: 'Run',
    rawInput: { privateKey: 'example', command: `use ${pem}` }
  })
  expect(transcript.snapshot()).toMatchObject([
    { input: { privateKey: '[redacted]', command: 'use [redacted]' } }
  ])
})

it('keeps diff content when output arrives separately', () => {
  const transcript = new Transcript(() => {})
  const content = [{ type: 'diff' as const, path: '/w/file', oldText: 'old', newText: 'new' }]
  transcript.apply({ sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Edit', content })
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'edit', rawOutput: 'done' })
  expect(transcript.snapshot()).toMatchObject([{ content, output: 'done' }])
})

it('accumulates terminal chunks without retaining them as metadata', () => {
  const transcript = new Transcript(() => {})
  const content = [{ type: 'terminal' as const, terminalId: 'cmd' }]
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'cmd',
    title: 'npm test',
    kind: 'execute',
    status: 'in_progress',
    content,
    _meta: { terminal_info: { terminal_id: 'cmd', cwd: '/w' } }
  })
  for (const data of ['line 1\n', 'line 2\n']) {
    transcript.apply({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd',
      _meta: { terminal_output_delta: { terminal_id: 'cmd', data } }
    })
  }
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'cmd',
    status: 'completed',
    _meta: { terminal_exit: { terminal_id: 'cmd', exit_code: 0, signal: null } }
  })
  expect(transcript.snapshot()).toMatchObject([
    {
      content,
      output: 'line 1\nline 2\n',
      meta: {
        terminal_info: { terminal_id: 'cmd', cwd: '/w' },
        terminal_exit: { terminal_id: 'cmd', exit_code: 0, signal: null }
      }
    }
  ])
  expect(transcript.snapshot()[0]).not.toHaveProperty('meta.terminal_output_delta')
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'cmd',
    _meta: { terminal_output: { terminal_id: 'cmd', data: 'replaced' } }
  })
  expect(transcript.snapshot()).toMatchObject([{ content, output: 'replaced' }])
  expect(transcript.snapshot()[0]).not.toHaveProperty('meta.terminal_output')
})

function startCommand(transcript: Transcript): void {
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'cmd',
    title: 'npm test',
    kind: 'execute',
    status: 'in_progress'
  })
}

function outputDelta(data: string): Parameters<Transcript['apply']>[0] {
  return {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'cmd',
    _meta: { terminal_output_delta: { terminal_id: 'cmd', data } }
  }
}

it('10,000 bytes of terminal output send each byte once, not the whole output again', () => {
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  startCommand(transcript)
  events.length = 0
  for (let i = 0; i < 10_000; i++) transcript.apply(outputDelta('x'))
  expect(events).toHaveLength(10_000)
  expect(events.every((event) => event.type === 'chat-tool-output' && event.text === 'x')).toBe(
    true
  )
  expect(transcript.snapshot()).toMatchObject([{ output: 'x'.repeat(10_000) }])
})

it('keeps the tail of a long output under a truncation line', () => {
  const transcript = new Transcript(() => {})
  startCommand(transcript)
  const chunk = 'y'.repeat(1_000)
  for (let i = 0; i < TOOL_OUTPUT_LIMIT / 1_000 + 5; i++) transcript.apply(outputDelta(chunk))
  transcript.apply(outputDelta('last line\n'))
  const [tool] = transcript.snapshot()
  const output = tool.kind === 'tool' ? (tool.output ?? '') : ''
  expect(output).toHaveLength(TOOL_OUTPUT_LIMIT)
  expect(output.startsWith(`${tEnglish('chat.outputTruncated')}\n`)).toBe(true)
  expect(output.endsWith(`${chunk}last line\n`)).toBe(true)
})

it('marks truncated output in English whatever language Moly shows', async () => {
  vi.resetModules()
  const strings = await import('../../src/renderer/src/strings/t')
  strings.setLanguage('ru')
  const { outputTail } = await import('../../src/shared/tool-output')
  const [marker] = outputTail('line\n'.repeat(TOOL_OUTPUT_LIMIT)).split('\n')
  expect(marker).toBe(tEnglish('chat.outputTruncated'))
})

it('keeps whole numbered lines after truncating streamed terminal output', () => {
  const transcript = new Transcript(() => {})
  startCommand(transcript)
  for (let i = 0; i < 10_000; i++) {
    transcript.apply(outputDelta(`row ${String(i).padStart(5, '0')}\n`))
  }
  const [tool] = transcript.snapshot()
  const output = tool.kind === 'tool' ? (tool.output ?? '') : ''
  expect(output.length).toBeLessThanOrEqual(TOOL_OUTPUT_LIMIT)
  const [marker, ...lines] = output.split('\n')
  expect(marker).toBe(tEnglish('chat.outputTruncated'))
  expect(lines.pop()).toBe('')
  expect(lines.length).toBeGreaterThan(0)
  for (const line of lines) expect(line).toMatch(/^row \d{5}$/)
  expect(firstOutputLine(output)).toMatch(/^row \d{5}$/)
})

it('restores app prompt labels after chunked replay', () => {
  const appText = 'Continue this task.'
  const transcript = new Transcript(
    () => {},
    () => [{ hash: promptHash(appText), origin: 'continue' }]
  )
  transcript.startReplay()
  for (const [messageId, chunks] of [
    ['user', ['Fix ', 'the parser.']],
    ['app', ['Continue ', 'this task.']]
  ] as const) {
    for (const chunk of chunks)
      transcript.apply({
        sessionUpdate: 'user_message_chunk',
        messageId,
        content: { type: 'text', text: chunk }
      })
  }
  transcript.endReplay()
  expect(
    transcript
      .snapshot()
      .filter((item) => item.kind === 'user')
      .map((item) => item.origin)
  ).toEqual([undefined, 'continue'])
})

it('hides task rules after chunked replay while retaining the prompt origin', () => {
  const prompt = '<moly-task-rules>\nrules\n</moly-task-rules>\n\n  user words'
  const transcript = new Transcript(
    () => {},
    () => [{ hash: promptHash(prompt), origin: 'spawn' }]
  )
  transcript.startReplay()
  for (const text of [prompt.slice(0, 12), prompt.slice(12, 40), prompt.slice(40)]) {
    transcript.apply({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })
  }
  transcript.endReplay()
  expect(transcript.snapshot()[0]).toMatchObject({
    kind: 'user',
    origin: 'spawn',
    content: [{ type: 'text', text: '  user words' }]
  })
})

it('openTurn and injectUser show the blocks they are given', () => {
  const transcript = new Transcript(() => {})
  const content = [
    { type: 'image' as const, mimeType: 'image/png', data: 'png' },
    { type: 'text' as const, text: 'look' }
  ]
  transcript.openTurn(randomUUID(), content)
  transcript.injectUser(content)
  expect(transcript.snapshot()).toEqual([
    expect.objectContaining({ content }),
    expect.objectContaining({ content })
  ])
})

it('view returns the live items without cloning', () => {
  const transcript = new Transcript(() => {})
  const items = transcript.view()
  transcript.notice('hello')
  expect(transcript.view()).toBe(items)
  expect(items).toHaveLength(1)
  expect(items[0]).toBe(transcript.view()[0])
})

it('restores slash command images using the replayed message id', () => {
  const transcript = new Transcript(() => {})
  const png = { type: 'image' as const, mimeType: 'image/png', data: 'iVBORw0KGgo=' }
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    messageId: 'U1',
    content: { type: 'text', text: '/shapeprobe' }
  })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Reply' }
  })
  transcript.endReplay(new Map([['U1', [png]]]))
  expect(transcript.snapshot()[0]).toMatchObject({
    kind: 'user',
    content: [{ type: 'text', text: '/shapeprobe' }, png]
  })
})

it('moves an image in an MCP tool result into content so truncating the output cannot cut it', () => {
  const transcript = new Transcript(() => {})
  const data = 'A'.repeat(TOOL_OUTPUT_LIMIT * 3)
  transcript.apply({ sessionUpdate: 'tool_call', toolCallId: 'shot', title: 'take_screenshot' })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'shot',
    status: 'completed',
    rawOutput: {
      result: {
        content: [
          { type: 'text', text: 'Took a screenshot' },
          { type: 'image', mimeType: 'image/png', data }
        ]
      },
      error: null
    }
  })
  expect(transcript.snapshot()).toMatchObject([
    {
      kind: 'tool',
      output: 'Took a screenshot',
      content: [{ type: 'content', content: { type: 'image', mimeType: 'image/png', data } }]
    }
  ])
})

it.each(['completed', 'failed'] as const)(
  'records the first %s timestamp in snapshots and updates',
  (status) => {
    vi.useFakeTimers()
    vi.setSystemTime('2026-11-13T12:00:00.000Z')
    const events: ChatEvent[] = []
    const transcript = new Transcript((event) => events.push(event))
    transcript.apply({
      sessionUpdate: 'tool_call',
      toolCallId: 'timed',
      title: 'Read',
      status: 'in_progress'
    })
    expect(transcript.snapshot()[0]).not.toHaveProperty('completedAt')
    vi.setSystemTime('2026-11-13T12:00:05.000Z')
    transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'timed', status })
    const completed = transcript.snapshot()[0]
    vi.setSystemTime('2026-11-13T12:01:20.000Z')
    expect(completed).toHaveProperty('completedAt', '2026-11-13T12:00:05.000Z')
    expect(events.at(-1)).toEqual({ type: 'chat', item: completed })
    transcript.apply({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'timed',
      status,
      rawOutput: 'later output'
    })
    expect(transcript.snapshot()[0]).toMatchObject({ ...completed, output: 'later output' })
    expect(transcript.snapshot()[0]).toHaveProperty('completedAt', '2026-11-13T12:00:05.000Z')
  }
)

it('timestamps a tool first seen complete but does not invent completion times during replay', () => {
  const transcript = new Transcript(() => {})
  const update = {
    sessionUpdate: 'tool_call',
    toolCallId: 'done',
    title: 'Read',
    status: 'completed'
  } as const
  transcript.apply(update)
  expect(transcript.snapshot()[0]).toHaveProperty('completedAt', expect.any(String))
  transcript.clear()
  transcript.startReplay()
  transcript.apply(update)
  transcript.endReplay()
  expect(transcript.snapshot()[0]).not.toHaveProperty('completedAt')
})

it.each(['handover', 'continuation'] as const)(
  'restores the %s marker independently of wording',
  (process) => {
    const transcript = new Transcript(
      () => {},
      () => [
        {
          hash: promptHash('different wording'),
          origin: 'compact',
          process,
          compactOutcome: { status: 'stopped' }
        }
      ]
    )
    transcript.startReplay()
    transcript.apply({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'different wording' }
    })
    transcript.endReplay()
    expect(transcript.snapshot()).toContainEqual(
      expect.objectContaining({
        kind: 'user',
        process,
        compactOutcome: { status: 'stopped' }
      })
    )
    expect(transcript.snapshot().some((item) => item.kind === 'notice')).toBe(false)
  }
)

it.each(['writing', 'fallback', 'native', 'stopped', 'failed', 'written'] as const)(
  'settles unfinished compact status %s on replay without changing persisted metadata',
  (status) => {
    const compactOutcome = { status }
    const transcript = new Transcript(
      () => {},
      () => [
        { hash: promptHash('handover'), origin: 'compact', process: 'handover', compactOutcome }
      ]
    )
    transcript.startReplay()
    transcript.apply({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'handover' }
    })
    transcript.endReplay()
    expect(transcript.snapshot()).toContainEqual(
      expect.objectContaining({
        kind: 'user',
        process: 'handover',
        compactOutcome: {
          status: status === 'writing' || status === 'fallback' ? 'stopped' : status
        }
      })
    )
    expect(compactOutcome.status).toBe(status)
  }
)

it('keeps Moly items and only appends notices received during replay', () => {
  const transcript = new Transcript(() => {})
  transcript.notice('existing')
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'Moly prompt' }])
  transcript.closeTurn('end_turn')
  const saved = transcript.snapshot()
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'different replay' }
  })
  transcript.notice('during replay')
  transcript.endReplay()
  expect(transcript.snapshot()).toEqual([
    ...saved,
    expect.objectContaining({ kind: 'notice', text: 'during replay' })
  ])
})

it('takes agent replay for a notice-only chat and retains the notices', () => {
  const transcript = new Transcript(() => {})
  transcript.notice('existing')
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'history' }
  })
  transcript.endReplay()
  expect(transcript.snapshot().map((item) => item.kind)).toEqual(['notice', 'agent', 'turn-end'])
})

it('restores tool lookup, isolates saved data and clears tool references', () => {
  const transcript = new Transcript(() => {})
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Read',
    status: 'pending'
  })
  const saved = transcript.snapshot()
  transcript.restore(saved)
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' })
  expect(transcript.snapshot()).toHaveLength(1)
  expect(transcript.snapshot()[0]).toMatchObject({ status: 'completed' })
  expect(saved[0]).toMatchObject({ status: 'pending' })
  transcript.startReplay()
  transcript.abortReplay()
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', title: 'After abort' })
  expect(transcript.snapshot()[0]).toMatchObject({ title: 'After abort' })
  transcript.clear()
  expect(transcript.snapshot()).toEqual([])
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'failed' })
  expect(transcript.snapshot()).toHaveLength(1)
})

function replayTurn(
  transcript: Transcript,
  messageId: string,
  prompt: string,
  reply?: string
): void {
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    messageId,
    content: { type: 'text', text: prompt }
  })
  if (reply)
    transcript.apply({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: reply }
    })
}

it('appends replayed turns the saved chat lacks and keeps its notices', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'first' }])
  transcript.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one' } })
  transcript.closeTurn('end_turn')
  transcript.notice('Moly only')
  const saved = transcript.snapshot()
  transcript.startReplay()
  replayTurn(transcript, 'm1', 'first', 'one')
  replayTurn(transcript, 'm2', 'HOLD', 'partial')
  transcript.endReplay()
  const items = transcript.snapshot()
  expect(items.slice(0, saved.length)).toEqual(saved)
  expect(items.slice(saved.length).map((item) => item.kind)).toEqual(['user', 'agent', 'turn-end'])
  expect(items[saved.length]).toMatchObject({ content: [{ text: 'HOLD' }] })
})

it.each([
  {
    name: 'multiple saved text blocks',
    blocks: ['first part', 'second part'],
    prompt: 'first part\n\nsecond part'
  },
  {
    name: 'a riding message omitted from the save',
    blocks: ['first entry', 'second entry'],
    prompt: 'first entry\n\nriding message\n\nsecond entry'
  }
])('recovers the unfinished reply with $name', ({ blocks, prompt }) => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(
    randomUUID(),
    blocks.map((text) => ({ type: 'text', text }))
  )
  transcript.startReplay()
  replayTurn(transcript, 'm1', prompt, 'Recovered reply')
  transcript.endReplay()
  expect(transcript.snapshot()).toMatchObject([
    { kind: 'user' },
    { kind: 'agent', content: [{ text: 'Recovered reply' }] }
  ])
})

it('matches the last saved prompt by occurrence when prompts repeat', () => {
  const transcript = new Transcript(() => {})
  for (const reply of ['a', 'b']) {
    transcript.openTurn(randomUUID(), [{ type: 'text', text: 'again' }])
    transcript.apply({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: reply }
    })
    transcript.closeTurn('end_turn')
  }
  const saved = transcript.snapshot()
  transcript.startReplay()
  replayTurn(transcript, 'm1', 'again', 'a')
  replayTurn(transcript, 'm2', 'again', 'b')
  replayTurn(transcript, 'm3', 'again', 'c')
  transcript.endReplay()
  const items = transcript.snapshot()
  expect(items).toHaveLength(saved.length + 3)
  expect(items.at(-2)).toMatchObject({ kind: 'agent', content: [{ text: 'c' }] })
})

it('completes a turn the saved chat caught unfinished from the replay and keeps its notices', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'HOLD' }])
  transcript.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'par' } })
  transcript.notice('Moly only')
  transcript.startReplay()
  replayTurn(transcript, 'm1', 'HOLD', 'partial and more')
  replayTurn(transcript, 'm2', 'next', 'later')
  transcript.endReplay()
  expect(transcript.snapshot().map((item) => item.kind)).toEqual([
    'user',
    'agent',
    'turn-end',
    'notice',
    'user',
    'agent',
    'turn-end'
  ])
  expect(transcript.snapshot()[1]).toMatchObject({ content: [{ text: 'partial and more' }] })
})

it('leaves the interrupted last turn open when completing it from the replay', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'HOLD' }])
  transcript.apply({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'par' } })
  transcript.startReplay()
  replayTurn(transcript, 'm1', 'HOLD', 'partial and more')
  transcript.endReplay()
  const items = transcript.snapshot()
  expect(items.map((item) => item.kind)).toEqual(['user', 'agent'])
  expect(items[1]).toMatchObject({ content: [{ text: 'partial and more' }] })
})

it('replaces unanswered continue prompts and their turn endings', () => {
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  for (let i = 0; i < 2; i++) {
    transcript.openTurn(randomUUID(), [{ type: 'text', text: 'continue' }], 'continue')
    transcript.closeTurn('error')
  }
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'continue' }], 'continue')
  expect(transcript.snapshot()).toMatchObject([{ kind: 'user', origin: 'continue' }])
  expect(events.filter((event) => event.type === 'chat-replace')).toHaveLength(2)
})

it.each(['agent', 'tool', 'notice'] as const)(
  'keeps continue prompts separated by %s output',
  (kind) => {
    const transcript = new Transcript(() => {})
    transcript.openTurn(randomUUID(), [{ type: 'text', text: 'continue' }], 'continue')
    if (kind === 'notice') transcript.notice('notice')
    else if (kind === 'tool')
      transcript.apply({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Read' })
    else
      transcript.apply({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Working' }
      })
    transcript.closeTurn('error')
    transcript.openTurn(randomUUID(), [{ type: 'text', text: 'continue' }], 'continue')
    expect(transcript.snapshot().filter((item) => item.kind === 'user')).toHaveLength(2)
  }
)

function replayWork(transcript: Transcript): void {
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    messageId: 'one',
    content: { type: 'text', text: 'work' }
  })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'complete response' }
  })
  transcript.endReplay()
}

it('replaying the same history into a chat that holds it again changes nothing', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'work' }])
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'part' }
  })
  replayWork(transcript)
  const once = transcript.snapshot()
  expect(once.filter((item) => item.kind === 'agent')).toHaveLength(1)
  const reopened = new Transcript(() => {})
  reopened.restore(once)
  replayWork(reopened)
  expect(reopened.snapshot()).toEqual(once)
})

it('replay drops continue prompts the agent recorded and never answered', () => {
  const transcript = new Transcript(() => {})
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'work' }])
  transcript.closeTurn('error')
  transcript.openTurn(randomUUID(), [{ type: 'text', text: t('prompts.continue') }], 'continue')
  transcript.closeTurn('error')
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    messageId: 'a',
    content: { type: 'text', text: 'work' }
  })
  for (const id of ['b', 'c'])
    transcript.apply({
      sessionUpdate: 'user_message_chunk',
      messageId: id,
      content: { type: 'text', text: t('prompts.continue') }
    })
  transcript.endReplay()
  expect(transcript.snapshot().filter((item) => item.kind === 'user')).toHaveLength(2)
})

it('replays only operator text and keeps added context in a separate app item', () => {
  const prompt = 'restart notice\n\nmessage envelope\n\noperator words'
  const transcript = new Transcript(
    () => {},
    () => [
      {
        hash: promptHash(prompt),
        origin: 'user',
        display: {
          texts: [[prompt.indexOf('operator words'), prompt.length]],
          context: [[0, 'restart notice'.length]]
        }
      }
    ]
  )
  transcript.startReplay()
  replayTurn(transcript, 'mixed', prompt, 'reply')
  transcript.endReplay()
  expect(
    transcript.snapshot().find((item) => item.kind === 'user' && item.context)
  ).not.toHaveProperty('origin')
  expect(transcript.snapshot().filter((item) => item.kind === 'user')).toMatchObject([
    { context: true, content: [{ type: 'text', text: 'restart notice' }] },
    { origin: 'user', content: [{ type: 'text', text: 'operator words' }] }
  ])
})

it('timestamps each live reply once and publishes the whole turn duration only on close', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-15T10:30:00Z'))
  const events: ChatEvent[] = []
  const transcript = new Transcript((event) => events.push(event))
  transcript.openTurn(randomUUID(), [{ type: 'text', text: 'hello' }])
  vi.advanceTimersByTime(10_000)
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'First' }
  })
  vi.advanceTimersByTime(10_000)
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: ' reply' }
  })
  transcript.apply({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'thinking' }
  })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Second' }
  })
  const replies = (): Extract<ChatItem, { kind: 'agent' | 'thought' }>[] =>
    transcript.snapshot().flatMap((item) => (item.kind === 'agent' ? [item] : []))
  expect(replies()).toMatchObject([
    { createdAt: '2026-11-15T10:30:10.000Z', content: [{ text: 'First reply' }] },
    { createdAt: '2026-11-15T10:30:20.000Z' }
  ])
  expect(replies().every((item) => item.durationMs === undefined)).toBe(true)
  vi.advanceTimersByTime(52_000)
  transcript.closeTurn('end_turn')
  expect(replies().map((item) => item.durationMs)).toEqual([72_000, 72_000])
  expect(
    events.filter((event) => event.type === 'chat' && event.item.kind === 'agent').slice(-2)
  ).toMatchObject([{ item: { durationMs: 72_000 } }, { item: { durationMs: 72_000 } }])
})

it('does not invent reply times or durations for replayed history', () => {
  const transcript = new Transcript(() => {})
  transcript.startReplay()
  replayTurn(transcript, 'm1', 'hello', 'old reply')
  transcript.endReplay()
  const reply = transcript.snapshot().find((item) => item.kind === 'agent')
  expect(reply).not.toHaveProperty('createdAt')
  expect(reply).not.toHaveProperty('durationMs')
})

it.each([false, true])('shows text-only MCP failures as text (wrapped: %s)', (wrapped) => {
  const transcript = new Transcript(() => {})
  const message = 'Error starting generation: Requires basic plan or higher.'
  const result = {
    isError: true,
    content: [
      { type: 'text', text: message },
      { type: 'text', text: 'Choose another model.' }
    ]
  }
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'generation',
    title: 'generate_image'
  })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'generation',
    status: 'failed',
    rawOutput: wrapped ? { result, error: null } : result
  })
  expect(transcript.snapshot()).toMatchObject([
    { kind: 'tool', output: `${message}\nChoose another model.` }
  ])
})

it('keeps the finished Higgsfield results a forwarded call reports, structuredContent included', () => {
  const transcript = new Transcript(() => {})
  const url = 'https://cdn.higgsfield.ai/clip.mp4'
  const result = {
    content: [{ type: 'text', text: '1 job finished' }],
    structuredContent: { jobs: [{ status: 'completed', type: 'video', result_url: url }] }
  }
  for (const [id, status] of [
    ['done', 'completed'],
    ['failed', 'failed']
  ] as const) {
    transcript.apply({ sessionUpdate: 'tool_call', toolCallId: id, title: 'mcp.molylab.jobs_wait' })
    transcript.apply({
      sessionUpdate: 'tool_call_update',
      toolCallId: id,
      status,
      rawOutput: { result, error: null }
    })
  }
  const [done, failed] = transcript.snapshot()
  expect(done).toMatchObject({ output: '1 job finished', media: [{ kind: 'video', url }] })
  expect(failed).not.toHaveProperty('media')
})

it('keeps the results Moly read from a forwarded call the agent reports only as a summary', () => {
  const transcript = new Transcript(() => {})
  const media = [{ kind: 'video' as const, url: 'https://cdn.higgsfield.ai/clip.mp4' }]
  for (const id of ['done', 'failed'])
    transcript.apply({ sessionUpdate: 'tool_call', toolCallId: id, title: 'jobs_wait' })
  transcript.attachMedia('done', media)
  transcript.attachMedia('unknown', media)
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'done',
    status: 'completed',
    rawOutput: [{ type: 'text', text: '1 job finished' }]
  })
  transcript.attachMedia('failed', media)
  transcript.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'failed', status: 'failed' })
  const [done, failed] = transcript.snapshot()
  expect(done).toMatchObject({ output: '1 job finished', media })
  expect(failed).not.toHaveProperty('media')
  expect(transcript.snapshot()).toHaveLength(2)
})

const stopNotice = (name: string): Parameters<Transcript['apply']>[0] => ({
  sessionUpdate: 'notice',
  severity: 'info',
  title: 'Task stopped by user',
  description: `${name}.`
})

it('an adapter notice becomes a notice line, not agent text', () => {
  const transcript = new Transcript(() => {})
  transcript.apply({
    sessionUpdate: 'notice',
    severity: 'info',
    title: 'Model changed',
    description: 'Now using Sonnet.'
  })
  expect(transcript.snapshot()).toMatchObject([
    { kind: 'notice', text: 'Model changed: Now using Sonnet.' }
  ])
})

it('consecutive task stops merge into one counted notice that lists the tasks', () => {
  const transcript = new Transcript(() => {})
  transcript.apply(stopNotice('npm run dev'))
  transcript.apply(stopNotice('tail -f app.log'))
  const items = transcript.snapshot()
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({
    kind: 'notice',
    text: plural('chat.tasksStopped', 2),
    tasks: ['npm run dev', 'tail -f app.log']
  })
})

it('task stops caused by a restart say so', () => {
  const transcript = new Transcript(() => {})
  transcript.apply(stopNotice('npm run dev'), { stopCause: 'restart' })
  expect(transcript.snapshot()).toMatchObject([
    { kind: 'notice', text: plural('chat.tasksStoppedByRestart', 1), tasks: ['npm run dev'] }
  ])
})

it('a replayed interruption marker is not kept as a user message', () => {
  const transcript = new Transcript(() => {})
  transcript.startReplay()
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: 'Run it' }
  })
  transcript.apply({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Running' }
  })
  transcript.apply({
    sessionUpdate: 'user_message_chunk',
    messageId: 'm2',
    content: { type: 'text', text: '[Request interrupted by user for tool use]' }
  })
  transcript.endReplay()
  expect(transcript.snapshot().filter((item) => item.kind === 'user')).toHaveLength(1)
})

it('account switch stops merge with singular and plural wording', () => {
  const transcript = new Transcript(() => {})
  transcript.apply(stopNotice('npm run dev'), { stopCause: 'account-switch' })
  expect(transcript.snapshot()).toMatchObject([
    { kind: 'notice', text: 'Moly stopped 1 background task to switch accounts' }
  ])
  transcript.apply(stopNotice('tail -f app.log'), { stopCause: 'account-switch' })
  expect(transcript.snapshot()).toMatchObject([
    {
      kind: 'notice',
      text: 'Moly stopped 2 background tasks to switch accounts',
      tasks: ['npm run dev', 'tail -f app.log']
    }
  ])
})

it.each([
  {
    title: 'mcp__molylab__moly_read',
    rawInput: { description: 'Count open tickets', code: '1' },
    _meta: { claudeCode: { toolName: 'mcp__molylab__moly_read' } }
  },
  {
    title: 'mcp.molylab.moly_read',
    rawInput: {
      server: 'molylab',
      tool: 'moly_read',
      arguments: { description: 'Count open tickets', code: '1' }
    }
  },
  { title: 'molylab__moly_read', rawInput: { description: 'Count open tickets', code: '1' } }
])('rebuilds script descriptions and commands from history ($title)', (call) => {
  const transcript = new Transcript(() => {})
  transcript.startReplay()
  transcript.apply({ sessionUpdate: 'tool_call', toolCallId: 'script', status: 'pending', ...call })
  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'script',
    status: 'completed',
    title: call.title,
    rawOutput: '3\nMoly commands called: linear_find_issues'
  })
  transcript.endReplay()
  expect(transcript.snapshot()[0]).toMatchObject({
    title: 'Count open tickets',
    toolName: call.title,
    output: '3\nMoly commands called: linear_find_issues'
  })
})
