import { AlertDialog } from '@base-ui/react/alert-dialog'
import {
  Ellipsis,
  LoaderCircle,
  Radar,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import type { WatchMarketState } from '../../../shared/market-context'
import {
  describeCondition,
  READY_SESSIONS,
  type ReadyCommand,
  type ReadySignal,
  type ReadyState,
  SIGNAL_LABELS,
} from '../../../shared/ready'
import type { StockQuote } from '../../../shared/stock-cache'
import { SYMBOL_SCOPE_LABELS } from '../../../shared/trading-settings'
import { koreaDay, type WatchStock, type WatchTier } from '../../../shared/watchlist'
import { brokerNumber, trendClass } from '../lib/market-format'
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
import { barClock, clockOf, SignalChip, StanceChip, TierToggle } from './ready-marks'
import { Button } from './ui/button'

type StockRef = Pick<WatchStock, 'symbol' | 'name'>

function StatusTile({
  icon,
  label,
  value,
  detail,
  tone,
  action,
}: {
  icon: ReactNode
  label: string
  value: ReactNode
  detail?: ReactNode
  tone?: 'ok' | 'warn' | 'off'
  action?: ReactNode
}) {
  return (
    <div className="flex min-w-44 flex-1 basis-44 items-start gap-2.5 bg-background px-3.5 py-3">
      <span
        className={cn(
          'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg',
          tone === 'ok'
            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
            : tone === 'warn'
              ? 'bg-amber-500/12 text-amber-600 dark:text-amber-300'
              : 'bg-muted text-muted-foreground',
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[10px] text-muted-foreground">{label}</p>
        <p className="mt-0.5 flex items-center gap-1.5 truncate text-[13px] font-medium">{value}</p>
        {detail && (
          <p className="mt-0.5 truncate text-[10px] text-muted-foreground tabular-nums">{detail}</p>
        )}
        {action}
      </div>
    </div>
  )
}

/** 준비된 종목: the stocks that are traded, their monitor and analysis status, and today's anomalies. */
export function ReadyTab({
  stocks,
  ready,
  quotes,
  market,
  moving,
  arrangement,
  onArrange,
  controls,
  search,
  onPlace,
  onSelect,
  onDetail,
  onSettings,
  onCommand,
}: {
  stocks: WatchStock[]
  ready?: ReadyState
  quotes: Record<string, StockQuote>
  market?: WatchMarketState
  /** Symbol whose move is in flight. */
  moving?: string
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
  onPlace: (stock: StockRef, tier: WatchTier) => void
  onSelect: (stock: StockRef) => void
  onDetail: (symbol: string) => void
  onSettings: () => void
  onCommand: (command: ReadyCommand) => Promise<boolean>
}) {
  const trading = useTradingSettings()
  const [confirmScope, setConfirmScope] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const today = koreaDay()
  const signals = (ready?.signals ?? []).filter((signal) => signal.time.startsWith(today))
  const latestSignal = new Map<string, ReadySignal>()
  for (const signal of signals)
    if (!latestSignal.has(signal.symbol)) latestSignal.set(signal.symbol, signal)
  const bySymbol = new Map(stocks.map((stock) => [stock.symbol, stock]))
  const rows = arrangeRows(
    stocks.map((stock): WatchRow => {
      const quote = quotes[stock.symbol]
      const stats = market?.stats[stock.symbol]
      const high = stats?.state === 'ready' ? stats.allTimeHigh?.price : undefined
      return {
        symbol: stock.symbol,
        name: stock.name,
        addedAt: stock.readyAt ?? stock.addedAt,
        ratio: quote?.ratio ?? null,
        tradeValue: quote?.tradeValue ?? null,
        peak: market?.peaks?.[stock.symbol]?.value ?? null,
        fromHigh: high && quote?.price ? (quote.price / high - 1) * 100 : null,
        score: ready?.analyses[stock.symbol]?.result?.score ?? null,
        signalAt: latestSignal.get(stock.symbol)?.at,
      }
    }),
    arrangement.sort,
    arrangement.filter,
  )

  const settings = ready?.settings
  const monitor = ready?.monitor
  const analyzer = ready?.analyzer
  const working = (analyzer?.queued ?? 0) + (analyzer?.running ?? 0)
  const session = (value?: string) => READY_SESSIONS.find((item) => item.value === value)
  const rules = settings?.rules
  const conditions = rules?.enabled ? rules.conditions.filter((item) => item.enabled) : []
  const buyScope = trading.state?.symbols.buy
  const scoped = buyScope === 'ready'

  return (
    <>
      <section
        aria-label="준비된 종목 상태"
        // Tiles wrap onto more rows in a narrow panel; the 1px gaps show through as dividers.
        className="flex flex-wrap items-stretch gap-px overflow-hidden rounded-xl border border-border/70 bg-border/60"
      >
        <StatusTile
          icon={<Radar className="size-4" />}
          label="특이점 감시"
          tone={monitor?.watching ? 'ok' : 'off'}
          value={
            !settings ? (
              '—'
            ) : !settings.signals.enabled ? (
              '꺼짐'
            ) : monitor?.watching ? (
              <>
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:hidden" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
                </span>
                감시 중
              </>
            ) : stocks.length ? (
              '장 시간 외 대기'
            ) : (
              '대기'
            )
          }
          detail={
            !settings
              ? undefined
              : !settings.signals.enabled
                ? '분봉 특이점 알림을 받지 않습니다'
                : monitor?.watching
                  ? `${settings.signals.intervalSeconds}초마다 · ${stocks.length}종목 · ${clockOf(monitor.lastCheckAt, true)} 확인`
                  : stocks.length
                    ? `${session(settings.signals.session)?.label} ${session(settings.signals.session)?.hint}`
                    : '준비된 종목을 등록하면 시작합니다'
          }
        />
        <StatusTile
          icon={
            working ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Sparkles className="size-4" />
            )
          }
          label="AI 분석"
          tone={analyzer?.status === 'error' ? 'warn' : settings?.ai.enabled ? 'ok' : 'off'}
          value={
            !settings
              ? '—'
              : settings.ai.enabled
                ? `${settings.ai.intervalMinutes}분마다`
                : '주기 분석 꺼짐'
          }
          detail={
            analyzer?.status === 'error'
              ? analyzer.error
              : working
                ? `분석 중 ${analyzer?.running ?? 0} · 대기 ${analyzer?.queued ?? 0}`
                : settings?.ai.enabled
                  ? monitor?.nextAnalysisAt
                    ? `다음 ${clockOf(monitor.nextAnalysisAt)} · ${session(settings.ai.session)?.label}`
                    : '에이전트 준비 중'
                  : '종목별로 직접 실행할 수 있습니다'
          }
        />
        <StatusTile
          icon={scoped ? <ShieldCheck className="size-4" /> : <ShieldAlert className="size-4" />}
          label="매수 가능 종목"
          tone={scoped ? 'ok' : 'warn'}
          value={buyScope ? SYMBOL_SCOPE_LABELS[buyScope] : '—'}
          detail={
            scoped
              ? '목록에 없는 종목의 매수 주문은 거절합니다'
              : buyScope
                ? '준비된 종목 밖 종목도 매수할 수 있습니다'
                : undefined
          }
          action={
            buyScope && !scoped ? (
              <button
                type="button"
                className="mt-1 text-[11px] font-medium text-[#3478f6] underline-offset-2 hover:underline"
                onClick={() => setConfirmScope(true)}
              >
                준비된 종목만 매수하도록 변경
              </button>
            ) : undefined
          }
        />
        <div className="flex flex-1 items-center justify-end gap-1 bg-background px-3 py-2">
          {working ? (
            <Button size="sm" variant="outline" onClick={() => void onCommand({ type: 'cancel' })}>
              <X />
              분석 취소
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={!stocks.length}
              title="준비된 종목을 모두 지금 분석합니다"
              onClick={() => void onCommand({ type: 'analyze' })}
            >
              <Sparkles />
              전체 분석
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="준비된 종목 설정"
            title="등록 조건 · 특이점 감지 · AI 분석 설정"
            onClick={onSettings}
          >
            <Settings2 className="size-4" />
          </Button>
        </div>
      </section>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="shrink-0">
          등록 조건
          {conditions.length > 1
            ? rules?.match === 'any'
              ? ' · 하나 이상 충족'
              : ' · 모두 충족'
            : ''}
          {conditions.length > 0 && rules?.mode === 'warn' ? ' · 미충족 시 경고' : ''}
        </span>
        {conditions.length ? (
          conditions.map((condition) => (
            <span
              key={condition.id}
              className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground/80"
            >
              {describeCondition(condition)}
            </span>
          ))
        ) : (
          <span>없음 — 어떤 종목이든 등록할 수 있습니다</span>
        )}
        <button
          type="button"
          className="ml-0.5 text-[11px] underline-offset-2 hover:text-foreground hover:underline"
          onClick={onSettings}
        >
          조건 설정
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="min-w-56 flex-1">{search}</div>
        {controls(READY_SORTS, READY_FILTERS, arrangement, onArrange)}
      </div>

      <table
        aria-label="준비된 종목 목록"
        className="mt-3 w-full border-collapse text-left text-xs tabular-nums"
      >
        <thead className="text-[10px] whitespace-nowrap text-muted-foreground">
          <tr className="border-b">
            <th className="py-2.5 font-normal">종목</th>
            <th className="px-2 text-right font-normal">현재가</th>
            <th className="hidden px-2 text-right font-normal @xl:table-cell">거래대금</th>
            <th className="hidden px-2 text-right font-normal @2xl:table-cell">
              <abbr
                title="오늘 3분 구간 중 가장 큰 거래대금(1분봉으로 추정)"
                className="no-underline"
              >
                3분 최고
              </abbr>
            </th>
            <th className="px-2 font-normal">AI 판단</th>
            <th className="pl-2 text-right font-normal">
              <span className="sr-only">분류 · 자세히</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const stock = bySymbol.get(row.symbol)
            if (!stock) return null
            const quote = quotes[row.symbol]
            const peak = market?.peaks?.[row.symbol]
            const analysis = ready?.analyses[row.symbol]
            const signal = latestSignal.get(row.symbol)
            const busy = analysis?.status === 'queued' || analysis?.status === 'running'
            return (
              <tr key={row.symbol} className="border-b border-border/50 align-top">
                <td className="py-2.5 whitespace-nowrap">
                  <button
                    type="button"
                    className="text-left hover:underline"
                    onClick={() => onSelect(stock)}
                  >
                    <span className="font-medium">{stock.name}</span>
                    <span className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                      {stock.symbol}
                      {stock.comment.trim() && (
                        <StickyNote aria-label="코멘트 있음" className="size-3" />
                      )}
                    </span>
                  </button>
                  {signal && <SignalChip signal={signal} className="mt-1 flex w-fit" />}
                </td>
                <td className="px-2 py-2.5 whitespace-nowrap">
                  <span className="block text-right">
                    <span>{quote?.price == null ? '—' : brokerNumber(quote.price)}</span>
                    <span className={`mt-1 block text-[10px] ${trendClass(quote?.ratio)}`}>
                      {quote?.ratio == null
                        ? ''
                        : `${quote.ratio > 0 ? '+' : ''}${quote.ratio.toFixed(2)}%`}
                    </span>
                  </span>
                </td>
                <td className="hidden px-2 py-2.5 text-right whitespace-nowrap @xl:table-cell">
                  {shortWon(row.tradeValue)}
                </td>
                <td
                  className="hidden px-2 py-2.5 text-right whitespace-nowrap @2xl:table-cell"
                  title={peak ? '1분봉 거래량 × 평균가로 추정한 3분 거래대금' : undefined}
                >
                  {peak ? shortWon(peak.value) : '—'}
                  <span className="mt-1 block text-[10px] text-muted-foreground">
                    {peak ? `${barClock(peak.time)}~` : ''}
                  </span>
                </td>
                <td className="max-w-0 min-w-24 px-2 py-2.5 @lg:min-w-36">
                  <button
                    type="button"
                    className="block w-full text-left"
                    title="AI 분석 자세히"
                    onClick={() => onDetail(stock.symbol)}
                  >
                    <span className="flex items-center gap-1.5">
                      {analysis?.result ? (
                        <StanceChip analysis={analysis} />
                      ) : (
                        !busy && <span className="text-muted-foreground">—</span>
                      )}
                      {busy && (
                        <LoaderCircle
                          aria-label="분석 중"
                          className="size-3 animate-spin text-muted-foreground"
                        />
                      )}
                      {analysis?.status === 'error' && (
                        <span className="text-[10px] text-destructive">실패</span>
                      )}
                      {analysis?.finishedAt && (
                        <span className="hidden text-[10px] text-muted-foreground @lg:inline">
                          {clockOf(analysis.finishedAt)}
                        </span>
                      )}
                    </span>
                    {analysis?.result && (
                      <span className="mt-1 hidden truncate text-[10px] font-normal text-muted-foreground @lg:block">
                        {analysis.result.headline}
                      </span>
                    )}
                  </button>
                </td>
                <td className="py-2 pl-2 text-right whitespace-nowrap">
                  <span className="inline-flex items-center gap-1">
                    {/* In a narrow panel moving down is in the details dialog. */}
                    <span className="hidden @md:inline-flex">
                      <TierToggle
                        name={stock.name}
                        tier="ready"
                        busy={moving === stock.symbol}
                        onChange={(tier) => onPlace(stock, tier)}
                      />
                    </span>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`${stock.name} 자세히`}
                      title="자세히 · AI 분석 · 코멘트"
                      onClick={() => onDetail(stock.symbol)}
                    >
                      <Ellipsis className="size-4" />
                    </Button>
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!stocks.length ? (
        <div className="mx-auto max-w-md py-12 text-center">
          <p className="text-sm font-medium">아직 준비된 종목이 없습니다</p>
          <p className="mt-2 text-xs leading-6 break-keep text-muted-foreground">
            매매할 종목만 여기에 올립니다. 위에서 검색해 바로 추가하거나, 관찰종목·후보군에서{' '}
            <span className="rounded bg-primary px-1 py-0.5 text-[10px] font-medium text-primary-foreground">
              준비
            </span>
            를 눌러 올리세요. 올라온 종목은 분봉 특이점을 감시하고 AI가 주기적으로 분석합니다.
          </p>
        </div>
      ) : (
        !rows.length && (
          <p className="py-10 text-center text-xs text-muted-foreground">
            필터에 맞는 종목이 없습니다.
          </p>
        )
      )}

      {signals.length > 0 && (
        <section aria-label="오늘의 특이점" className="mt-6">
          <div className="mb-1.5 flex items-center gap-2">
            <h2 className="text-xs font-medium">오늘의 특이점</h2>
            <span className="text-[10px] text-muted-foreground tabular-nums">{signals.length}</span>
            <button
              type="button"
              className="ml-auto text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => void onCommand({ type: 'clear-signals' })}
            >
              기록 지우기
            </button>
          </div>
          <ul className="divide-y divide-border/50 rounded-xl border border-border/70 text-xs">
            {signals.slice(0, 40).map((signal) => (
              <li key={signal.id}>
                <button
                  type="button"
                  className="flex w-full items-baseline gap-2.5 px-3.5 py-2 text-left hover:bg-muted/50"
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
        </section>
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
