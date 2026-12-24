import {
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  type TextMessagePart
} from '@assistant-ui/react'
import { ArrowDownRight, ChevronDown, CircleCheck, CircleDashed, Send } from 'lucide-react'
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import type { AgentKind, AnswerImages, ContinueReason, TurnOrigin } from '../../../../shared/types'
import { useNow } from '../../hooks'
import { pauseOffscreen } from '../../offscreen-motion'
import { agentName, durationLabel, messageTimeLabel } from '../../format'
import { plural, t, type StringKey } from '../../strings/t'
import { select, useMoly } from '../../store'
import { SignInAgain } from '../SignInAgain'
import { FolderAccessActions } from '../FolderAccessActions'
import { openableSession } from '../../../../shared/sessions'
import { messagePreview, type SessionMessage } from '../../session-message'
import { HandoverDialog } from '../HandoverCard'
import { AgentLogo } from '../AgentLogo'
import { LinkedText } from '../TaskLinks'
import { UndoMerge } from '../UndoMerge'
import {
  AssistantTextPart,
  FilePart,
  ImagePart,
  ReasoningPart,
  TextPart,
  ThumbnailPart,
  ToolPart,
  UserTextPart
} from './parts'
import { Disclosure } from '../Disclosure'
import { MEDIA_PART, type MessageMetadata } from '../../chat-thread'
import type { UndoMergeRef } from '../../chat-lines'
import { MediaPart } from './MediaPart'
import { MarkdownTextPart } from './markdown'
import { CopyText } from './CopyText'
import { GiveToOrchestrator } from './GiveToOrchestrator'
import { TurnRail } from './TurnRail'
import { copyRevealClasses } from './copy-reveal'
import { FoldBar } from '../FoldBar'
import { RewindButtons, RewindStatus } from './ReplyRewind'
import { useReplyRewind, type RewindTarget } from './use-reply-rewind'

const PARTS = {
  Text: TextPart,
  Reasoning: ReasoningPart,
  Image: ImagePart,
  File: FilePart,
  tools: { Fallback: ToolPart },
  data: { by_name: { [MEDIA_PART]: MediaPart } }
}

const USER_PARTS = { ...PARTS, Text: UserTextPart }

const ASSISTANT_PARTS = { ...PARTS, Text: MarkdownTextPart, Image: ThumbnailPart }

const COPY_PIECE_PARTS = { ...ASSISTANT_PARTS, Text: AssistantTextPart }

const ThreadContext = createContext<{
  agent: AgentKind
  streaming: boolean
  liveActivityVisible?: boolean
  handoverFile: string | null
  orchestratorGoalSessionId?: string
  viewportRef: RefObject<HTMLDivElement | null>
  onToggleFold: (id: string) => void
}>({
  agent: 'claude',
  streaming: false,
  handoverFile: null,
  viewportRef: { current: null },
  onToggleFold: () => undefined
})

// children render after the messages, inside the scrolling column (permission and error cards).
export function Thread({
  agent,
  streaming,
  chatTextSize,
  liveActivityVisible,
  handoverFile,
  orchestratorGoalSessionId,
  onToggleFold,
  before,
  children
}: {
  agent: AgentKind
  streaming: boolean
  liveActivityVisible?: boolean
  handoverFile: string | null
  orchestratorGoalSessionId?: string
  chatTextSize: number
  onToggleFold: (id: string) => void
  before?: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport && atBottom.current) {
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight
    }
  }, [chatTextSize])
  return (
    <ThreadContext.Provider
      value={{
        agent,
        streaming,
        handoverFile,
        liveActivityVisible,
        orchestratorGoalSessionId,
        viewportRef,
        onToggleFold
      }}
    >
      <ThreadPrimitive.Root className="flex min-h-0 flex-1">
        <TurnRail viewportRef={viewportRef} onToggleFold={onToggleFold} />
        <ThreadPrimitive.Viewport
          ref={viewportRef}
          onScroll={(event) => {
            const viewport = event.currentTarget
            atBottom.current =
              Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop) <= 1
          }}
          role="region"
          aria-label={t('chat.transcript')}
          className="min-h-0 min-w-0 flex-1 overflow-auto"
        >
          <div className="mx-auto flex max-w-[720px] flex-col gap-4 px-6 pt-6 pb-8">
            {before}
            <ThreadPrimitive.Messages
              components={{ UserMessage, AssistantMessage, SystemMessage }}
            />
            {children}
          </div>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </ThreadContext.Provider>
  )
}

