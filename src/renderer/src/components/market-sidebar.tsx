import { ExternalLink, Pause, Play, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Button } from '@/components/ui/button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { brokerNumber, trendClass } from '@/lib/market-format'
import { cn } from '@/lib/utils'
import type { BrokerResult } from '../../../shared/broker'
import { dailyVolumeComparison } from '../../../shared/ready-buy'
import type { StockQuote } from '../../../shared/stock-cache'
import { stocksInTier, type WatchStock } from '../../../shared/watchlist'
import type { WidgetCommand, WidgetState } from '../../../shared/widgets'
import { useAccount } from '../lib/use-account'
import { useLiveMarket } from '../lib/use-live-market'
import { useWatchMarket } from '../lib/use-market-context'
import { errorText, useConnection, useMarketQuery, useWidgetState } from '../lib/use-market-widgets'
import { useQuotes } from '../lib/use-quotes'
import { type MoveRow, useStockOrder } from '../lib/use-stock-order'
import { useWatchlist } from '../lib/use-watchlist'
import { ClickOrderBook } from './click-order-book'
import { DailyChart } from './daily-chart'
import { SymbolPicker } from './market-widgets'
import { highLabel, priceVsHigh, recordPercent, volumeLabel, WatchTurnover } from './watch-metrics'

