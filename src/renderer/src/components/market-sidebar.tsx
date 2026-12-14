import { PreviewCard } from '@base-ui/react/preview-card'
import { ExternalLink, Pause, Play, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { brokerNumber, trendClass } from '@/lib/market-format'
import { cn } from '@/lib/utils'
import type { BrokerResult } from '../../../shared/broker'
import type { WidgetCommand, WidgetState } from '../../../shared/widgets'
import { useAccount } from '../lib/use-account'
import { useLiveMarket } from '../lib/use-live-market'
import { useWatchMarket } from '../lib/use-market-context'
import { errorText, useConnection, useMarketQuery, useWidgetState } from '../lib/use-market-widgets'
import { useQuotes } from '../lib/use-quotes'
import { useWatchlist } from '../lib/use-watchlist'
import { CachedStockInfo } from './cached-stock-info'
import { ClickOrderBook } from './click-order-book'
import { DailyChart } from './daily-chart'
import { SymbolPicker } from './market-widgets'

const ratio = (value: number | null | undefined) =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
const eok = (value: number | null | undefined) =>
  value == null ? '—' : `${Math.round(value / 1e8).toLocaleString('ko-KR')}억`

/** One screen: header with hover stock info, click order book, compact chart, watchlist rows. */
export function MarketSidebar({ onClose }: { onClose: () => void }) {
  const state = useWidgetState()
  const broker = useConnection()
  const [paused, setPaused] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const configured = Boolean(broker?.connection.configured)
  const ready = configured && !broker?.busy
  const rest = useMarketQuery(
    state ? { type: 'stock-orderbook', symbol: state.symbol, venue: state.venue } : undefined,
    ready,
    5000,
    true,
  )
  const live = useLiveMarket(state, ready && !paused)
  const quote = useQuotes(state ? [state.symbol] : [])[state?.symbol ?? '']
  const book: BrokerResult | undefined =
    live?.book && live.bookReceivedAt
      ? {
          source: 'kiwoom',
          mode: 'real',
          apiId: '0D',
          cached: false,
          stale: live.status !== 'connected',
          data: live.book,
          fetchedAt: live.bookReceivedAt,
        }
      : rest.result
  const bookError = live?.error ?? (book ? undefined : rest.error)
  const command = (value: WidgetCommand) => {
    setActionError(undefined)
    void window.desktop.manageWidget(value).catch((cause) => setActionError(errorText(cause)))
  }
  const chartDetached = Boolean(state?.detached.includes('chart'))
  return (
    <aside
      aria-label="시장 위젯 사이드바"
      className="@container flex h-full w-[780px] max-w-[72vw] shrink-0 flex-col border-t border-l border-border/65 bg-background text-foreground"
    >
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        {state ? (
          <>
            <PreviewCard.Root>
              <PreviewCard.Trigger
                delay={250}
                closeDelay={150}
                render={<div className="w-44 min-w-0 shrink-0" />}
              >
                <SymbolPicker state={state} enabled local compact command={command} />
              </PreviewCard.Trigger>
              <PreviewCard.Portal>
                <PreviewCard.Positioner side="bottom" align="start" sideOffset={6} className="z-50">
                  <PreviewCard.Popup
                    aria-label="종목정보"
                    className="max-h-[70vh] w-[380px] overflow-y-auto rounded-xl border bg-popover text-popover-foreground shadow-xl"
                  >
                    <CachedStockInfo code={state.symbol} paused={false} refresh={0} />
                  </PreviewCard.Popup>
                </PreviewCard.Positioner>
              </PreviewCard.Portal>
            </PreviewCard.Root>
            <div className="flex min-w-32 items-baseline gap-2 tabular-nums">
              <span className={cn('text-[15px] font-semibold', trendClass(quote?.change))}>
                {quote?.price == null ? '—' : brokerNumber(quote.price)}
              </span>
              <span className={cn('text-xs', trendClass(quote?.ratio))}>{ratio(quote?.ratio)}</span>
            </div>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">불러오는 중…</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {state && (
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
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={paused ? '실시간 수신 시작' : '실시간 수신 중지'}
            title={paused ? '실시간 수신 시작' : '실시간 수신 중지'}
            onClick={() => setPaused(!paused)}
          >
            {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label="시장 위젯 닫기" onClick={onClose}>
            <X className="size-3.5" />
          </Button>
        </div>
      </header>
      {actionError && (
        <p role="alert" className="px-4 py-2 text-xs text-destructive">
          {actionError}
        </p>
      )}
      {/* Stable gutter: a scrollbar appearing while data loads must not shift the layout. */}
      <div className="grid min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] @min-[720px]:grid-cols-[360px_minmax(0,1fr)]">
        <section
          aria-label="호가"
          className="min-w-0 border-border/60 p-3 @min-[720px]:border-r @max-[719px]:border-b"
        >
          <p className="mb-2 flex items-center justify-between text-[10px] text-muted-foreground">
            <span>
              {paused
                ? '실시간 수신 일시정지'
                : live?.status === 'connected'
                  ? live.book
                    ? '● 실시간 호가'
                    : '연결됨 · 호가 대기'
                  : live?.status === 'reconnecting'
                    ? '실시간 재연결 중…'
                    : live?.status === 'error'
                      ? '실시간 연결 오류'
                      : configured
                        ? '실시간 연결 중…'
                        : ''}
            </span>
            <span>{state?.symbol}</span>
          </p>
          {!broker || !state ? (
            <p className="py-10 text-center text-xs text-muted-foreground">불러오는 중…</p>
          ) : !configured ? (
            <div className="py-8 text-center">
              <p className="text-[13px] font-medium">키움증권을 연결해 주세요</p>
              <p className="mt-2 text-xs leading-6 text-muted-foreground">
                호가와 주문은 키움 실전 계좌 연결 후 사용할 수 있습니다.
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
              {bookError && (
                <p
                  role="alert"
                  className="mb-2 rounded-md bg-destructive/5 px-2 py-1.5 text-[11px] text-destructive"
                >
                  {bookError}
                </p>
              )}
              {/* Keep the same frame while the new symbol loads; values fill in place. */}
              <ClickOrderBook
                key={`${state.symbol}:${state.venue}`}
                value={book?.data ?? {}}
                state={state}
                fetchedAt={book?.fetchedAt ?? ''}
                trades={live?.trades ?? []}
                disabled={Boolean(
                  !book ||
                    bookError ||
                    broker.busy ||
                    broker.connection.error ||
                    live?.status !== 'connected' ||
                    !live.book ||
                    paused,
                )}
              />
              <HoldingsSummary
                selected={state.symbol}
                onSelect={(symbol, name) =>
                  command({ type: 'select', symbol, name, venue: state.venue })
                }
              />
            </>
          )}
        </section>
        <div className="flex min-w-0 flex-col">
          <section
            aria-label="차트"
            className="h-[360px] shrink-0 overflow-hidden border-b border-border/60 p-3"
          >
            {!state ? null : chartDetached ? (
              <div className="flex h-full flex-col items-center justify-center text-center">
                <p className="text-xs text-muted-foreground">별도 창에서 보고 있습니다.</p>
                <div className="mt-3 flex justify-center gap-2">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => command({ type: 'detach', kind: 'chart' })}
                  >
                    창 보기
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => command({ type: 'dock', kind: 'chart' })}
                  >
                    가져오기
                  </Button>
                </div>
              </div>
            ) : (
              <DailyChart
                key={`${state.symbol}:${state.venue}`}
                compact
                code={state.symbol}
                series={state.venue === 'SOR' ? 'KRX_NXT' : state.venue}
                controls={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="차트 새 창으로 열기"
                    title="새 창으로 열기"
                    onClick={() => command({ type: 'detach', kind: 'chart' })}
                  >
                    <ExternalLink className="size-3" />
                  </Button>
                }
              />
            )}
          </section>
          <WatchSummary
            selected={state?.symbol}
            onSelect={(symbol, name) =>
              state && command({ type: 'select', symbol, name, venue: state.venue })
            }
          />
        </div>
      </div>
    </aside>
  )
}

const kstTime = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleTimeString('ko-KR', {
        timeZone: 'Asia/Seoul',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : ''

/** My Kiwoom holdings (stored every 10 seconds), one row per stock; click to open it. */
function HoldingsSummary({
  selected,
  onSelect,
}: {
  selected: string
  onSelect: (symbol: string, name: string) => void
}) {
  const account = useAccount()
  const holdings = account?.holdings ?? []
  return (
    <section aria-label="보유종목" className="mt-3">
      <h3 className="mb-1 flex items-baseline gap-1.5 text-[11px] font-medium text-muted-foreground">
        보유종목 <span className="tabular-nums">{holdings.length}</span>
        <span className="ml-auto text-[10px] font-normal tabular-nums">
          {account?.errors.holdings
            ? `갱신 실패 · ${kstTime(account.updated.holdings)} 값`
            : kstTime(account?.updated.holdings)}
        </span>
      </h3>
      {holdings.length ? (
        <div className="max-h-44 overflow-y-auto">
          <table className="w-full border-collapse text-[11px] tabular-nums">
            <thead className="text-[10px] text-muted-foreground">
              <tr className="border-b">
                <th className="py-1 text-left font-normal">종목</th>
                <th className="text-right font-normal">수량</th>
                <th className="text-right font-normal">평단</th>
                <th className="text-right font-normal">수익률</th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((item) => (
                <tr
                  key={item.symbol}
                  aria-selected={selected === item.symbol}
                  onClick={() => onSelect(item.symbol, item.name)}
                  className={cn(
                    'cursor-pointer border-b border-border/40 hover:bg-muted/50',
                    selected === item.symbol && 'bg-muted',
                  )}
                >
                  <td className="max-w-28 truncate py-1 font-medium" title={item.name}>
                    {item.name}
                  </td>
                  <td className="text-right">{brokerNumber(item.quantity)}</td>
                  <td className="text-right">
                    {item.average === null ? '—' : brokerNumber(Math.round(item.average))}
                  </td>
                  <td className={cn('text-right', trendClass(item.returnRate))}>
                    {ratio(item.returnRate)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="py-2 text-[11px] text-muted-foreground">
          {account?.updated.holdings
            ? '보유종목 없음'
            : (account?.idle ?? '계좌 정보를 불러오는 중…')}
        </p>
      )}
    </section>
  )
}

/** Watchlist, one row per stock: price, change, turnover and distance from the all-time high. */
function WatchSummary({
  selected,
  onSelect,
}: {
  selected?: string
  onSelect: (symbol: string, name: string) => void
}) {
  const stocks = useWatchlist().state?.stocks ?? []
  const quotes = useQuotes(stocks.map((stock) => stock.symbol))
  const stats = useWatchMarket()?.stats ?? {}
  return (
    <section aria-label="관심종목 요약" className="min-h-0 p-3">
      <h3 className="mb-1.5 text-[11px] font-medium text-muted-foreground">
        관심종목 <span className="tabular-nums">{stocks.length}</span>
      </h3>
      {stocks.length ? (
        <table className="w-full border-collapse text-[11px] tabular-nums">
          <thead className="text-[10px] text-muted-foreground">
            <tr className="border-b">
              <th className="py-1.5 text-left font-normal">종목</th>
              <th className="text-right font-normal">현재가</th>
              <th className="text-right font-normal">등락</th>
              <th className="text-right font-normal">거래대금</th>
              <th className="text-right font-normal" title="역사적 최고가 대비">
                고점대비
              </th>
            </tr>
          </thead>
          <tbody>
            {stocks.map((stock) => {
              const quote = quotes[stock.symbol]
              const high = stats[stock.symbol]?.allTimeHigh?.price
              return (
                <tr
                  key={stock.symbol}
                  aria-selected={selected === stock.symbol}
                  onClick={() => onSelect(stock.symbol, stock.name)}
                  className={cn(
                    'cursor-pointer border-b border-border/40 hover:bg-muted/50',
                    selected === stock.symbol && 'bg-muted',
                  )}
                >
                  <td
                    className="max-w-28 truncate py-1.5 font-medium"
                    title={stock.comment || stock.name}
                  >
                    {stock.name}
                  </td>
                  <td className="text-right">
                    {quote?.price == null ? '—' : brokerNumber(quote.price)}
                  </td>
                  <td className={cn('text-right', trendClass(quote?.ratio))}>
                    {ratio(quote?.ratio)}
                  </td>
                  <td className="text-right text-muted-foreground">{eok(quote?.tradeValue)}</td>
                  <td className="text-right text-muted-foreground">
                    {high && quote?.price ? ratio((quote.price / high - 1) * 100) : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : (
        <p className="py-6 text-center text-[11px] text-muted-foreground">
          관심종목 창(별 아이콘)에서 종목을 추가하면 여기에 요약됩니다.
        </p>
      )}
    </section>
  )
}