function UserMessage(): React.JSX.Element {
  const { agent } = useContext(ThreadContext)
  const { origin, process, context, askedAbout, reason, answerImages } = useAuiState(
    (state) => state.message.metadata.custom ?? {}
  ) as MessageMetadata
  if (origin === 'compact')
    return (
      <MessagePrimitive.Root className="text-xs text-muted">
        <p className="leading-[18px]">
          <b className="font-medium text-fg-2">{t('app.moly')}</b>{' '}
          {t(process === 'handover' ? 'chat.compactLine' : 'chat.compactingLine', {
            agent: agentName(agent)
          })}
        </p>
      </MessagePrimitive.Root>
    )
  if (askedAbout !== undefined)
    return (
      <MessagePrimitive.Root className="text-xs text-muted">
        <p className="leading-[18px]">{t('chat.askedAbout', { name: askedAbout })}</p>
      </MessagePrimitive.Root>
    )
  return (
    <ContinuationMessage
      origin={origin}
      process={process}
      context={context}
      reason={reason}
      answerImages={answerImages}
    />
  )
}

function AnswerImagesNote({ count, queuedEntryId }: AnswerImages): React.JSX.Element {
  const sent = queuedEntryId === undefined
  const Icon = sent ? CircleCheck : CircleDashed
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs leading-[18px]">
      <Icon
        className={`lucide size-3.5 shrink-0 ${sent ? 'text-st-done' : 'text-st-queue'}`}
        aria-hidden="true"
      />
      <b className="font-medium text-fg-2">
        {plural(sent ? 'images.answerSent' : 'images.answerWaiting', count)}
      </b>
      <span className="text-muted">
        {t(sent ? 'images.answerSentWhy' : 'images.answerWaitingWhy')}
      </span>
    </p>
  )
}

const MOLY_REQUESTS: Partial<Record<TurnOrigin, { line: StringKey; prompt: StringKey }>> = {
  handoff: { line: 'chat.handoffRequestedLine', prompt: 'chat.handoffAppPrompt' },
  transfer: { line: 'chat.transferRequestedLine', prompt: 'chat.transferAppPrompt' }
}

const CONTINUE_LINES: Record<ContinueReason, StringKey> = {
  restart: 'chat.restartedLine',
  quit: 'chat.reopenedLine',
  switch: 'chat.switchedLine',
  limit: 'chat.limitResetLine',
  wait: 'chat.waitMovedOnLine',
  update: 'chat.updatedLine'
}

function ContinuationMessage({
  origin,
  process,
  context,
  reason,
  answerImages
}: MessageMetadata): React.JSX.Element {
  const { handoverFile: file } = useContext(ThreadContext)
  const continuation = process === 'continuation'
  const [view, setView] = useState(false)
  if (context)
    return (
      <MessagePrimitive.Root>
        <Disclosure label={t('chat.addedContextLine')}>
          <div className="rounded-md bg-bg-well px-3 py-2.5">
            <MessagePrimitive.Parts components={PARTS} />
          </div>
        </Disclosure>
      </MessagePrimitive.Root>
    )
  const request = origin && MOLY_REQUESTS[origin]
  const askedToContinue = origin === 'continue' && !continuation
  const foldLabel = askedToContinue
    ? reason
      ? CONTINUE_LINES[reason]
      : 'chat.askedToContinueLine'
    : request
      ? request.line
      : origin === 'handover'
        ? 'chat.continuedHereLine'
        : 'chat.continuedLine'
  const body = (
    <div className="rounded-md bg-bg-well px-3 py-2.5">
      <div className="who mb-0.5">
        {origin === 'continue' || origin === 'handover' || request ? (
          <>
            <Send className="lucide text-accent-ink" />
            <b>{t('app.name')}</b>
            <span className="text-muted">{t(request ? request.prompt : 'chat.appPrompt')}</span>
          </>
        ) : (
          <b>{t('chat.you')}</b>
        )}
      </div>
      <MessagePrimitive.Parts components={USER_PARTS} />
    </div>
  )
  return (
    <MessagePrimitive.Root>
      {continuation || askedToContinue || request ? (
        <Disclosure
          label={t(foldLabel)}
          action={
            continuation &&
            file && (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => setView(true)}>
                  {t('chat.viewHandover')}
                </button>
              </>
            )
          }
        >
          {body}
        </Disclosure>
      ) : (
        <>
          {body}
          {answerImages && <AnswerImagesNote {...answerImages} />}
        </>
      )}
      {view && file && (
        <HandoverDialog file={file} editing={false} onClose={() => setView(false)} />
      )}
    </MessagePrimitive.Root>
  )
}

