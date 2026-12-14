import { BellOff, Check, CheckCheck, Settings2, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  ALERT_KIND_LABELS,
  ALERT_KINDS,
  type AlertItem,
  type AlertKind,
} from '../../../shared/alerts'
import { useAlerts } from '../lib/use-alerts'
import { cn } from '../lib/utils'
import { AlertGlyph, alertTime, DeliveryChips } from './alert-item'
import { Segmented } from './settings-fields'
import { Button } from './ui/button'

type Scope = 'unacked' | 'all'

function dayLabel(iso: string) {
  const format = (value: number | Date) =>
    new Date(value).toLocaleDateString('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: 'long',
      day: 'numeric',
      weekday: 'short',
    })
  const day = format(new Date(iso))
  if (day === format(Date.now())) return '오늘'
  if (day === format(Date.now() - 86_400_000)) return '어제'
  return day
}

/** Every alert the app raised, newest first, with what is still waiting to be confirmed. */
export function AlertsPanel({ onSettings }: { onSettings: () => void }) {
  const { state, error, command } = useAlerts()
  const [scope, setScope] = useState<Scope>('all')
  const [kind, setKind] = useState<AlertKind | 'all'>('all')
  const items = state?.items ?? []
  const shown = items.filter(
    (item) => (scope === 'all' || !item.ackAt) && (kind === 'all' || item.kind === kind),
  )
  const groups: { label: string; items: AlertItem[] }[] = []
  for (const item of shown) {
    const label = dayLabel(item.createdAt)
    const last = groups.at(-1)
    if (last?.label === label) last.items.push(item)
    else groups.push({ label, items: [item] })
  }
  const acked = items.filter((item) => item.ackAt).length
  return (
    <main className="flex min-h-0 flex-1 flex-col" aria-label="알림">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-5">
        <div>
          <h1 className="text-lg font-semibold">알림</h1>
          <p className="mt-1.5 text-xs break-keep text-muted-foreground">
            준비된 종목 특이점 · AI 분석 · 급등일보 · 강제 매도 알림이 모입니다. 확인하지 않은
            알림은 고정 알림 창에 계속 남습니다.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={!state?.unacked}
            onClick={() => void command({ type: 'ack-all' })}
          >
            <CheckCheck />
            모두 확인
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!acked}
            title="확인한 알림을 목록에서 지웁니다"
            onClick={() => void command({ type: 'clear' })}
          >
            <Trash2 />
            확인한 알림 지우기
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="알림 설정"
            title="알림 설정"
            onClick={onSettings}
          >
            <Settings2 className="size-4" />
          </Button>
        </div>
      </header>
      {error && (
        <p role="alert" className="mx-6 mt-4 rounded-lg bg-muted px-3 py-2 text-xs leading-5">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-6 pt-4">
        <Segmented
          label="알림 범위"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: '전체' },
            { value: 'unacked', label: `미확인 ${state?.unacked ?? 0}` },
          ]}
        />
        <div className="flex flex-wrap items-center gap-1">
          {(['all', ...ALERT_KINDS] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
              className={cn(
                'h-7 rounded-full px-2.5 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                kind === value
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {value === 'all' ? '모든 종류' : ALERT_KIND_LABELS[value]}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-6">
        {!state ? (
          <p className="py-14 text-center text-sm text-muted-foreground">알림을 불러오는 중…</p>
        ) : !shown.length ? (
          <div className="flex flex-col items-center py-16 text-center">
            <BellOff className="size-6 text-muted-foreground/50" />
            <p className="mt-3 text-sm font-medium">
              {scope === 'unacked' && items.length
                ? '확인하지 않은 알림이 없습니다'
                : '알림이 없습니다'}
            </p>
            <p className="mt-1.5 max-w-sm text-xs leading-6 text-muted-foreground">
              준비된 종목에 거래량 급증 같은 특이점이 생기거나 AI 분석이 알림 기준에 들면 여기에
              쌓입니다.
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h2 className="sticky top-0 z-[1] bg-background/95 py-2.5 text-[11px] font-medium text-muted-foreground backdrop-blur">
                {group.label}
              </h2>
              <ul className="space-y-1.5">
                {group.items.map((item) => (
                  <li
                    key={item.id}
                    className={cn(
                      'group flex items-start gap-3 rounded-xl border px-3.5 py-3 transition-colors',
                      item.ackAt
                        ? 'border-border/50'
                        : 'border-border bg-muted/35 shadow-[0_1px_2px_oklch(0_0_0/4%)]',
                    )}
                  >
                    <AlertGlyph item={item} className={item.ackAt ? 'opacity-60' : undefined} />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      title="열어 보기"
                      onClick={() => void command({ type: 'open', id: item.id })}
                    >
                      <span className="flex items-baseline gap-2">
                        <span
                          className={cn(
                            'min-w-0 truncate text-[13px]',
                            item.ackAt ? 'text-foreground/75' : 'font-semibold',
                          )}
                        >
                          {item.title}
                        </span>
                        {!item.ackAt && (
                          <span className="flex shrink-0 translate-y-[-2px]">
                            <span
                              aria-hidden="true"
                              className="size-1.5 rounded-full bg-[#3478f6]"
                            />
                            <span className="sr-only">미확인</span>
                          </span>
                        )}
                      </span>
                      {item.subtitle && (
                        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground tabular-nums">
                          {item.subtitle}
                        </span>
                      )}
                      {item.body && (
                        <span className="mt-1 line-clamp-3 block text-xs leading-5 wrap-break-word break-keep whitespace-pre-line text-foreground/80">
                          {item.body}
                        </span>
                      )}
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span>{ALERT_KIND_LABELS[item.kind]}</span>
                        <DeliveryChips item={item} />
                      </span>
                    </button>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <time
                        dateTime={item.createdAt}
                        className="text-[11px] text-muted-foreground tabular-nums"
                      >
                        {alertTime(item.createdAt)}
                      </time>
                      {item.ackAt ? (
                        <span className="text-[10px] text-muted-foreground/70">확인함</span>
                      ) : (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void command({ type: 'ack', id: item.id })}
                        >
                          <Check />
                          확인
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </main>
  )
}