const ratio = (value: number | null | undefined) =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
const eok = (value: number | null | undefined) => {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value >= 1e12)
    return `${(value / 1e12).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}조`
  if (value > 0 && value < 1e7) return '<0.1억'
  return `${(value / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: value < 1e10 ? 1 : 0 })}억`
}
const multiple = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}배`

function StockMetrics({ quote }: { quote?: StockQuote }) {
  const metrics = [
    ['시가총액', eok(quote?.marketCap)],
    ['PER', multiple(quote?.fundamentals?.per)],
    ['PBR', multiple(quote?.fundamentals?.pbr)],
    ['거래대금', eok(quote?.tradeValue)],
  ]
  return (
    <dl
      aria-label="종목 주요 지표"
      className="flex min-w-0 items-center gap-3 text-[11px] whitespace-nowrap tabular-nums"
    >
      {metrics.map(([label, value]) => (
        <div key={label} className="flex min-w-0 items-baseline gap-1">
          <dt className="text-[10px] text-muted-foreground">{label}</dt>
          <dd className="truncate font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Order book over chart, holdings over watchlist. Each column scrolls independently. */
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
  // Use one snapshot for the header, price ladder and selected watchlist row.
  const watch = useWatchlist()
  const all = watch.state?.stocks ?? []
  const stocks = [...stocksInTier(all, 'ready'), ...stocksInTier(all, 'watch')]
  const codes = stocks.map((stock) => stock.symbol)
  const quotes = useQuotes(state ? [state.symbol, ...codes] : codes)
  const quote = quotes[state?.symbol ?? '']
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
  const selectStock = (symbol: string, name: string) => {
    if (state) command({ type: 'select', symbol, name, venue: state.venue })
  }
  const status = !configured
    ? ''
    : paused
      ? '일시정지'
      : live?.status === 'connected'
        ? live.book
          ? '실시간'
          : '호가 대기'
        : live?.status === 'reconnecting'
          ? '재연결 중'
          : live?.status === 'error'
            ? '연결 오류'
            : '연결 중'
  return (
    <aside
      aria-label="시장 위젯 사이드바"
      className="@container flex h-full w-[712px] max-w-[72vw] shrink-0 flex-col border-t border-l border-border/65 bg-background text-foreground"
    >
      <header className="flex h-10 shrink-0 items-center gap-3 border-b border-border/70 px-2">
        {state ? (
          <>
            <div className="w-36 min-w-32 shrink">
              <SymbolPicker state={state} enabled local compact command={command} />
            </div>
            <StockMetrics quote={quote} />
          </>
        ) : (
          <span className="text-xs text-muted-foreground">불러오는 중…</span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {state && (
            <NativeSelect
              aria-label="조회 거래소"
              size="sm"
              value={state.venue}
              className="h-6 text-[11px]"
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
      {(actionError || watch.error) && (
        <p role="alert" className="px-4 py-2 text-xs text-destructive">
          {actionError || watch.error}
        </p>
      )}
      <div className="market-panes grid min-h-0 flex-1 grid-cols-2 overflow-hidden">
        <div className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(156px,1fr)] overflow-y-auto border-r border-border/65">
          <section aria-label="호가" className="min-w-0 border-b border-border/65 px-2 pb-1.5">
            {(!broker || !state || !configured) && (
              <h3 className="flex h-7 items-center text-xs font-semibold">호가</h3>
            )}
            {!broker || !state ? (
              <p className="py-10 text-center text-xs text-muted-foreground">불러오는 중…</p>
            ) : !configured ? (
              <div className="flex items-center justify-between gap-2 py-3">
                <p className="text-xs text-muted-foreground">
                  호가와 주문은 키움 계좌 연결이 필요합니다.
                </p>
                <Button variant="outline" size="xs" onClick={() => command({ type: 'settings' })}>
                  증권사 설정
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
                  sidebarQuotes={quotes}
                  status={status}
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
              </>
            )}
          </section>
          <section
            aria-label="차트"
            className="market-chart min-h-0 min-w-0 overflow-hidden px-2 py-1.5"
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
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          <HoldingsSummary enabled={configured} selected={state?.symbol} onSelect={selectStock} />
          <WatchSummary
            stocks={stocks}
            onReorder={watch.command}
            quotes={quotes}
            selected={state?.symbol}
            onSelect={selectStock}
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

interface StockSelection {
  selected?: string
  onSelect: (symbol: string, name: string) => void
}

function SummaryTable({ headings, children }: { headings: string[]; children: ReactNode }) {
  return (
    <div className="min-h-0 overflow-y-auto">
      <table className="w-full border-separate border-spacing-0 text-right text-[11px] whitespace-nowrap tabular-nums">
        <thead className="sticky top-0 z-10 bg-background text-[10px] text-muted-foreground">
          <tr>
            {headings.map((label) => (
              <th
                key={label}
                scope="col"
                title={
                  label === '최고가 대비'
                    ? highLabel
                    : label === '거래대금 (거래량%)'
                      ? volumeLabel
                      : undefined
                }
                className={cn(
                  'h-5 border-b border-border/50 bg-muted/30 px-1 font-normal first:pl-2.5 first:text-left last:pr-2.5',
                  headings.length === 4 ? 'not-first:min-w-16' : 'not-first:min-w-10',
                )}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function SummaryRow({
  item,
  selected,
  onSelect,
  children,
  drag,
}: StockSelection & {
  drag?: ReturnType<ReturnType<typeof useStockOrder>>
  item: { symbol: string; name: string; comment?: string; tier?: WatchStock['tier'] }
  children: ReactNode
}) {
  const current = selected === item.symbol
  return (
    <tr
      {...drag}
      data-symbol={item.symbol}
      data-tier={item.tier}
      aria-selected={current}
      className={cn(
        'cursor-pointer [&>td]:h-6 [&>td]:border-b [&>td]:border-border/35 [&>td]:px-1 [&>td:last-child]:pr-2.5',
        current ? 'bg-blue-500/[0.08]' : 'hover:bg-muted/55',
      )}
      onClick={() => onSelect(item.symbol, item.name)}
    >
      <td className="w-full max-w-0 text-left">
        <button
          type="button"
          className={cn(
            'block w-full truncate rounded-sm pl-1.5 text-left font-medium outline-offset-[-2px]',
            item.tier === 'ready' && 'text-red-600 dark:text-red-400',
            drag?.draggable && 'cursor-grab active:cursor-grabbing',
          )}
          title={item.comment || undefined}
        >
          {item.name}
        </button>
      </td>
      {children}
    </tr>
  )
}

function SummaryHeading({
  label,
  count,
  detail,
}: {
  label: string
  count?: number
  detail?: string
}) {
  return (
    <h3 className="flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-xs font-semibold">
      {label}
      {count !== undefined && (
        <span className="text-[11px] font-medium text-muted-foreground tabular-nums">{count}</span>
      )}
      {detail && (
        <span className="ml-auto text-[10px] font-normal text-muted-foreground tabular-nums">
          {detail}
        </span>
      )}
    </h3>
  )
}

/** Holdings only use the broker snapshot while the account is configured. */
function HoldingsSummary({ enabled, ...selection }: StockSelection & { enabled: boolean }) {
  const account = useAccount(enabled)
  const holdings = account?.holdings ?? []
  const updated = kstTime(account?.updated.holdings)
  const detail = account?.errors.holdings
    ? updated
      ? `갱신 실패 · ${updated} 기준`
      : '갱신 실패'
    : updated
  return (
    <section
      aria-label="보유종목"
      className="flex max-h-[45%] shrink-0 flex-col border-b border-border/65"
    >
      <SummaryHeading
        label="보유종목"
        count={enabled && account ? holdings.length : undefined}
        detail={detail}
      />
      {holdings.length ? (
        <SummaryTable headings={['종목', '수량', '평단', '수익률']}>
          {holdings.map((item) => (
            <SummaryRow key={item.symbol} item={item} {...selection}>
              <td>{brokerNumber(item.quantity)}</td>
              <td>{item.average === null ? '—' : brokerNumber(Math.round(item.average))}</td>
              <td className={trendClass(item.returnRate)}>{ratio(item.returnRate)}</td>
            </SummaryRow>
          ))}
        </SummaryTable>
      ) : (
        <p className="px-2.5 pt-1 pb-3 text-[11px] text-muted-foreground">
          {!enabled
            ? '계좌 연결 필요'
            : account?.updated.holdings
              ? '보유종목 없음'
              : (account?.idle ?? '계좌 조회 중…')}
        </p>
      )}
    </section>
  )
}

function WatchSummary({
  stocks,
  quotes,
  onReorder,
  ...selection
}: StockSelection & {
  stocks: WatchStock[]
  quotes: Record<string, StockQuote>
  onReorder: MoveRow
}) {
  const drag = useStockOrder(stocks, onReorder)
  const stats = useWatchMarket()?.stats ?? {}
  return (
    <section aria-label="관심종목 요약" className="flex min-h-0 flex-1 flex-col">
      <SummaryHeading label="관심종목" count={stocks.length} />
      {stocks.length ? (
        <SummaryTable headings={['종목', '현재가', '등락', '거래대금 (거래량%)', '최고가 대비']}>
          {stocks.map((stock) => {
            const quote = quotes[stock.symbol]
            const daily = stats[stock.symbol]
            const volume = dailyVolumeComparison(stock.symbol, quote, daily, Date.now())
            return (
              <SummaryRow key={stock.symbol} drag={drag(stock)} item={stock} {...selection}>
                <td>{brokerNumber(quote?.price)}</td>
                <td className={trendClass(quote?.ratio)}>{ratio(quote?.ratio)}</td>
                <td>
                  <WatchTurnover value={quote?.tradeValue} volumePercent={volume.yearPercent} />
                </td>
                <td className="text-muted-foreground">
                  {recordPercent(priceVsHigh(daily, quote?.price))}
                </td>
              </SummaryRow>
            )
          })}
        </SummaryTable>
      ) : (
        <p className="px-2.5 pt-1 pb-3 text-[11px] text-muted-foreground">관심종목 없음</p>
      )}
    </section>
  )
}
