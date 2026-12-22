import { TextMessagePartProvider } from '@assistant-ui/react'
import {
  MarkdownTextPrimitive,
  type MarkdownTextPrimitiveProps,
  type SyntaxHighlighterProps
} from '@assistant-ui/react-markdown'
import type { HLJSApi } from 'highlight.js'
import remarkGfm from 'remark-gfm'
import { isBrowserUrl } from '../../../../shared/web-url'
import { Check, Copy } from 'lucide-react'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useCopyFeedback } from '../../hooks'
import { errorMessage } from '../../format'
import { remarkFileLinks } from './remark-file-links'
import { remarkTaskLinks, TASK_URL } from './remark-task-links'
import { TaskLink } from '../TaskLinks'
import { TaskLinkContext } from '../../task-links'
import { t } from '../../strings/t'

function CodeBlock({ code, language }: SyntaxHighlighterProps): React.JSX.Element {
  const [hljs, setHljs] = useState<HLJSApi | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { feedback, copy } = useCopyFeedback()
  const copied = feedback?.status === 'copied'
  useEffect(() => {
    let active = true
    void import('highlight.js/lib/common')
      .then(({ default: highlighter }) => {
        if (active) setHljs(highlighter)
      })
      .catch(() => {
        if (active) setError(t('chat.highlightFailed'))
      })
    return () => {
      active = false
    }
  }, [])
  const html =
    hljs && language && hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : null
  return (
    <div className="chat-code">
      <button
        type="button"
        className="chat-code-copy btn btn-ghost"
        aria-label={t(copied ? 'header.copied' : 'chat.copyCode')}
        onClick={() => void copy(code)}
      >
        {copied ? <Check className="lucide" /> : <Copy className="lucide" />}
      </button>
      <pre>
        {html === null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
      </pre>
      {error && <p role="alert">{error}</p>}
      {feedback?.status === 'failed' && <p role="alert">{t('chat.copyCodeFailed')}</p>}
    </div>
  )
}

export function Link({ href, children }: React.ComponentProps<'a'>): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  if (href?.startsWith(TASK_URL))
    return <TaskLink taskId={href.slice(TASK_URL.length)}>{children}</TaskLink>
  if (!href || !isBrowserUrl(href)) return <span>{children}</span>
  return (
    <>
      <a
        className="link"
        href={href}
        onClick={async (event) => {
          event.preventDefault()
          try {
            setNotice(await window.moly.openExternal(href))
            setError(null)
          } catch (failure) {
            setNotice(null)
            setError(
              errorMessage(failure) === t('chat.fileLinkMissing')
                ? t('chat.fileLinkMissing')
                : t('chat.openLinkFailed')
            )
          }
        }}
      >
        {children}
      </a>
      {error && <span role="alert">{error}</span>}
      {notice && <span role="status">{notice}</span>}
    </>
  )
}

const markdownComponents: MarkdownTextPrimitiveProps['components'] = {
  a: Link,
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className="chat-table">
      <table>{children}</table>
    </div>
  ),
  CodeHeader: () => null,
  SyntaxHighlighter: CodeBlock
}

export function MarkdownTextPart(): React.JSX.Element {
  const tasks = useContext(TaskLinkContext)?.tasks
  const remarkPlugins = useMemo(
    () => [remarkGfm, remarkFileLinks, () => remarkTaskLinks(tasks ?? [])],
    [tasks]
  )
  return (
    <MarkdownTextPrimitive
      className="chat-markdown"
      smooth={false}
      remarkPlugins={remarkPlugins}
      urlTransform={(url) => (isBrowserUrl(url) || (tasks && url.startsWith(TASK_URL)) ? url : '')}
      components={markdownComponents}
    />
  )
}

export function Markdown({ text }: { text: string }): React.JSX.Element {
  return (
    <TextMessagePartProvider text={text}>
      <MarkdownTextPart />
    </TextMessagePartProvider>
  )
}
