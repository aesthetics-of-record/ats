import { CheckCheck, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { ALERT_KIND_LABELS, pendingSticky, STICKY_VISIBLE } from '../../../shared/alerts'
import { useAlerts } from '../lib/use-alerts'
import { AlertGlyph, alertTime, TONE_BARS } from './alert-item'

/**
 * The always-on-top stack shown in its own transparent window: every alert stays until it is
 * confirmed or opened. The window is sized to this content, so the height is reported on layout.
 */
export function StickyAlerts() {
  const { state, run } = useAlerts()
  const root = useRef<HTMLDivElement>(null)
  const pending = state ? pendingSticky(state.settings, state.items) : []
  const shown = pending.slice(0, STICKY_VISIBLE)
  const more = pending.length - shown.length
  const bottom = state?.settings.sticky.position.startsWith('bottom')

  // Measured after every commit: a hidden window does not run resize observers.
  useLayoutEffect(() => {
    const element = root.current
    window.desktop.resizeAlerts(element ? Math.ceil(element.getBoundingClientRect().height) : 0)
  })
  useEffect(() => {
    const element = root.current
    if (!element) return
    const observer = new ResizeObserver(() =>
      window.desktop.resizeAlerts(Math.ceil(element.getBoundingClientRect().height)),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const header = pending.length > 1 && (
    <div className="sticky-alert-bar">
      <span className="min-w-0 flex-1 truncate">확인하지 않은 알림 {pending.length}건</span>
      <button
        type="button"
        className="sticky-alert-action"
        onClick={() => void run({ type: 'ack-all', sticky: true })}
      >
        <CheckCheck className="size-3.5" />
        모두 확인
      </button>
    </div>
  )
  return (
    <div ref={root} className="sticky-alert-stack" data-bottom={bottom || undefined}>
      {!bottom && header}
      {shown.map((item) => (
        <article key={item.id} className="sticky-alert" aria-label={item.title}>
          <span className={`sticky-alert-tone ${TONE_BARS[item.tone ?? 'info']}`} />
          <div className="flex items-start gap-2.5">
            <AlertGlyph item={item} className="mt-0.5 size-7 rounded-[9px]" />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <span className="truncate">{ALERT_KIND_LABELS[item.kind]}</span>
                <time dateTime={item.createdAt} className="shrink-0 tabular-nums">
                  {alertTime(item.createdAt)}
                </time>
              </p>
              <p className="mt-0.5 line-clamp-2 text-[13px] leading-[18px] font-semibold">
                {item.title}
              </p>
              {item.subtitle && (
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                  {item.subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              className="sticky-alert-close"
              aria-label={`${item.title} 확인`}
              title="확인"
              onClick={() => void run({ type: 'ack', id: item.id })}
            >
              <X className="size-3.5" />
            </button>
          </div>
          {item.body && (
            <p className="mt-2 line-clamp-3 text-[12px] leading-[18px] wrap-break-word break-keep whitespace-pre-line text-foreground/85">
              {item.body}
            </p>
          )}
          <div className="mt-2.5 flex justify-end gap-1.5">
            <button
              type="button"
              className="sticky-alert-button"
              onClick={() => void run({ type: 'open', id: item.id })}
            >
              열기
            </button>
            <button
              type="button"
              className="sticky-alert-button sticky-alert-primary"
              onClick={() => void run({ type: 'ack', id: item.id })}
            >
              확인
            </button>
          </div>
        </article>
      ))}
      {more > 0 && (
        <button
          type="button"
          className="sticky-alert-bar w-full text-left"
          onClick={() => void run({ type: 'open', id: pending[STICKY_VISIBLE].id })}
        >
          <span className="min-w-0 flex-1 truncate">외 {more}건 더 — ATS에서 보기</span>
        </button>
      )}
      {bottom && header}
    </div>
  )
}