function AssistantMessage(): React.JSX.Element {
  const { agent, streaming, liveActivityVisible } = useContext(ThreadContext)
  const { isLast, metadata, content } = useAuiState((state) => state.message)
  const writing = streaming && isLast
  const { process, compactOutcome, senders, createdAt, durationMs, turnId, forkable } =
    (metadata.custom ?? {}) as MessageMetadata
  const rewind = useReplyRewind(
    turnId && process !== 'handover'
      ? { turnId, forkable: forkable === true, createdAt, last: isLast }
      : null
  )
  if (senders?.length) return <SessionMessages senders={senders} />
  const text = content.findLast(
    (part): part is TextMessagePart => part.type === 'text' && part.text !== ''
  )?.text
  const failed = content.flatMap((part, index) =>
    part.type === 'tool-call' && part.args.status === 'failed' ? [index] : []
  )
  const status = compactOutcome?.status ?? 'writing'
  const successor = compactOutcome?.sessionId
  if (process === 'handover' && status === 'writing' && liveActivityVisible && isLast)
    return (
      <MessagePrimitive.Root>
        {failed.map((index) => (
          <MessagePrimitive.PartByIndex key={index} index={index} components={COPY_PIECE_PARTS} />
        ))}
      </MessagePrimitive.Root>
    )
  const body = (
    <>
      <div className="who -mb-1">
        <AgentLogo agent={agent} title={null} decorative />
        <b>{agentName(agent)}</b>
      </div>
      {process === 'handover' ? (
        content.map((_, index) =>
          failed.includes(index) ? null : (
            <MessagePrimitive.PartByIndex key={index} index={index} components={COPY_PIECE_PARTS} />
          )
        )
      ) : (
        <MessagePrimitive.Parts components={COPY_PIECE_PARTS} />
      )}
    </>
  )
  return (
    <MessagePrimitive.Root
      ref={writing ? pauseOffscreen : undefined}
      className={`group/message relative flex flex-col gap-2.5 ${writing ? 'streaming' : ''} ${rewind?.rewind.note?.kind === 'undone' ? '-ml-3 border-l-2 border-dashed border-line-strong pl-2.5 text-muted' : ''}`}
    >
      {process === 'handover' &&
        failed.map((index) => (
          <MessagePrimitive.PartByIndex key={index} index={index} components={COPY_PIECE_PARTS} />
        ))}
      {process === 'handover' ? (
        <Disclosure
          label={
            status === 'fallback'
              ? t('chat.compactFallback', { agent: agentName(agent) })
              : status === 'native'
                ? t('compact.fallback', { agent: agentName(agent) })
                : t(
                    status === 'written'
                      ? 'chat.handoverWritten'
                      : status === 'writing'
                        ? 'chat.handoverWriting'
                        : status === 'failed'
                          ? 'chat.compactFailed'
                          : 'chat.compactStopped'
                  )
          }
          action={
            status === 'written' &&
            successor && (
              <>
                {' · '}
                <button type="button" className="link" onClick={() => select(successor)}>
                  {t('chat.openNewSession')}
                </button>
              </>
            )
          }
        >
          {body}
        </Disclosure>
      ) : (
        body
      )}
      {rewind && <RewindStatus target={rewind} />}
      {(text || rewind) && !writing && (
        <MessageActions text={text} createdAt={createdAt} durationMs={durationMs} rewind={rewind} />
      )}
    </MessagePrimitive.Root>
  )
}

function MessageActions({
  text,
  createdAt,
  durationMs,
  rewind
}: {
  text?: string
  createdAt?: string
  durationMs?: number
  rewind: RewindTarget | null
}): React.JSX.Element {
  const now = useNow()
  const { orchestratorGoalSessionId } = useContext(ThreadContext)
  return (
    <div
      className={`message-actions -mt-1 h-3.5 [&_button]:py-0 [&_button]:leading-3.5 ${copyRevealClasses.message}`}
    >
      {(createdAt || durationMs !== undefined) && (
        <span className="inline-flex items-center gap-1">
          {createdAt && (
            <time className="num" dateTime={createdAt}>
              {messageTimeLabel(createdAt, now)}
            </time>
          )}
          {durationMs !== undefined && (
            <>
              <span className="sep">{'·'}</span>
              <span className="num">
                {t('chat.turnDuration', { duration: durationLabel(durationMs / 1000) })}
              </span>
            </>
          )}
        </span>
      )}
      {text && <CopyText text={text} />}
      {rewind && <RewindButtons target={rewind} text={text} />}
      {orchestratorGoalSessionId && text && (
        <GiveToOrchestrator sessionId={orchestratorGoalSessionId} text={text} />
      )}
    </div>
  )
}

