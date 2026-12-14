import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ExternalLink,
  LoaderCircle,
  PanelRightClose,
  Pause,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { brokerNumber, percentage, receivedTime, record, trendClass } from '@/lib/market-format'
import { cn } from '@/lib/utils'
import type { BrokerQuery, BrokerResult } from '../../../shared/broker'
import {
  koreaToday,
  WIDGETS,
  type WidgetCommand,
  type WidgetKind,
  type WidgetState,
} from '../../../shared/widgets'
import { useLiveMarket } from '../lib/use-live-market'
import { errorText, useConnection, useMarketQuery, useWidgetState } from '../lib/use-market-widgets'
import { CachedStockInfo } from './cached-stock-info'
import { ClickOrderBook } from './click-order-book'
import { DailyChart } from './daily-chart'

export function SymbolPicker({
  state,
  enabled,
  local = false,
  compact = false,
  command,
}: {
  state: WidgetState
  local?: boolean
  compact?: boolean
  enabled: boolean
  command: (value: WidgetCommand) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<Record<string, unknown>[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [warning, setWarning] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!open || !search.trim() || !enabled) {
      setMatches([])
      setLoading(false)
      return
    }
    let active = true
    setLoading(true)
    setError(undefined)
    setWarning(undefined)
    const timer = setTimeout(() => {
      const request = local
        ? window.desktop.getStockCache().then((cache) => ({
            data: {
              matches: cache.symbols
                .filter(
                  (item) =>
                    item.name.toLowerCase().includes(search.trim().toLowerCase()) ||
                    item.code.includes(search.trim().toUpperCase()),
                )
                .slice(0, 15)
                .map((item) => ({ ...item, marketName: item.market })),
            },
            stale: false,
            warning: undefined,
          }))
        : window.desktop.queryBroker({ type: 'symbols-search', query: search.trim(), limit: 15 })
      void request
        .then((result) => {
          if (!active) return
          const data = record(result.data)
          setMatches(Array.isArray(data.matches) ? data.matches.map(record) : [])
          setWarning(
            result.stale ? '저장된 목록입니다. 최신 종목 정보와 다를 수 있습니다.' : result.warning,
          )
        })
        .catch((cause) => {
          if (active) setError(errorText(cause))
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [search, open, enabled, local])
  useEffect(() => {
    if (!open) return
    searchInput.current?.focus()
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="종목 선택"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          setSearch('')
        }}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-md px-1 text-left hover:bg-muted/60',
          compact ? 'h-7 py-1' : 'py-2',
        )}
      >
        <span className={cn('min-w-0', compact && 'flex items-baseline gap-2')}>
          <span
            className={cn(
              'block truncate font-semibold',
              compact ? 'max-w-36 text-xs' : 'text-[15px]',
            )}
          >
            {state.name || '종목 조회'}
          </span>
          <span
            className={cn(
              'block shrink-0 text-[11px] tabular-nums text-muted-foreground',
              !compact && 'mt-1',
            )}
          >
            {state.symbol}
          </span>
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="종목 검색"
          className={cn(
            'absolute top-full left-0 z-30 mt-1 overflow-hidden rounded-lg border bg-popover shadow-lg',
            compact ? 'w-72 max-w-[calc(100vw-32px)]' : 'right-0',
          )}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false)
          }}
        >
          <div className="relative border-b p-2">
            <Search className="absolute top-4.5 left-4 size-3.5 text-muted-foreground" />
            <Input
              ref={searchInput}
              aria-label="종목명 또는 코드 검색"
              placeholder="종목명 또는 코드"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8 border-0 bg-muted/50 pl-8 text-xs shadow-none"
            />
          </div>
          <div className="max-h-60 overflow-y-auto p-1">
            {matches.map((item) => (
              <button
                type="button"
                key={`${item.market}:${item.code}`}
                onClick={() => {
                  command({
                    type: 'select',
                    symbol: String(item.code),
                    name: String(item.name),
                    venue: state.venue,
                  })
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-muted"
              >
                <span className="min-w-0 flex-1 truncate">
                  {String(item.name)}
                  <span className="ml-2 text-[10px] text-muted-foreground">
                    {String(item.marketName)}
                  </span>
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {String(item.code)}
                </span>
                {state.symbol === item.code && <Check className="size-3" />}
              </button>
            ))}
            {loading ? (
              <p role="status" className="px-3 py-4 text-xs text-muted-foreground">
                검색 중…
              </p>
            ) : (
              !matches.length && (
                <p role="status" className="px-3 py-4 text-xs text-muted-foreground">
                  {error ||
                    (!enabled
                      ? '증권사 설정에서 키를 연결해 주세요.'
                      : search.trim()
                        ? '일치하는 종목이 없습니다.'
                        : '저장된 종목 목록에서 검색합니다.')}
                </p>
              )
            )}
            {warning && (
              <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">{warning}</p>
            )}
            {/^[A-Za-z0-9]{6}$/.test(search.trim()) && (
              <button
                type="button"
                className="flex w-full items-center justify-between border-t px-3 py-2 text-xs hover:bg-muted"
                onClick={() => {
                  command({ type: 'select', symbol: search.trim(), venue: state.venue })
                  setOpen(false)
                }}
              >
                {search.trim().toUpperCase()} 코드로 조회
                <ArrowUpRight className="size-3" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function MarketWidgets({
  detachedKind,
  onClose,
  revealedWidget,
}: {
  detachedKind?: WidgetKind
  onClose?: () => void
  revealedWidget?: { kind: WidgetKind; revision: number }
}) {
  const state = useWidgetState()
  const broker = useConnection()
  const [tab, setTab] = useState<WidgetKind>(revealedWidget?.kind ?? 'orderbook')
  useEffect(() => {
    if (revealedWidget) setTab(revealedWidget.kind)
  }, [revealedWidget])
  const [paused, setPaused] = useState(false)
  const [stockRefresh, setStockRefresh] = useState(0)
  const [actionError, setActionError] = useState<string>()
  const kind = detachedKind ?? tab
  const detached = !detachedKind && Boolean(state?.detached.includes(kind))
  const configured = Boolean(broker?.connection.configured)
  const query: BrokerQuery | undefined =
    state && kind !== 'chart' && kind !== 'stock'
      ? kind === 'account'
        ? { type: 'daily-returns', date: state.date }
        : {
            type: 'stock-orderbook',
            symbol: state.symbol,
            venue: state.venue,
          }
      : undefined
  const interval = kind === 'orderbook' ? 5000 : kind === 'stock' ? 30_000 : 60_000
  const restData = useMarketQuery(
    query,
    configured && kind !== 'chart' && !broker?.busy && !detached,
    interval,
    kind === 'orderbook' || paused || Boolean(broker?.connection.error),
  )
  const live = useLiveMarket(
    state,
    kind === 'orderbook' && configured && !broker?.busy && !detached && !paused,
  )
  const liveResult: BrokerResult | undefined =
    live?.book && live.bookReceivedAt
      ? {
          source: 'kiwoom',
          mode: 'real',
          apiId: '0D',
          cached: false,
          stale: live.status !== 'connected',
          data: live.book,
          fetchedAt: live.bookReceivedAt,
          dataAsOf: live.book.bid_req_base_tm,
        }
      : undefined
  const data =
    kind === 'orderbook'
      ? {
          ...restData,
          result: liveResult ?? restData.result,
          error: live?.error ?? (liveResult ? undefined : restData.error),
        }
      : restData
  const command = (value: WidgetCommand) => {
    setActionError(undefined)
    void window.desktop.manageWidget(value).catch((cause) => setActionError(errorText(cause)))
  }
  return (
    <aside
      aria-label={detachedKind ? `${WIDGETS[kind]} 위젯 창` : '시장 위젯 사이드바'}
      className={cn(
        'flex min-h-0 flex-col bg-background text-foreground',
        detachedKind
          ? 'h-dvh w-full'
          : kind === 'orderbook' || kind === 'chart'
            ? 'h-full w-[620px] max-w-[65vw] shrink-0 border-t border-l border-border/65'
            : 'h-full w-88 shrink-0 border-t border-l border-border/65 min-[1450px]:w-96',
      )}
    >
      {detachedKind !== 'chart' && (
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <h2 className="flex-1 text-[13px] font-medium">
            {detachedKind ? WIDGETS[kind] : '시장'}
          </h2>
          {detachedKind ? (
            <Button
              variant="ghost"
              size="icon-xs"
              title="사이드바로 가져오기"
              aria-label="사이드바로 가져오기"
              onClick={() => command({ type: 'dock', kind })}
            >
              <PanelRightClose className="size-3.5" />
            </Button>
          ) : (
            <Button variant="ghost" size="icon-xs" aria-label="시장 위젯 닫기" onClick={onClose}>
              <X className="size-3.5" />
            </Button>
          )}
        </div>
      )}
      {!detachedKind && (
        <fieldset aria-label="위젯 선택" className="flex shrink-0 gap-1 border-b px-3 py-2">
          {(Object.entries(WIDGETS) as [WidgetKind, string][]).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={kind === id}
              onClick={() => {
                setTab(id)
                setActionError(undefined)
              }}
              className={cn(
                'flex-1 rounded-md px-2 py-1.5 text-xs transition-colors',
                kind === id
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted/60',
              )}
            >
              {label}
              {state?.detached.includes(id) && <ExternalLink className="ml-1 inline size-2.5" />}
            </button>
          ))}
        </fieldset>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state && kind !== 'chart' && (
          <div className="border-b px-4 py-3">
            {kind === 'account' ? (
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`date-${detachedKind ?? 'sidebar'}`}
                  className="text-xs text-muted-foreground"
                >
                  조회일
                </label>
                <input
                  id={`date-${detachedKind ?? 'sidebar'}`}
                  aria-label="수익률 조회일"
                  type="date"
                  max={dateISO(koreaToday())}
                  value={dateISO(state.date)}
                  onChange={(event) => {
                    const date = event.target.value.replaceAll('-', '')
                    if (date.length === 8) command({ type: 'date', date })
                  }}
                  className="min-w-0 rounded-md border bg-background px-2 py-1.5 text-xs tabular-nums"
                />
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => command({ type: 'date', date: koreaToday() })}
                >
                  오늘
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <SymbolPicker
                    state={state}
                    enabled={kind === 'stock' || configured}
                    local={kind === 'stock'}
                    command={command}
                  />
                </div>
                {kind !== 'stock' && (
                  <NativeSelect
                    aria-label="조회 거래소"
                    size="sm"
                    value={state.venue}
                    onChange={(event) =>
                      command({
                        type: 'select',
                        symbol: state.symbol,
                        name: state.name,
                        venue: event.target.value as WidgetState['venue'],
                      })
                    }
                  >
                    {['SOR', 'KRX', 'NXT'].map((venue) => (
                      <NativeSelectOption key={venue} value={venue}>
                        {venue === 'SOR' ? '통합' : venue}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </div>
            )}
          </div>
        )}
        {kind !== 'chart' && (
          <div className="flex items-center justify-between gap-2 px-4 py-2">
            <span className="text-[10px] text-muted-foreground">
              {paused
                ? '수신 일시정지'
                : kind === 'orderbook'
                  ? live?.status === 'connected'
                    ? live.book
                      ? '● 실시간 호가 · 체결'
                      : '연결됨 · 호가 수신 대기'
                    : live?.status === 'reconnecting'
                      ? '실시간 재연결 중…'
                      : live?.status === 'error'
                        ? '실시간 연결 오류'
                        : '실시간 연결 중…'
                  : kind === 'stock'
                    ? '네이버 증권'
                    : `${interval / 1000}초마다 조회`}
            </span>
            <div className="flex gap-0.5">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={paused ? '자동 갱신 시작' : '자동 갱신 중지'}
                title={paused ? '자동 갱신 시작' : '자동 갱신 중지'}
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="위젯 새로고침"
                title="새로고침"
                disabled={detached || (kind !== 'stock' && (data.loading || !configured))}
                onClick={() => {
                  if (kind === 'stock') setStockRefresh((value) => value + 1)
                  else data.refresh()
                  if (kind === 'orderbook' && state && !paused)
                    void window.desktop
                      .subscribeMarket({ symbol: state.symbol, venue: state.venue })
                      .catch(() => {})
                }}
              >
                <RefreshCw className={cn('size-3', data.loading && 'animate-spin')} />
              </Button>

              {!detachedKind && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`${WIDGETS[kind]} 새 창으로 열기`}
                  title="새 창으로 열기"
                  onClick={() => command({ type: 'detach', kind })}
                >
                  <ExternalLink className="size-3" />
                </Button>
              )}
            </div>
          </div>
        )}
        {actionError && (
          <p role="alert" className="px-4 py-2 text-xs leading-5 text-destructive">
            {actionError}
          </p>
        )}
        {detached ? (
          <div className="px-6 py-12 text-center">
            <ExternalLink className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-4 text-xs text-muted-foreground">별도 창에서 보고 있습니다.</p>
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => command({ type: 'detach', kind })}>
                창 보기
              </Button>
              <Button variant="ghost" size="sm" onClick={() => command({ type: 'dock', kind })}>
                가져오기
              </Button>
            </div>
          </div>
        ) : kind === 'chart' && state ? (
          <DailyChart
            key={`${state.symbol}:${state.venue}`}
            code={state.symbol}
            series={state.venue === 'SOR' ? 'KRX_NXT' : state.venue}
            controls={
              <fieldset
                aria-label="차트 종목 선택"
                className="flex min-w-0 flex-wrap items-center gap-2"
              >
                <SymbolPicker state={state} enabled local compact command={command} />
                <NativeSelect
                  aria-label="조회 거래소"
                  size="sm"
                  value={state.venue}
                  className="h-7 text-xs"
                  onChange={(event) =>
                    command({
                      type: 'select',
                      symbol: state.symbol,
                      name: state.name,
                      venue: event.target.value as WidgetState['venue'],
                    })
                  }
                >
                  {['SOR', 'KRX', 'NXT'].map((venue) => (
                    <NativeSelectOption key={venue} value={venue}>
                      {venue === 'SOR' ? '통합' : venue}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={detachedKind ? '사이드바로 가져오기' : '차트 새 창으로 열기'}
                  title={detachedKind ? '사이드바로 가져오기' : '새 창으로 열기'}
                  onClick={() => command({ type: detachedKind ? 'dock' : 'detach', kind: 'chart' })}
                >
                  {detachedKind ? (
                    <PanelRightClose className="size-3.5" />
                  ) : (
                    <ExternalLink className="size-3" />
                  )}
                </Button>
              </fieldset>
            }
          />
        ) : kind === 'stock' && state ? (
          <CachedStockInfo
            key={state.symbol}
            code={state.symbol}
            paused={paused}
            refresh={stockRefresh}
          />
        ) : !broker || !state ? (
          <p role="status" className="px-4 py-10 text-center text-xs text-muted-foreground">
            불러오는 중…
          </p>
        ) : !configured ? (
          <div className="px-6 py-10">
            <p className="text-[13px] font-medium">키움증권을 연결해 주세요</p>
            <p className="mt-2 text-xs leading-6 text-muted-foreground">
              실전투자 키를 연결하면 데이터를 조회할 수 있습니다.
            </p>
            <Button
              className="mt-4"
              variant="outline"
              size="sm"
              onClick={() => command({ type: 'settings' })}
            >
              증권사 설정 열기
            </Button>
          </div>
        ) : (
          <>
            {data.error && (
              <div
                role="alert"
                className="mx-4 mb-3 rounded-md bg-destructive/5 px-3 py-2.5 text-xs leading-5 text-destructive"
              >
                {data.error}
                {data.result && <p className="mt-1">마지막으로 받은 데이터를 표시합니다.</p>}
              </div>
            )}
            {data.result ? (
              kind === 'orderbook' ? (
                <ClickOrderBook
                  key={`${state.symbol}:${state.venue}`}
                  trades={live?.trades ?? []}
                  value={data.result.data}
                  state={state}
                  fetchedAt={data.result.fetchedAt}
                  disabled={Boolean(
                    data.error ||
                      broker.busy ||
                      broker.connection.error ||
                      live?.status !== 'connected' ||
                      !live.book ||
                      paused,
                  )}
                />
              ) : (
                <AccountReturns value={data.result.data} />
              )
            ) : data.loading ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground"
              >
                <LoaderCircle className="size-3.5 animate-spin" />
                조회 중…
              </div>
            ) : (
              !data.error && (
                <p className="px-4 py-10 text-center text-xs text-muted-foreground">
                  아직 조회한 데이터가 없습니다.
                </p>
              )
            )}
            {data.result && (
              <div className="mx-4 mt-4 border-t py-3 text-[10px] leading-5 text-muted-foreground">
                {['ka10004', '0D'].includes(data.result.apiId ?? '') && data.result.dataAsOf && (
                  <p>호가 기준 {clock(data.result.dataAsOf)} · 날짜 미제공</p>
                )}
                <p>
                  수신 {receivedTime(data.result.fetchedAt)} KST
                  {data.result.cached ? ' · 캐시' : ''}
                </p>
                {kind !== 'account' && (
                  <p>
                    {kind === 'orderbook'
                      ? liveResult
                        ? '웹소켓 수신 시점 · 체결은 수신 시작 이후 기록입니다.'
                        : '초기 조회 스냅샷 · 실시간 수신 대기 중입니다.'
                      : '조회 시점의 데이터입니다.'}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

function dateISO(date: string) {
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`
}
function clock(value: string) {
  return /^\d{6}$/.test(value)
    ? `${value.slice(0, 2)}:${value.slice(2, 4)}:${value.slice(4, 6)}`
    : value
}
function AccountReturns({ value }: { value: unknown }) {
  const data = record(value)
  const holdings = Array.isArray(data.day_bal_rt) ? data.day_bal_rt.map(record) : []
  return (
    <div className="px-4">
      <p className="text-[11px] text-muted-foreground">잔고 수익률</p>
      <p
        className={cn(
          'mt-1 text-[28px] leading-10 font-semibold tracking-tight tabular-nums',
          trendClass(data.tot_prft_rt),
        )}
      >
        {percentage(data.tot_prft_rt)}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {typeof data.dt === 'string' ? dateISO(data.dt) : '요청일'} 기준
      </p>
      <dl className="mt-5 divide-y divide-border/50">
        {[
          ['총 매입금액', data.tot_buy_amt],
          ['총 평가금액', data.tot_evlt_amt],
          ['평가손익', data.tot_evltv_prft],
          ['예수금', data.dbst_bal],
          ['추정자산', data.day_stk_asst],
        ].map(([label, number]) => (
          <div
            key={String(label)}
            className="flex items-center justify-between gap-2 py-2.5 text-xs"
          >
            <dt className="text-muted-foreground">{String(label)}</dt>
            <dd
              className={cn(
                'text-right font-medium tabular-nums',
                label === '평가손익' && trendClass(number),
              )}
            >
              {brokerNumber(number)}
              {brokerNumber(number) !== '—' ? '원' : ''}
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-6 mb-2 text-xs font-medium">
        보유종목 <span className="ml-1 text-muted-foreground">{holdings.length}</span>
      </h3>
      {!holdings.length && (
        <p className="py-6 text-xs text-muted-foreground">해당 일자의 보유종목이 없습니다.</p>
      )}
      <div className="divide-y divide-border/50">
        {holdings.map((row) => (
          <div key={String(row.stk_cd)} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium">
                {String(row.stk_nm ?? row.stk_cd ?? '—')}
              </p>
              <p className="mt-1 text-[10px] text-muted-foreground">
                {brokerNumber(row.rmnd_qty)}주 · {String(row.stk_cd ?? '')}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className={cn('text-xs tabular-nums', trendClass(row.prft_rt))}>
                {percentage(row.prft_rt)}
              </p>
              <p className="mt-1 text-[10px] tabular-nums text-muted-foreground">
                {brokerNumber(row.evltv_prft)}원
              </p>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-4 text-[10px] leading-5 text-muted-foreground">
        지정일의 잔고 평가 기준입니다. 기간 수익률·실현손익과 다릅니다.
      </p>
    </div>
  )
}
