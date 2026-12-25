import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Ellipsis, Radar, Settings2, Sparkles, X } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import type { WatchMarketState } from '../../../shared/market-context'
import {
  enabledSignalCount,
  type ReadyCommand,
  type ReadySignal,
  type ReadyState,
  SIGNAL_LABELS,
} from '../../../shared/ready'
import {
  allowsReadyBuy,
  BUY_STATUS_LABELS,
  checkReadyBuy,
  readyBuyDescription,
} from '../../../shared/ready-buy'
import type { StockQuote } from '../../../shared/stock-cache'
import { SYMBOL_SCOPE_LABELS } from '../../../shared/trading-settings'
import { koreaDay, type WatchStock } from '../../../shared/watchlist'
import { brokerNumber, trendClass } from '../lib/market-format'
import { type MoveRow, useStockOrder } from '../lib/use-stock-order'
import { useTradingSettings } from '../lib/use-trading-settings'
import { cn } from '../lib/utils'
import {
  arrangeRows,
  READY_FILTERS,
  READY_SORTS,
  shortWon,
  type WatchFilter,
  type WatchRow,
  type WatchSort,
} from '../lib/watch-sort'
import { barClock, signalStatus } from './ready-marks'
import { Button } from './ui/button'
import { highLabel, priceVsHigh, recordPercent, volumeLabel, WatchTurnover } from './watch-metrics'
import { selectStockRow, stockTable, WatchStockName } from './watch-stock-name'

type StockRef = Pick<WatchStock, 'symbol' | 'name'>