function SystemMessage(): React.JSX.Element {
  const { viewportRef, onToggleFold } = useContext(ThreadContext)
  const {
    stoppedTasks,
    noticeText,
    signInAccountId,
    folderNotice,
    lineAt,
    undoMerge,
    lineSessionId,
    fold,
    foldOpen
  } = useAuiState((state) => state.message.metadata.custom ?? {}) as MessageMetadata
  if (fold)
    return (
      <FoldBar
        label={fold.label}
        open={foldOpen === true}
        viewportRef={viewportRef}
        onToggle={() => onToggleFold(fold.id)}
      />
    )
  if (lineAt) return <ChatLineMessage at={lineAt} undoMerge={undoMerge} sessionId={lineSessionId} />
  if (stoppedTasks)
    return (
      <MessagePrimitive.Root>
        <Disclosure label={noticeText}>
          <ul className="pl-4.5 space-y-0.5 text-xs text-muted">
            {stoppedTasks.map((task, index) => (
              <li key={index} className="truncate" title={task}>
                {task}
              </li>
            ))}
          </ul>
        </Disclosure>
      </MessagePrimitive.Root>
    )
  return (
    <MessagePrimitive.Root className="flex items-center gap-2.5 text-[11px] text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
      <MessagePrimitive.Parts components={PARTS} />
      {signInAccountId && <SignInAgain accountId={signInAccountId} />}
      {folderNotice && (
        <FolderAccessActions noticeId={folderNotice.id} access={folderNotice.access} />
      )}
    </MessagePrimitive.Root>
  )
}

function ChatLineMessage({
  at,
  undoMerge,
  sessionId
}: {
  at: string
  undoMerge?: UndoMergeRef
  sessionId?: string
}): React.JSX.Element {
  const now = useNow()
  const text = useAuiState(({ message }) => {
    const part = message.content[0]
    return part?.type === 'text' ? part.text : ''
  })
  return (
    <MessagePrimitive.Root className="flex min-w-0 items-baseline gap-2 text-xs leading-[18px] text-muted">
      <time className="num min-w-9 flex-none" dateTime={at}>
        {messageTimeLabel(at, now)}
      </time>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <span>
          <LinkedText text={text} />
        </span>
        {undoMerge && <UndoMerge {...undoMerge} />}
        {sessionId && <OpenSession sessionId={sessionId} />}
      </div>
    </MessagePrimitive.Root>
  )
}

function OpenSession({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const live = useMoly((store) => openableSession(store.state?.sessions ?? [], sessionId))
  if (!live) return null
  return (
    <button type="button" className="link ml-1.5" onClick={() => select(live.id)}>
      {t('orchestrator.line.openSession')}
    </button>
  )
}

function SessionMessages({ senders }: { senders: SessionMessage['sender'][] }): React.JSX.Element {
  return (
    <MessagePrimitive.Root className="min-w-0 space-y-1 text-xs text-muted">
      {senders.map((sender, index) => (
        <SessionMessageLine key={index} sender={sender} index={index} />
      ))}
    </MessagePrimitive.Root>
  )
}

function SessionMessageLine({
  sender,
  index
}: {
  sender: SessionMessage['sender']
  index: number
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const { content } = useAuiState((state) => state.message)
  const part = content[index]
  const preview = part?.type === 'text' ? messagePreview({ sender, text: part.text }) : ''
  const live = useMoly((store) => openableSession(store.state?.sessions ?? [], sender.id))
  return (
    <div>
      <div className="relative flex min-w-0 items-center gap-1">
        <ArrowDownRight className="lucide size-3.5 shrink-0" />
        <span>{t('chat.fromSession')}</span>
        {live ? (
          <button
            type="button"
            className="link relative z-10 shrink-0 max-w-[40%] truncate"
            onClick={() => select(live.id)}
          >
            {sender.label}
          </button>
        ) : (
          <span className="relative z-10 shrink-0 max-w-[40%] truncate">{sender.label}</span>
        )}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left before:absolute before:inset-0"
        >
          {!expanded && (
            <span className="truncate">{t('chat.sessionPreview', { text: preview })}</span>
          )}
          <ChevronDown
            className={`lucide ml-auto size-3.5 shrink-0 ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      </div>
      {expanded && (
        <div className="mt-1.5 border-l-2 border-line-strong pl-3">
          <MessagePrimitive.PartByIndex index={index} components={ASSISTANT_PARTS} />
        </div>
      )}
    </div>
  )
}
