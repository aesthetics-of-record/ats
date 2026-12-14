import { Code2, Copy, Maximize2, Play, RotateCcw } from 'lucide-react'
import { Component, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { parseUI } from '../../../shared/artifact-ui'
import { MAX_ARTIFACT_LENGTH, parseChart, webUrl } from '../../../shared/visualization'
import { ArtifactChart } from './artifact-chart'
import { ArtifactSkeleton } from './artifact-skeleton'
import { ArtifactUI } from './artifact-ui'
import { type Artifact, usePreview } from './preview-context'

class ArtifactBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <p role="alert" className="p-4 text-xs text-destructive">
        시각화를 표시하지 못했습니다. 원본을 확인해 주세요.
      </p>
    ) : (
      this.props.children
    )
  }
}

export function HtmlArtifact({
  source,
  kind = 'html',
}: {
  source: string
  kind?: 'html' | 'react'
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const { open } = usePreview()
  const syncTheme = () =>
    frame.current?.contentWindow?.postMessage(
      {
        type: 'ats-theme',
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      },
      '*',
    )
  useEffect(() => {
    const observer = new MutationObserver(() => {
      frame.current?.contentWindow?.postMessage(
        {
          type: 'ats-theme',
          theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        },
        '*',
      )
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.data?.type !== 'ats-open-link' ||
        !navigator.userActivation.isActive
      )
        return
      try {
        open({ kind: 'web', url: webUrl(event.data.url) })
      } catch {
        /* Ignore unsupported destinations from sandboxed content. */
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      observer.disconnect()
      window.removeEventListener('message', onMessage)
    }
  }, [open])
  const [url, setUrl] = useState<string>()
  const [loadedUrl, setLoadedUrl] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let registered: string | undefined
    setUrl(undefined)
    setError('')
    void window.desktop
      .registerArtifact(source, {
        kind,
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      })
      .then((next) => {
        registered = next
        if (active) setUrl(next)
        else void window.desktop.releaseArtifact(next).catch(() => {})
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : '시각화를 열지 못했습니다.')
      })
    return () => {
      active = false
      if (registered) void window.desktop.releaseArtifact(registered).catch(() => {})
    }
  }, [source, kind])
  if (error)
    return (
      <p role="alert" className="p-4 text-xs text-destructive">
        {error}
      </p>
    )
  const loading = !url || loadedUrl !== url
  return (
    <div className="artifact-html-surface relative h-[420px]">
      {url && (
        <iframe
          ref={frame}
          className={`artifact-frame h-full w-full border-0 bg-background ${loading ? 'invisible' : ''}`}
          src={url}
          sandbox="allow-scripts"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
          title="인터랙티브 시각화"
          onLoad={() => {
            setLoadedUrl(url)
            syncTheme()
          }}
        />
      )}
      {loading && (
        <div className="absolute inset-0">
          <ArtifactSkeleton embedded />
        </div>
      )}
    </div>
  )
}

export function ChatArtifact({
  artifact,
  expanded = false,
}: {
  artifact: Artifact
  expanded?: boolean
}) {
  const { open } = usePreview()
  const [sourceVisible, setSourceVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [running, setRunning] = useState(true)
  const [revision, setRevision] = useState(0)
  const parsed = useMemo(() => {
    try {
      if (artifact.source.length > MAX_ARTIFACT_LENGTH)
        throw new Error('시각화 크기가 제한을 초과했습니다.')
      return {
        spec: artifact.kind === 'chart' ? parseChart(artifact.source) : undefined,
        ui: artifact.kind === 'ui' ? parseUI(artifact.source) : undefined,
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : '시각화 형식이 올바르지 않습니다.' }
    }
  }, [artifact.kind, artifact.source])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <section
      className={`chat-artifact not-prose my-4 min-w-0 overflow-hidden rounded-2xl border border-border/70 bg-background ${expanded ? 'border-0' : 'shadow-xs'}`}
      aria-label={parsed.spec?.title ?? parsed.ui?.title ?? '자유 시각화'}
    >
      <header className="flex items-center justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium">
            {parsed.spec?.title ?? parsed.ui?.title ?? '인터랙티브 시각화'}
          </h3>
          {(parsed.spec?.description || parsed.ui?.description) && (
            <p className="mt-1 text-xs text-muted-foreground">
              {parsed.spec?.description ?? parsed.ui?.description}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {(artifact.kind === 'html' || artifact.kind === 'react') && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={running ? '시각화 다시 실행' : '시각화 실행'}
              onClick={() => {
                setRunning(true)
                setRevision((value) => value + 1)
              }}
            >
              {running ? <RotateCcw /> : <Play />}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={sourceVisible ? '미리보기 보기' : '시각화 코드 보기'}
            aria-pressed={sourceVisible}
            onClick={() => setSourceVisible((value) => !value)}
          >
            <Code2 />
          </Button>
          {!expanded && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="시각화 확대"
              onClick={() => open(artifact)}
            >
              <Maximize2 />
            </Button>
          )}
        </div>
      </header>
      {sourceVisible ? (
        <div className="border-t bg-muted/30 p-4">
          <Button
            variant="ghost"
            size="xs"
            onClick={() =>
              void navigator.clipboard
                .writeText(artifact.source)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            <Copy />
            {copied ? '복사됨' : '코드 복사'}
          </Button>
          <pre className="mt-3 max-h-[500px] overflow-auto text-xs">
            <code>{artifact.source}</code>
          </pre>
        </div>
      ) : parsed.error ? (
        <p role="alert" className="px-5 pb-5 text-xs text-destructive">
          {parsed.error}
        </p>
      ) : (
        <ArtifactBoundary key={`${revision}:${artifact.source}`}>
          {parsed.spec ? (
            <div className="px-4 pb-4">
              <ArtifactChart spec={parsed.spec} />
            </div>
          ) : parsed.ui ? (
            <ArtifactUI spec={parsed.ui} />
          ) : running ? (
            <HtmlArtifact
              source={artifact.source}
              kind={artifact.kind === 'react' ? 'react' : 'html'}
            />
          ) : (
            <p className="p-5 text-xs text-muted-foreground">시각화 실행을 중지했습니다.</p>
          )}
        </ArtifactBoundary>
      )}
      {(parsed.spec?.source || artifact.kind === 'html' || artifact.kind === 'react') && (
        <footer className="flex items-center justify-between border-t border-border/50 px-5 py-3 text-[11px] text-muted-foreground">
          {parsed.spec ? (
            parsed.spec.sourceUrl ? (
              <button
                type="button"
                className="underline underline-offset-2"
                onClick={() => open({ kind: 'web', url: parsed.spec?.sourceUrl ?? '' })}
              >
                {parsed.spec.source ?? '데이터 출처'}
              </button>
            ) : (
              <span>{parsed.spec.source}</span>
            )
          ) : (
            <>
              <span>{artifact.kind === 'react' ? 'React' : 'HTML'} 시각화</span>
              <button type="button" onClick={() => setRunning((value) => !value)}>
                {running ? '실행 중지' : '다시 실행'}
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  )
}
