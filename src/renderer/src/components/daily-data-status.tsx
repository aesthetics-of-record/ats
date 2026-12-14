import { ArrowDownToLine, Check, Database, Pause } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DailyStatus } from '../../../shared/daily-bars'

export function useDailyStatus() {
  const [status, setStatus] = useState<DailyStatus>()
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    let cancelled = false
    let pending = false
    const update = async () => {
      if (pending || !window.desktop?.getDailyBars) return
      pending = true
      try {
        const result = await window.desktop.getDailyBars({ kind: 'status' })
        if (!cancelled) {
          setStatus(result.status)
          setUnavailable(false)
        }
      } catch {
        if (!cancelled) setUnavailable(true)
      } finally {
        pending = false
      }
    }
    void update()
    const timer = setInterval(() => {
      void update()
    }, 2000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])
  return { status, unavailable }
}

export function DailyDataStatus({ onOpenChart }: { onOpenChart?: () => void }) {
  const { status, unavailable } = useDailyStatus()
  const complete = Boolean(status?.total && status.ready === status.total && !status.failed)
  const paused = status?.enabled === false || Boolean(status?.retryAt)
  const waiting = unavailable || Boolean(status?.error) || Boolean(status?.failed)
  const progress = status?.total ? Math.min(100, (status.ready / status.total) * 100) : 0
  const title = unavailable
    ? '데이터 저장소에 연결 중'
    : paused
      ? '일봉 다운로드 일시 중지'
      : complete
        ? '시장 데이터 준비 완료'
        : waiting
          ? '일부 종목을 다시 확인하고 있어요'
          : '과거 일봉 준비 중'
  const Icon = complete ? Check : paused ? Pause : status?.total ? ArrowDownToLine : Database
  return (
    <section
      aria-label="시장 데이터"
      className="mt-6 w-full max-w-md rounded-2xl border border-border/60 bg-muted/20 p-5 text-left"
    >
      <div className="flex items-center gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-background text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium break-keep">{title}</h3>
          <p className="mt-1 text-[11px] text-muted-foreground break-keep">KRX · NXT · 통합</p>
        </div>
        {Boolean(status?.total) && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {Math.round(progress)}%
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="일봉 다운로드"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={status?.total ? Math.round(progress) : undefined}
        aria-valuetext={
          status?.total ? `${status.ready} / ${status.total}종목` : '종목 목록 확인 중'
        }
        className="mt-4 h-1 overflow-hidden rounded-full bg-foreground/5"
      >
        <div
          className="h-full rounded-full bg-foreground/65 transition-[width] duration-500 motion-reduce:transition-none"
          style={{ width: `${progress}%` }}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {status?.total
            ? `${status.ready.toLocaleString()} / ${status.total.toLocaleString()}종목`
            : '종목 목록 확인 중'}
        </span>
        <span>
          {complete
            ? '이후에는 누락된 날짜만 갱신'
            : status?.retryAt
              ? '잠시 후 자동으로 재개'
              : paused
                ? '설정에서 수집을 켜면 이어받습니다'
                : '채팅은 바로 사용할 수 있어요'}
        </span>
      </div>
      {onOpenChart && (
        <Button size="xs" variant="outline" className="mt-3" onClick={onOpenChart}>
          일봉 차트 열기
        </Button>
      )}
      <details className="mt-4 text-[11px] leading-5 text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-ring">
          저장되는 데이터
        </summary>
        <div className="mt-2 space-y-2">
          <p>
            시가·고가·저가·종가·거래량을 이 기기에 저장합니다. 처음 내려받은 뒤에는 이어받으며, 과거
            거래대금은 포함되지 않습니다.
          </p>
          <p>
            통합은 두 시장의 합성 데이터입니다. 고가·저가·거래량을 합치고, 시가·종가는 거래가 있는
            NXT를 우선합니다. 증권사 공식 통합 일봉과 다를 수 있습니다.
          </p>
          {status?.series && (
            <dl className="grid grid-cols-3 gap-3 border-t border-border/60 pt-2">
              {(['KRX', 'NXT', 'KRX_NXT'] as const).map((series) => (
                <div key={series}>
                  <dt>{series === 'KRX_NXT' ? '통합' : series}</dt>
                  <dd className="tabular-nums text-foreground">
                    {status.series?.[series].rows.toLocaleString()}개 봉
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {waiting && (
            <p role="status">
              {unavailable
                ? '저장소 연결을 다시 시도합니다.'
                : `${status?.failed ?? 0}종목 재시도 대기. 완료한 데이터는 보존됩니다.`}
            </p>
          )}
        </div>
      </details>
    </section>
  )
}
