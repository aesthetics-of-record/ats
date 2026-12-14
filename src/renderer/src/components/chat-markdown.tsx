import { memo, useMemo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { chatRemarkPlugins } from '@/lib/markdown'
import { stockMentionPlugin } from '../../../shared/stock-mentions'
import { visualizationBlocks } from '../../../shared/visualization'
import { ArtifactSkeleton } from './artifact-skeleton'
import { ChatArtifact } from './chat-artifact'
import { usePreview } from './preview-context'
import { useStockMatcher } from './stock-mentions'

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  onError,
  streaming = false,
}: {
  text: string
  onError: (message: string) => void
  streaming?: boolean
}) {
  const matcher = useStockMatcher()
  const { open } = usePreview()
  const blocks = useMemo(() => visualizationBlocks(text), [text])
  const plugins = useMemo(
    () => (matcher ? [...chatRemarkPlugins, stockMentionPlugin(matcher)] : chatRemarkPlugins),
    [matcher],
  )
  const components = useMemo<Components>(
    () => ({
      a: ({ children, href }) => (
        <a
          className="underline decoration-muted-foreground/40 underline-offset-4"
          href={href}
          title={href}
          onClick={(event) => {
            event.preventDefault()
            if (href) {
              try {
                open({ kind: 'web', url: href })
              } catch {
                onError('링크를 열지 못했습니다. HTTP 또는 HTTPS 주소인지 확인해 주세요.')
              }
            }
          }}
        >
          {children}
        </a>
      ),
      img: ({ alt }) => <span>[이미지: {alt}]</span>,
    }),
    [onError, open],
  )
  return (
    <div className="chat-markdown">
      {blocks.map((block) =>
        block.kind === 'markdown' ? (
          <Markdown key={block.offset} remarkPlugins={plugins} components={components}>
            {block.source}
          </Markdown>
        ) : block.complete ? (
          <ChatArtifact key={block.offset} artifact={{ kind: block.kind, source: block.source }} />
        ) : streaming ? (
          <ArtifactSkeleton key={block.offset} />
        ) : (
          <div
            key={block.offset}
            className="my-4 rounded-xl border border-border/60 p-4 text-xs text-muted-foreground"
            role="status"
          >
            시각화가 완성되지 않았습니다. 다시 생성을 요청해 주세요.
          </div>
        ),
      )}
    </div>
  )
})