/** 준비된 종목: the stocks that are traded, their monitor and analysis status, and today's anomalies. */
export function ReadyTab({
  stocks,
  ready,
  quotes,
  market,
  onReorder,
  arrangement,
  onArrange,
  controls,
  search,
  onSelect,
  onDetail,
  onBuyLimits,
  onRationale,
  onSignals,
  onSettings,
  onCommand,
}: {
  stocks: WatchStock[]
  ready?: ReadyState
  quotes: Record<string, StockQuote>
  market?: WatchMarketState
  onReorder: MoveRow
  arrangement: { sort: WatchSort; filter: WatchFilter }
  onArrange: (next: Partial<{ sort: WatchSort; filter: WatchFilter }>) => void
  /** Sort and filter selects. */
  controls: (
    sorts: typeof READY_SORTS,
    filters: typeof READY_FILTERS,
    value: { sort: WatchSort; filter: WatchFilter },
    onChange: (next: Partial<{ sort: WatchSort; filter: WatchFilter }>) => void,
  ) => ReactNode
  search: ReactNode
  onSelect: (stock: StockRef) => void
  onDetail: (symbol: string) => void
  onBuyLimits: (stock: StockRef) => void
  onRationale: (symbol: string) => void
  onSignals: (symbol: string) => void
  onSettings: () => void
  onCommand: (command: ReadyCommand) => Promise<boolean>
}) {
  const trading = useTradingSettings()
  const [confirmScope, setConfirmScope] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const monitoring = signalStatus(ready, stocks)
  const today = koreaDay()
  const signals = (ready?.signals ?? []).filter((signal) => signal.time.startsWith(today))
  const latestSignal = new Map<string, ReadySignal>()
  for (const signal of signals)
    if (!latestSignal.has(signal.symbol)) latestSignal.set(signal.symbol, signal)
  const bySymbol = new Map(stocks.map((stock) => [stock.symbol, stock]))
  const now = Date.now()
  const checks = new Map(
    stocks.map((stock) => [
      stock.symbol,
      checkReadyBuy(
        stock,
        quotes[stock.symbol],
        market?.stats[stock.symbol],
        market?.peaks[stock.symbol],
        now,
      ),
    ]),
  )
  const disabled = stocks.filter((stock) => stock.buyLimits?.enabled === false).length
  const passed = stocks.filter(
    (stock) =>
      stock.rationale?.day === today &&
      stock.rationale.verdict === 'O' &&
      allowsReadyBuy(checks.get(stock.symbol)),
  ).length
  const rows = arrangeRows(
    stocks.map((stock): WatchRow => {
      const quote = quotes[stock.symbol]
      const stats = market?.stats[stock.symbol]
      return {
        symbol: stock.symbol,
        name: stock.name,
        ratio: quote?.ratio ?? null,
        tradeValue: quote?.tradeValue ?? null,
        peak: market?.peaks?.[stock.symbol]?.value ?? null,
        fromHigh: priceVsHigh(stats, quote?.price),
        buyStatus: checks.get(stock.symbol)?.status,
        score: ready?.analyses[stock.symbol]?.result?.score ?? null,
        signalAt: latestSignal.get(stock.symbol)?.at,
      }
    }),
    arrangement.sort,
    arrangement.filter,
  )

  const dragRow = useStockOrder(
    rows.map(({ symbol }) => ({ symbol, tier: 'ready' })),
    arrangement.sort === 'default' ? onReorder : undefined,
  )
  const analyzer = ready?.analyzer
  const working = (analyzer?.queued ?? 0) + (analyzer?.running ?? 0)
  const buyScope = trading.state?.symbols.buy
  const scoped = buyScope === 'ready'

  return (
    <>
      <section
        aria-label="준비된 종목 상태"
        className="mb-1.5 flex items-center gap-2 text-[11px] whitespace-nowrap text-muted-foreground"
      >
        <span className="flex min-w-0 items-center gap-1" title={monitoring.detail}>
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              monitoring.active ? 'bg-emerald-500' : 'bg-muted-foreground/55',
            )}
          />
          <span className="truncate">
            {monitoring.label === '설정 필요' ? '감시 설정 필요' : monitoring.label}
          </span>
        </span>
        {stocks.length > 0 && (
          <span
            className="shrink-0 tabular-nums"
            title="명분이 O이면서 거래 기준을 충족했거나 거래 기준을 꺼 둔 종목 수"
          >
            매수 충족{' '}
            <strong className="font-medium text-foreground">
              {passed}/{stocks.length}
            </strong>
          </span>
        )}
        {disabled > 0 && (
          <span className="shrink-0 text-[10px]" title="당일 매수 조건을 끈 종목 수">
            조건 꺼짐 {disabled}
          </span>
        )}
        {buyScope && !scoped && (
          <button
            type="button"
            title="준비된 종목만 매수하도록 변경"
            aria-label="준비된 종목만 매수하도록 변경"
            className="truncate text-amber-700 hover:underline dark:text-amber-400"
            onClick={() => setConfirmScope(true)}
          >
            매수 범위 · {SYMBOL_SCOPE_LABELS[buyScope]}
          </button>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            size="xs"
            variant="ghost"
            className="gap-1 px-1 text-[11px]"
            disabled={!working && !stocks.length}
            aria-label={working ? '분석 취소' : '전체 분석'}
            title={working ? '분석 취소' : (analyzer?.error ?? '전체 분석')}
            onClick={() => void onCommand(working ? { type: 'cancel' } : { type: 'analyze' })}
          >
            {working ? <X className="size-3" /> : <Sparkles className="size-3" />}
            <span className="hidden @[350px]:inline">{working ? '분석 취소' : '전체 분석'}</span>
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="준비된 종목 설정"
            title="준비된 종목 설정"
            onClick={onSettings}
          >
            <Settings2 className="size-3.5" />
          </Button>
        </div>
      </section>
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="min-w-28 flex-1">{search}</div>
        {controls(READY_SORTS, READY_FILTERS, arrangement, onArrange)}
      </div>
      <table
        aria-label="준비된 종목 목록"
        className={`${stockTable} [&_tbody_tr]:cursor-pointer @max-[255px]:text-[10px] @max-[255px]:[&_tr>*+*]:pl-0.5`}
      >
        <thead className="sticky top-0 z-10 bg-background">
          <tr>
            <th>종목</th>
            <th className="hidden text-right @[255px]:table-cell">현재가</th>
            <th className="hidden text-right @[480px]:table-cell">등락</th>
            <th className="text-right" title={volumeLabel}>
              거래대금{' '}
              <span className="text-[9px]">
                (<span className="hidden @[386px]:inline">3년 </span>거래량%)
              </span>
            </th>
            <th className="text-right" title={highLabel}>
              최고가<span className="hidden @[255px]:inline"> 대비</span>
            </th>
            <th className="hidden text-right @[570px]:table-cell">3분 최고</th>
            <th
              className="hidden text-center @[255px]:table-cell"
              title="오늘의 명분 · 매일 O로 저장해야 매수 가능"
            >
              명분
            </th>
            <th className="hidden text-center @[344px]:table-cell">
              거래<span className="hidden @[390px]:inline"> 기준</span>
            </th>
            <th className="hidden text-center @[405px]:table-cell">감지</th>
            <th className="hidden @[710px]:table-cell">최근 특이점</th>
            <th className="w-7">
              <span className="sr-only">자세히</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const stock = bySymbol.get(row.symbol)
            const buy = checks.get(row.symbol)
            if (!stock || !buy) return null
            const verdict = stock.rationale?.day === today ? stock.rationale.verdict : undefined
            const drag = dragRow(stock)
            const count = enabledSignalCount(stock.signalConditions)
            const signal = latestSignal.get(row.symbol)
            return (
              <tr
                key={row.symbol}
                data-symbol={row.symbol}
                {...drag}
                onClick={(event) => selectStockRow(event, () => onSelect(stock))}
              >
                <td className="w-full max-w-0 @[420px]:w-[24%]">
                  <WatchStockName
                    stock={stock}
                    draggable={!!drag.draggable}
                    onSelect={() => onSelect(stock)}
                  />
                </td>
                <td className="hidden text-right @[255px]:table-cell">
                  {brokerNumber(quotes[row.symbol]?.price)}
                </td>
                <td className={cn('hidden text-right @[480px]:table-cell', trendClass(row.ratio))}>
                  {row.ratio == null ? '—' : `${row.ratio > 0 ? '+' : ''}${row.ratio.toFixed(2)}%`}
                </td>
                <td className="text-right">
                  <WatchTurnover value={row.tradeValue} volumePercent={buy.yearPercent} />
                </td>
                <td className="text-right text-muted-foreground" title={highLabel}>
                  {recordPercent(row.fromHigh)}
                </td>
                <td className="hidden text-right @[570px]:table-cell">{shortWon(row.peak)}</td>
                <td className="hidden text-center @[255px]:table-cell">
                  <button
                    type="button"
                    aria-label={`${stock.name} 오늘의 명분`}
                    title={
                      verdict
                        ? `명분 ${verdict} · 수정 및 기록 보기`
                        : '오늘의 명분 작성 · 현재 매수 불가'
                    }
                    className={cn(
                      'h-6 min-w-7 rounded px-1 font-medium hover:bg-muted hover:underline',
                      verdict === 'O'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : verdict === 'X'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400',
                    )}
                    onClick={() => onRationale(stock.symbol)}
                  >
                    {verdict ?? '작성'}
                  </button>
                </td>
                <td className="hidden text-center @[344px]:table-cell">
                  <button
                    type="button"
                    className={cn(
                      'h-6 px-1 hover:underline',
                      buy.status === 'passed'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : buy.status === 'unset'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-muted-foreground',
                    )}
                    aria-label={`${stock.name} 당일 매수 조건 설정`}
                    title={`${readyBuyDescription(stock.buyLimits)}\n${buy.reason}`}
                    onClick={() => onBuyLimits(stock)}
                  >
                    <span className="hidden @[390px]:inline">{BUY_STATUS_LABELS[buy.status]}</span>
                    <span className="@[390px]:hidden">
                      {
                        {
                          disabled: '꺼짐',
                          unset: '설정',
                          pending: '대기',
                          below: '미달',
                          passed: '충족',
                        }[buy.status]
                      }
                    </span>
                  </button>
                </td>
                <td className="hidden @[405px]:table-cell">
                  <button
                    type="button"
                    className={cn(
                      'flex h-6 w-full items-center justify-center gap-0.5 hover:underline',
                      stock.signalConditions
                        ? 'text-muted-foreground'
                        : 'text-amber-700 dark:text-amber-400',
                    )}
                    aria-label={`${stock.name} 특이점 감지 설정`}
                    title={
                      stock.signalConditions ? `감지 조건 ${count}개 사용` : '감지 조건 설정 필요'
                    }
                    onClick={() => onSignals(stock.symbol)}
                  >
                    <Radar className="hidden size-3 @[390px]:inline" />
                    {stock.signalConditions ? count || '끔' : '설정'}
                  </button>
                </td>
                <td className="hidden text-[10px] text-muted-foreground @[710px]:table-cell">
                  {signal ? `${SIGNAL_LABELS[signal.kind]} · ${barClock(signal.time)}` : '—'}
                </td>
                <td className="text-right">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`${stock.name} 자세히`}
                    title="자세히 · 분석 · 분류"
                    onClick={() => onDetail(stock.symbol)}
                  >
                    <Ellipsis className="size-3.5" />
                  </Button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!rows.length && (
        <p className="py-6 text-center text-[11px] text-muted-foreground">
          {stocks.length ? '필터에 맞는 종목이 없습니다.' : '아직 준비된 종목이 없습니다'}
        </p>
      )}

      {signals.length > 0 && (
        <details aria-label="오늘의 특이점" className="mt-2">
          <summary className="cursor-pointer text-[11px] text-muted-foreground">
            오늘의 특이점
            <span className="ml-1 text-[10px] text-muted-foreground tabular-nums">
              {signals.length}
            </span>
          </summary>
          <div className="flex">
            <button
              type="button"
              className="ml-auto text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => void onCommand({ type: 'clear-signals' })}
            >
              기록 지우기
            </button>
          </div>
          <ul className="divide-y divide-border/50 text-[11px]">
            {signals.slice(0, 40).map((signal) => (
              <li key={signal.id}>
                <button
                  type="button"
                  className="flex w-full items-baseline gap-1.5 py-1.5 text-left hover:bg-muted/50"
                  onClick={() => onSelect({ symbol: signal.symbol, name: signal.name })}
                >
                  <span className="w-9 shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {barClock(signal.time)}
                  </span>
                  <span className="w-20 shrink-0 truncate font-medium @lg:w-28">{signal.name}</span>
                  <span className="shrink-0 rounded bg-amber-500/12 px-1 text-[10px] font-medium text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">
                    {SIGNAL_LABELS[signal.kind]}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {signal.text}
                  </span>
                  <span className="hidden shrink-0 tabular-nums @lg:inline">
                    {brokerNumber(signal.price)}
                  </span>
                  <span
                    className={`w-14 shrink-0 text-right text-[11px] tabular-nums ${trendClass(signal.ratio)}`}
                  >
                    {signal.ratio == null
                      ? ''
                      : `${signal.ratio > 0 ? '+' : ''}${signal.ratio.toFixed(2)}%`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <AlertDialog.Root open={confirmScope} onOpenChange={setConfirmScope}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/25 dark:bg-black/55" />
          <AlertDialog.Popup
            initialFocus={cancelRef}
            className="fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 text-foreground shadow-xl outline-none"
          >
            <AlertDialog.Title className="text-base font-semibold">
              준비된 종목만 매수하도록 바꿀까요?
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-3 text-[13px] leading-6 break-keep text-muted-foreground">
              앱(호가창·AI 에이전트)에서 내는 매수 주문은 준비된 종목이 아니면 보내기 전에
              거절합니다.
              {trading.state?.forceSell.enabled
                ? ' 강제 매도가 켜져 있어, 폰·HTS에서 준비된 종목이 아닌 종목을 매수하면 앱이 시장가로 매도합니다.'
                : ''}{' '}
              매도 가능 종목 설정은 바뀌지 않으며, 설정 › 매매원칙에서 언제든 되돌릴 수 있습니다.
            </AlertDialog.Description>
            {trading.error && (
              <p role="alert" className="mt-3 text-xs text-destructive">
                {trading.error}
              </p>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Close render={<Button ref={cancelRef} variant="outline" size="sm" />}>
                취소
              </AlertDialog.Close>
              <Button
                size="sm"
                onClick={() => {
                  const state = trading.state
                  if (!state) return
                  const { revision: _revision, ...rest } = state
                  void trading
                    .save({ ...rest, symbols: { ...state.symbols, buy: 'ready' } })
                    .then((saved) => {
                      if (saved) setConfirmScope(false)
                    })
                }}
              >
                변경
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  )
}
