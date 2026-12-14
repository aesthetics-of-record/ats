import { useEffect, useState } from 'react'
import { useDailyStatus } from '@/components/daily-data-status'
import { SettingRow, SettingsGroup, SettingsHeader } from '@/components/settings-layout'
import type { CollectionStatus } from '../../../shared/stock-fundamentals'

function time(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return '—'
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(value))
}
function Progress({ label, ready, total }: { label: string; ready: number; total: number }) {
  const percent = total ? Math.min(100, Math.round((ready / total) * 100)) : 0
  return (
    <div className="settings-card-body">
      <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground tabular-nums">
        <span>
          {ready.toLocaleString()} / {total.toLocaleString()}종목
        </span>
        <span>{total ? `${percent}%` : '목록 확인 중'}</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={total ? percent : undefined}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-foreground/65 transition-[width] motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}
export function DataSettings() {
  const { status: daily, unavailable } = useDailyStatus()
  const [state, setState] = useState<CollectionStatus>()
  const [error, setError] = useState(false)
  useEffect(() => {
    let stopped = false
    let pending = false
    const update = async () => {
      if (pending) return
      pending = true
      try {
        const result = await window.desktop.getCollectionStatus()
        if (!stopped) {
          setState(result)
          setError(false)
        }
      } catch {
        if (!stopped) setError(true)
      } finally {
        pending = false
      }
    }
    void update()
    const timer = setInterval(() => {
      void update()
    }, 2000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [])
  const fund = state?.fundamentals
  const dailyLabel = !daily
    ? '확인 중'
    : !daily.enabled
      ? '수집 꺼짐'
      : daily.retryAt
        ? '재시도 대기'
        : daily.syncing
          ? '수집 중'
          : daily.total && daily.ready === daily.total && !daily.failed
            ? '최신 상태'
            : daily.failed
              ? '일부 재시도 대기'
              : '수집 대기'
  const fundLabel = !fund
    ? '확인 중'
    : !fund.enabled
      ? '수집 꺼짐'
      : fund.syncing
        ? '수집 중'
        : fund.total && fund.ready === fund.total
          ? '오늘 갱신 완료'
          : fund.failed
            ? '일부 재시도 대기'
            : '수집 대기'
  return (
    <>
      <SettingsHeader
        title="데이터"
        description="이 기기에 저장되는 시장 데이터의 수집 상태입니다."
      />
      {(error || unavailable) && (
        <p role="status" className="mb-5 text-xs text-destructive">
          수집 상태를 불러오지 못했습니다. 다시 연결하고 있습니다.
        </p>
      )}
      <SettingsGroup title="시세 · 당일봉">
        <SettingRow label="실시간 갱신" description="1초 간격 · 현재가, 시고저종, 거래량·거래대금">
          <span className="text-xs text-muted-foreground">
            {!state
              ? '확인 중'
              : !state.quotes.enabled
                ? '수집 꺼짐'
                : state.quotes.error
                  ? '일부 갱신 대기'
                  : '수집 켜짐'}
          </span>
        </SettingRow>
        <SettingRow label="수집 대상">
          <span className="text-sm tabular-nums">
            {state ? `${state.quotes.count.toLocaleString()}종목` : '—'}
          </span>
        </SettingRow>
        <SettingRow label="마지막 전체 갱신">
          <span className="text-xs tabular-nums">{time(state?.quotes.updatedAt)}</span>
        </SettingRow>
        {state?.quotes.error && (
          <p className="settings-card-body text-xs text-muted-foreground">{state.quotes.error}</p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="과거 일봉"
        caption="KRX · NXT · 통합 합성 일봉. 완료된 종목부터 차트에 사용할 수 있습니다."
      >
        <SettingRow label="수집 상태">
          <span className="text-xs text-muted-foreground">{dailyLabel}</span>
        </SettingRow>
        <Progress label="일봉 수집 진행률" ready={daily?.ready ?? 0} total={daily?.total ?? 0} />
        <SettingRow label="확인 기준일">
          <span className="text-xs tabular-nums">
            {daily?.through?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1. $2. $3.') ?? '—'}
          </span>
        </SettingRow>
        <SettingRow label="저장된 봉">
          <span className="text-sm tabular-nums">
            {daily ? `${daily.rows.toLocaleString()}개` : '—'}
          </span>
        </SettingRow>
        {!!daily?.failed && (
          <SettingRow label="재시도 대상">
            <span className="text-xs">{daily.failed.toLocaleString()}종목</span>
          </SettingRow>
        )}
        {daily?.retryAt && (
          <SettingRow label="재시도 예정">
            <span className="text-xs tabular-nums">{time(daily.retryAt)}</span>
          </SettingRow>
        )}
        {daily?.error && (
          <p className="settings-card-body text-xs text-muted-foreground">{daily.error}</p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="재무 · 종목 상세"
        caption="하루 한 번 갱신합니다. 실패·누락 종목은 자동 재시도하며, 제공되지 않는 지표는 빈 값으로 저장합니다."
      >
        <SettingRow label="오늘 갱신">
          <span className="text-xs text-muted-foreground">{fundLabel}</span>
        </SettingRow>
        <Progress label="재무 정보 오늘 갱신률" ready={fund?.ready ?? 0} total={fund?.total ?? 0} />
        <SettingRow label="저장된 종목" description="PER·PBR·EPS·BPS, 배당, 외국인 비율 등">
          <span className="text-sm tabular-nums">
            {fund ? `${fund.saved.toLocaleString()}종목` : '—'}
          </span>
        </SettingRow>
        <SettingRow label="마지막 수집">
          <span className="text-xs tabular-nums">{time(fund?.updatedAt)}</span>
        </SettingRow>
        {!!fund?.pending && (
          <SettingRow label="갱신 대기">
            <span className="text-xs">{fund.pending.toLocaleString()}종목</span>
          </SettingRow>
        )}
        {!!fund?.failed && (
          <SettingRow label="재시도 대상">
            <span className="text-xs">{fund.failed.toLocaleString()}종목</span>
          </SettingRow>
        )}
        {fund?.retryAt && (
          <SettingRow label="재시도 예정">
            <span className="text-xs tabular-nums">{time(fund.retryAt)}</span>
          </SettingRow>
        )}
        {fund?.error && (
          <p className="settings-card-body text-xs text-muted-foreground">{fund.error}</p>
        )}
      </SettingsGroup>
    </>
  )
}
