import {
  ArrowLeft,
  ArrowRight,
  Globe,
  LoaderCircle,
  PanelRightClose,
  RefreshCw,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { BrowserCommand, BrowserState } from '../../../shared/visualization'
import { ChatArtifact } from './chat-artifact'
import { usePreview } from './preview-context'

export function PreviewPanel() {
  const { preview, close } = usePreview()
  const [browser, setBrowser] = useState<BrowserState>({
    url: '',
    title: '',
    loading: false,
    canBack: false,
    canForward: false,
  })
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const surface = useRef<HTMLDivElement>(null)
  const isWeb = preview?.kind === 'web'
  const url = isWeb ? preview.url : undefined
  const command = useCallback((value: BrowserCommand) => {
    setError('')
    void window.desktop
      .browser(value)
      .then(setBrowser)
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : '페이지를 열지 못했습니다.'),
      )
  }, [])
  useEffect(() => window.desktop.onBrowser(setBrowser), [])
  useEffect(() => {
    setAddress(browser.url)
  }, [browser.url])
  useEffect(() => {
    if (url) command({ type: 'open', url })
    return () => {
      void window.desktop.browser({ type: 'close' }).catch(() => {})
    }
  }, [url, command])
  // Native views sit above the DOM. Hide them for dialogs/menus so app controls stay accessible.
  useEffect(() => {
    if (!isWeb || !url || !surface.current) return
    const element = surface.current
    let frame = 0
    let previous = ''
    const sync = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const blocked = [
          ...document.querySelectorAll(
            '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
          ),
        ].some((item) => item.getBoundingClientRect().height > 0)
        const rect = element.getBoundingClientRect()
        const bounds =
          blocked || browser.error || error
            ? null
            : { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        const signature = JSON.stringify(bounds)
        if (signature === previous) return
        previous = signature
        void window.desktop.browser({ type: 'bounds', bounds }).catch(() => {})
      })
    }
    const resize = new ResizeObserver(sync)
    resize.observe(element)
    const mutation = new MutationObserver(sync)
    mutation.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-open', 'data-state', 'style', 'class', 'hidden'],
    })
    window.addEventListener('resize', sync)
    sync()
    return () => {
      resize.disconnect()
      mutation.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', sync)
      void window.desktop.browser({ type: 'bounds', bounds: null }).catch(() => {})
    }
  }, [isWeb, url, browser.error, error])
  if (!preview) return null
  return (
    <aside
      className={`preview-panel m-2 ml-0 flex min-h-0 w-[min(46vw,760px)] min-w-[360px] shrink-0 flex-col overflow-hidden border border-border/60 bg-background ${isWeb ? 'rounded-none' : 'rounded-2xl shadow-sm'}`}
      aria-label="미리보기 사이드바"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 px-4">
        <Globe className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {isWeb ? browser.title || '웹 미리보기' : '시각화'}
        </span>
        <Button variant="ghost" size="icon-xs" aria-label="미리보기 닫기" onClick={close}>
          <PanelRightClose />
        </Button>
      </header>
      {isWeb ? (
        <>
          <div className="flex shrink-0 items-center gap-1 border-y border-border/50 px-2 py-2">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="이전 페이지"
              disabled={!browser.canBack}
              onClick={() => command({ type: 'back' })}
            >
              <ArrowLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="다음 페이지"
              disabled={!browser.canForward}
              onClick={() => command({ type: 'forward' })}
            >
              <ArrowRight />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="페이지 새로고침"
              onClick={() => command({ type: 'reload' })}
            >
              {browser.loading ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
            </Button>
            <form
              className="min-w-0 flex-1"
              onSubmit={(event) => {
                event.preventDefault()
                command({ type: 'open', url: address })
              }}
            >
              <input
                aria-label="페이지 주소"
                className="h-8 w-full rounded-lg border-0 bg-muted/60 px-3 text-xs outline-none focus:ring-1 focus:ring-ring"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                onFocus={(event) => event.target.select()}
              />
            </form>
          </div>
          <div ref={surface} className="relative min-h-0 flex-1 bg-background">
            {(error || browser.error) && (
              <div
                className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center text-xs text-muted-foreground"
                role="alert"
              >
                <X className="size-6" />
                <p>{error || browser.error}</p>
                <Button variant="outline" size="sm" onClick={() => command({ type: 'reload' })}>
                  다시 시도
                </Button>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ChatArtifact key={preview.source} artifact={preview} expanded />
        </div>
      )}
    </aside>
  )
}
