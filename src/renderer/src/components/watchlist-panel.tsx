import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Ellipsis, Pause, Play, Plus, RefreshCw, Search, StickyNote, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { MinutePeak, WatchDailyStats } from '../../../shared/market-context'
import type { ReadyCheck, ReadyRules } from '../../../shared/ready'
import type { StockQuote } from '../../../shared/stock-cache'
import {
  koreaDay,
  WATCH_TIER_LABELS,
  type WatchCandidate,
  type WatchStock,
  type WatchTier,
} from '../../../shared/watchlist'
import { brokerNumber, receivedTime, record, trendClass } from '../lib/market-format'
import { useWatchMarket } from '../lib/use-market-context'
import { useQuotes } from '../lib/use-quotes'
import { useReady } from '../lib/use-ready'
import { useWatchlist } from '../lib/use-watchlist'
import {
  arrangeRows,
  CANDIDATE_FILTERS,
  CANDIDATE_SORTS,
  peakRange,
  READY_FILTERS,
  READY_SORTS,
  readArrangement,
  shortWon,
  WATCH_FILTERS,
  WATCH_SORTS,
  type WatchFilter,
  type WatchRow,
  type WatchSort,
} from '../lib/watch-sort'
import { GlobalMarketPanel } from './global-market-panel'
import { checkLines, EligibilityMark, TierToggle } from './ready-marks'
import { ReadyTab } from './ready-tab'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'
import { MarketNoteDialog, WatchStockDialog } from './watch-stock-dialog'

type StockRef = Pick<WatchStock, 'symbol' | 'name'>
type PanelTab = 'ready' | 'watch' | 'candidates' | 'global'
const TABS: PanelTab[] = ['ready', 'watch', 'candidates', 'global']

/** What an opened alert asks the panel to show. */
export interface WatchFocus {
  tab: PanelTab
  /** Open this stock's details. */
  symbol?: string
}

function clock(value?: string) {
  return value
    ? new Date(value).toLocaleTimeString('ko-KR', {
        timeZone: 'Asia/Seoul',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—'
}
function dayLabel(day: string) {
  return `${day.slice(4, 6)}.${day.slice(6, 8)}`
}

function QuoteCell({ quote }: { quote?: StockQuote }) {
  return (
    <span className="block text-right tabular-nums">
      <span>{quote?.price == null ? '—' : brokerNumber(quote.price)}</span>
      <span className={`mt-1 block text-[10px] ${trendClass(quote?.ratio)}`}>
        {quote?.ratio == null ? '' : `${quote.ratio > 0 ? '+' : ''}${quote.ratio.toFixed(2)}%`}
      </span>
    </span>
  )
}

function StockSearch({
  tier,
  existing,
  onAdd,
}: {
  /** The list a picked stock goes to. */
  tier: WatchTier
  /** Where each listed stock already is. */
  existing: Map<string, WatchTier>
  onAdd: (stock: StockRef) => Promise<boolean>
}) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<StockRef[]>([])
  const [loading, setLoading] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const term = query.trim()
  useEffect(() => {
    if (!term) {
      setMatches([])
      setLoading(false)
      return
    }
    let active = true
    setLoading(true)
    const timer = setTimeout(() => {
      void (async () => {
        const lower = term.toLowerCase()
        const cache = await window.desktop.getStockCache().catch(() => undefined)
        let found: StockRef[] = (cache?.symbols ?? [])
          .filter(
            (item) =>
              item.name.toLowerCase().includes(lower) || item.code.includes(term.toUpperCase()),
          )
          .slice(0, 12)
          .map((item) => ({ symbol: item.code, name: item.name }))
        if (!cache?.symbols.length) {
          const result = await window.desktop
            .queryBroker({ type: 'symbols-search', query: term, limit: 12 })
            .catch(() => undefined)
          const rows = record(result?.data).matches
          found = (Array.isArray(rows) ? rows.map(record) : []).map((item) => ({
            symbol: String(item.code),
            name: String(item.name),
          }))
        }
        if (active) {
          setMatches(found)
          setLoading(false)
        }
      })()
    }, 200)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [term])
  useEffect(() => {
    if (!term) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setQuery('')
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [term])
  // A watch-list stock found from the ready tab can be moved up from here.
  const taken = (symbol: string) => {
    const current = existing.get(symbol)
    return current === tier || (current === 'ready' && tier === 'watch')
  }
  async function add(stock: StockRef) {
    if (taken(stock.symbol)) return
    if (await onAdd(stock)) setQuery('')
  }
  const listName = WATCH_TIER_LABELS[tier]
  return (
    <div ref={root} className="relative">
      <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
      <Input
        aria-label={`${listName} 추가 검색`}
        placeholder={`종목명 또는 코드로 ${listName}에 추가`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setQuery('')
          if (event.key === 'Enter' && matches[0]) {
            event.preventDefault()
            void add(matches[0])
          }
        }}
        className="h-9 pl-8 text-xs md:text-xs"
      />
      {term && (
        <div className="absolute top-full right-0 left-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg">
          {matches.map((item) => (
            <button
              type="button"
              key={item.symbol}
              disabled={taken(item.symbol)}
              onClick={() => void add(item)}
              className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-muted disabled:opacity-50"
            >
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{item.symbol}</span>
              {taken(item.symbol) ? (
                <span className="text-[10px] text-muted-foreground">
                  {existing.get(item.symbol) === 'ready' ? '준비된 종목' : '관찰종목'}
                </span>
              ) : existing.has(item.symbol) ? (
                <span className="text-[10px] text-muted-foreground">관찰종목 → 준비로 올리기</span>
              ) : (
                <Plus className="size-3.5" />
              )}
            </button>
          ))}
          {!matches.length && (
            <p role="status" className="px-3 py-3 text-xs text-muted-foreground">
              {loading ? '검색 중…' : '일치하는 종목이 없습니다.'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** Sort and filter of one list, kept across launches. */
function useArrangement(
  key: string,
  sorts: { value: WatchSort }[],
  filters: { value: WatchFilter }[],
) {
  const [value, setValue] = useState(() => {
    try {
      return readArrangement(localStorage.getItem(key), sorts, filters)
    } catch {
      return readArrangement(null, sorts, filters)
    }
  })
  const update = (next: Partial<typeof value>) =>
    setValue((current) => {
      const merged = { ...current, ...next }
      try {
        localStorage.setItem(key, JSON.stringify(merged))
      } catch {
        // Not saved; the choice still applies now.
      }
      return merged
    })
  return [value, update] as const
}

function ArrangeControls({
  label,
  sorts,
  filters,
  value,
  onChange,
}: {
  label: string
  sorts: { value: WatchSort; label: string }[]
  filters: { value: WatchFilter; label: string }[]
  value: { sort: WatchSort; filter: WatchFilter }
  onChange: (next: Partial<{ sort: WatchSort; filter: WatchFilter }>) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <NativeSelect
        size="sm"
        aria-label={`${label} 정렬`}
        value={value.sort}
        onChange={(event) => onChange({ sort: event.target.value as WatchSort })}
      >
        {sorts.map((item) => (
          <NativeSelectOption key={item.value} value={item.value}>
            {item.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <NativeSelect
        size="sm"
        aria-label={`${label} 필터`}
        value={value.filter}
        onChange={(event) => onChange({ filter: event.target.value as WatchFilter })}
      >
        {filters.map((item) => (
          <NativeSelectOption key={item.value} value={item.value}>
            {item.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  )
}

function PeakCell({ peak }: { peak?: MinutePeak }) {
  return (
    <span
      className="block text-right tabular-nums"
      title={peak ? '1분봉 거래량 × 평균가로 추정한 3분 거래대금' : undefined}
    >
      <span>{peak ? shortWon(peak.value) : '—'}</span>
      <span className="mt-1 block text-[10px] text-muted-foreground">
        {peak ? peakRange(peak.time, peak.size) : ''}
      </span>
    </span>
  )
}

function fromHigh(stats: WatchDailyStats | undefined, price: number | null | undefined) {
  const high = stats?.state === 'ready' ? stats.allTimeHigh?.price : undefined
  return high && price ? (price / high - 1) * 100 : null
}

export function WatchlistPanel({
  focus,
  onFocused,
  onSelect,
  onPrinciples,
  onReadySettings,
}: {
  /** Shows a tab, and optionally a stock's details, once. */
  focus?: WatchFocus
  onFocused?: () => void
  onSelect: (stock: StockRef) => void
  onPrinciples: () => void
  onReadySettings: () => void
}) {
  const { state, error, setError, command, run } = useWatchlist()
  const ready = useReady()
  const stocks = state?.stocks ?? []
  const candidates = state?.candidates ?? []
  const readyStocks = stocks.filter((stock) => stock.tier === 'ready')
  const watchStocks = stocks.filter((stock) => stock.tier === 'watch')
  const tiers = new Map(stocks.map((item) => [item.symbol, item.tier]))
  const quotes = useQuotes([...stocks, ...candidates].map((item) => item.symbol))
  const market = useWatchMarket()
  const rules = ready.state?.settings.rules
  const checks = ready.state?.checks ?? {}
  const [tab, setTab] = useState<PanelTab>(() => {
    try {
      const saved = localStorage.getItem('ats:watch-tab') as PanelTab | null
      return saved && TABS.includes(saved) ? saved : 'ready'
    } catch {
      return 'ready'
    }
  })
  const showTab = (next: PanelTab) => {
    setTab(next)
    try {
      localStorage.setItem('ats:watch-tab', next)
    } catch {
      // Not saved; the tab still opens now.
    }
  }
  const [readyOrder, setReadyOrder] = useArrangement(
    'ats:watch-arrange:ready',
    READY_SORTS,
    READY_FILTERS,
  )
  const [watchOrder, setWatchOrder] = useArrangement(
    'ats:watch-arrange:watch',
    WATCH_SORTS,
    WATCH_FILTERS,
  )
  const [candidateOrder, setCandidateOrder] = useArrangement(
    'ats:watch-arrange:candidates',
    CANDIDATE_SORTS,
    CANDIDATE_FILTERS,
  )
  const [detail, setDetail] = useState<string>()
  const [noteOpen, setNoteOpen] = useState(false)
  const [moving, setMoving] = useState<string>()
  /** A stock that fails the rules while they only warn: registered after a confirmation. */
  const [forcing, setForcing] = useState<{ stock: StockRef; check: ReadyCheck }>()
  const [resetting, setResetting] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!focus) return
    setTab(focus.tab)
    if (focus.symbol) setDetail(focus.symbol)
    onFocused?.()
  }, [focus, onFocused])

  /** Puts a stock on a list, adding it when it is on neither. */
  async function place(stock: StockRef, tier: WatchTier, force = false) {
    if (moving) return false
    setMoving(stock.symbol)
    setError(undefined)
    try {
      if (tier === 'ready' && !force && rules?.enabled && rules.mode === 'warn') {
        const check = await window.desktop.checkReady(stock.symbol).catch(() => undefined)
        if (check && !check.passed) {
          setForcing({ stock, check })
          return false
        }
      }
      const failure = await run(
        tiers.has(stock.symbol)
          ? { type: 'move', symbol: stock.symbol, tier, force }
          : { type: 'add', symbol: stock.symbol, name: stock.name, tier, force },
      )
      if (failure) setError(failure)
      return !failure
    } finally {
      setMoving(undefined)
    }
  }

  const row = (symbol: string, name: string): WatchRow => {
    const quote = quotes[symbol]
    return {
      symbol,
      name,
      ratio: quote?.ratio ?? null,
      tradeValue: quote?.tradeValue ?? null,
      peak: market?.peaks?.[symbol]?.value ?? null,
      fromHigh: fromHigh(market?.stats[symbol], quote?.price),
      picked: tiers.has(symbol),
    }
  }
  const watchRows = arrangeRows(
    watchStocks.map((stock) => ({ ...row(stock.symbol, stock.name), addedAt: stock.addedAt })),
    watchOrder.sort,
    watchOrder.filter,
  )
  const candidateRows = arrangeRows(
    candidates.map((item) => ({
      ...row(item.symbol, item.name),
      rank: item.rank,
      bestRank: item.bestRank,
      hits: item.hits,
      firstSeenAt: item.firstSeenAt,
      lastSeenAt: item.lastSeenAt,
    })),
    candidateOrder.sort,
    candidateOrder.filter,
  )
  const bySymbol = new Map(stocks.map((stock) => [stock.symbol, stock]))
  const candidateBySymbol = new Map(candidates.map((item) => [item.symbol, item]))
  const opened = detail ? bySymbol.get(detail) : undefined
  const note = state?.marketNote.text.trim() ?? ''
  const today = koreaDay()
  const shown = error || ready.error || state?.error
  const controls = (
    label: string,
    sorts: { value: WatchSort; label: string }[],
    filters: { value: WatchFilter; label: string }[],
    value: { sort: WatchSort; filter: WatchFilter },
    onChange: (next: Partial<{ sort: WatchSort; filter: WatchFilter }>) => void,
  ) => (
    <ArrangeControls
      label={label}
      sorts={sorts}
      filters={filters}
      value={value}
      onChange={onChange}
    />
  )
  return (
    <main className="flex min-h-0 flex-1 flex-col" aria-label="관심종목">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-5">
        <div>
          <h1 className="text-lg font-semibold">관심종목</h1>
          <p className="mt-1.5 text-xs break-keep text-muted-foreground">
            후보군에서 관찰종목으로, 관찰종목에서 준비된 종목으로 추려 갑니다. 매매는 준비된
            종목에서만 합니다.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={() => setNoteOpen(true)}>
            시장 메모
            {state && !note && (
              <span className="ml-1 text-[10px] text-muted-foreground">미작성</span>
            )}
          </Button>
          <Button size="sm" variant="outline" onClick={onPrinciples}>
            매매원칙
            {state && !state.principles.text.trim() && (
              <span className="ml-1 text-[10px] text-muted-foreground">미작성</span>
            )}
          </Button>
        </div>
      </header>
      {shown && (
        <div
          role="alert"
          className="mx-6 mt-4 flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground"
        >
          <p className="min-w-0 flex-1">{shown}</p>
          {(error || ready.error) && (
            <button
              type="button"
              aria-label="알림 닫기"
              className="mt-0.5 shrink-0 rounded hover:text-foreground"
              onClick={() => {
                setError(undefined)
                ready.setError(undefined)
              }}
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}
      {!state ? (
        <p className="py-14 text-center text-sm text-muted-foreground">관심종목을 불러오는 중…</p>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(value) => showTab(value as PanelTab)}
          className="min-h-0 flex-1 gap-0"
        >
          <div className="border-b px-6 pt-3">
            <TabsList variant="line">
              <TabsTrigger value="ready" className="px-2 text-[13px]">
                준비된 종목{' '}
                <span className="text-xs text-muted-foreground">{readyStocks.length}</span>
              </TabsTrigger>
              <TabsTrigger value="watch" className="px-2 text-[13px]">
                관찰종목 <span className="text-xs text-muted-foreground">{watchStocks.length}</span>
              </TabsTrigger>
              <TabsTrigger value="candidates" className="px-2 text-[13px]">
                후보군 <span className="text-xs text-muted-foreground">{candidates.length}</span>
              </TabsTrigger>
              <TabsTrigger value="global" className="px-2 text-[13px]">
                세계 시장
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="ready" className="@container min-h-0 overflow-y-auto px-6 py-4">
            <ReadyTab
              stocks={readyStocks}
              ready={ready.state}
              quotes={quotes}
              market={market}
              moving={moving}
              arrangement={readyOrder}
              onArrange={setReadyOrder}
              controls={(sorts, filters, value, onChange) =>
                controls('준비된 종목', sorts, filters, value, onChange)
              }
              search={
                <StockSearch
                  tier="ready"
                  existing={tiers}
                  onAdd={(stock) => place(stock, 'ready')}
                />
              }
              onPlace={(stock, tier) => void place(stock, tier)}
              onSelect={onSelect}
              onDetail={setDetail}
              onSettings={onReadySettings}
              onCommand={ready.command}
            />
            {readyStocks.length > 0 && (
              <p className="mt-6 flex items-center gap-2 text-[10px] leading-5 break-keep text-muted-foreground">
                <span className="min-w-0 flex-1">
                  특이점은 앱 실행 중 네이버 1분봉(KRX+NXT 합성)으로 확인하며 실제 체결보다 조금
                  늦을 수 있습니다. 알림 경로는 설정 › 알림에서 정합니다.
                </span>
                <button
                  type="button"
                  className="shrink-0 underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => setResetting(true)}
                >
                  모두 관찰종목으로 내리기
                </button>
              </p>
            )}
          </TabsContent>
          <TabsContent value="watch" className="@container min-h-0 overflow-y-auto px-6 py-4">
            {note && (
              <button
                type="button"
                onClick={() => setNoteOpen(true)}
                className="mb-3 flex w-full items-center gap-2 rounded-lg bg-muted/45 px-3 py-2 text-left text-xs hover:bg-muted"
                title="시장 메모 열기"
              >
                <span className="shrink-0 text-[11px] text-muted-foreground">시장 메모</span>
                <span className="min-w-0 flex-1 truncate">{note.split('\n')[0]}</span>
              </button>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-56 flex-1">
                <StockSearch
                  tier="watch"
                  existing={tiers}
                  onAdd={(stock) => place(stock, 'watch')}
                />
              </div>
              {controls('관찰종목', WATCH_SORTS, WATCH_FILTERS, watchOrder, setWatchOrder)}
            </div>
            <table
              aria-label="관찰종목 목록"
              className="mt-3 w-full border-collapse text-left text-xs tabular-nums"
            >
              <thead className="text-[10px] whitespace-nowrap text-muted-foreground">
                <tr className="border-b">
                  <th className="py-2.5 font-normal">종목</th>
                  <th className="px-2 text-right font-normal">현재가</th>
                  <th className="hidden px-2 text-right font-normal @lg:table-cell">거래대금</th>
                  <th className="hidden px-2 text-right font-normal @2xl:table-cell">
                    <abbr
                      title="오늘 3분 구간 중 가장 큰 거래대금(1분봉으로 추정)"
                      className="no-underline"
                    >
                      3분 최고
                    </abbr>
                  </th>
                  <th className="hidden px-2 text-right font-normal @xl:table-cell">고점 대비</th>
                  <th className="pl-2 text-right font-normal">
                    <span className="sr-only">등록 조건 · 분류 · 자세히</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {watchRows.map((item) => {
                  const stock = bySymbol.get(item.symbol)
                  if (!stock) return null
                  return (
                    <tr key={item.symbol} className="border-b border-border/50 whitespace-nowrap">
                      <td className="py-2.5">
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
                      </td>
                      <td className="px-2">
                        <QuoteCell quote={quotes[item.symbol]} />
                      </td>
                      <td className="hidden px-2 text-right @lg:table-cell">
                        {shortWon(item.tradeValue)}
                      </td>
                      <td className="hidden px-2 @2xl:table-cell">
                        <PeakCell peak={market?.peaks?.[item.symbol]} />
                      </td>
                      <td
                        className={`hidden px-2 text-right @xl:table-cell ${trendClass(item.fromHigh)}`}
                      >
                        {item.fromHigh === null ? '—' : `${item.fromHigh.toFixed(1)}%`}
                      </td>
                      <td className="pl-2 text-right">
                        <span className="inline-flex items-center gap-1.5">
                          <EligibilityMark check={checks[item.symbol]} rules={rules} />
                          <TierToggle
                            name={stock.name}
                            tier="watch"
                            busy={moving === stock.symbol}
                            onChange={(tier) => void place(stock, tier)}
                          />
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`${stock.name} 자세히`}
                            title="자세히 · 코멘트"
                            onClick={() => setDetail(stock.symbol)}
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
            {!watchStocks.length ? (
              <p className="py-10 text-center text-xs leading-6 text-muted-foreground">
                지켜볼 종목을 검색해 추가하거나, 후보군에서{' '}
                <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-foreground">
                  관찰
                </span>
                을 눌러 옮겨 오세요.
              </p>
            ) : (
              !watchRows.length && (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  필터에 맞는 종목이 없습니다.
                </p>
              )
            )}
          </TabsContent>
          <TabsContent value="candidates" className="flex min-h-0 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-4">
              <p className="text-xs text-muted-foreground">
                {dayLabel(state.candidateDay)} 실시간 종목조회순위 1~5위에 한 번이라도 든 종목 ·
                30초마다 확인
              </p>
              <div className="flex items-center gap-1">
                {controls(
                  '후보군',
                  CANDIDATE_SORTS,
                  CANDIDATE_FILTERS,
                  candidateOrder,
                  setCandidateOrder,
                )}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={state.collecting ? '후보군 수집 중지' : '후보군 수집 시작'}
                  title={state.collecting ? '수집 중지' : '수집 시작'}
                  onClick={() => void command({ type: 'collect', enabled: !state.collecting })}
                >
                  {state.collecting ? <Pause className="size-4" /> : <Play className="size-4" />}
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="조회순위 새로고침"
                  title="지금 조회"
                  disabled={!state.collecting}
                  onClick={() => void command({ type: 'refresh' })}
                >
                  <RefreshCw className="size-4" />
                </Button>
              </div>
            </div>
            <div className="@container min-h-0 flex-1 overflow-auto px-6 py-2">
              <table
                aria-label="후보군 목록"
                className="w-full border-collapse text-left text-xs tabular-nums"
              >
                <thead className="text-[10px] whitespace-nowrap text-muted-foreground">
                  <tr className="border-b">
                    <th className="py-3 font-normal">종목</th>
                    <th className="px-2 font-normal">순위</th>
                    <th className="hidden px-2 text-right font-normal @2xl:table-cell">포착</th>
                    <th className="px-2 text-right font-normal">현재가</th>
                    <th className="hidden px-2 text-right font-normal @lg:table-cell">거래대금</th>
                    <th className="hidden px-2 text-right font-normal @2xl:table-cell">
                      <abbr
                        title="오늘 3분 구간 중 가장 큰 거래대금(1분봉으로 추정)"
                        className="no-underline"
                      >
                        3분 최고
                      </abbr>
                    </th>
                    <th className="pl-2 text-right font-normal">
                      <abbr
                        title="관찰: 지켜볼 종목 · 준비: 매매할 종목(등록 조건 확인)"
                        className="no-underline"
                      >
                        분류
                      </abbr>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {candidateRows.map((item) => {
                    const candidate = candidateBySymbol.get(item.symbol)
                    return candidate ? (
                      <CandidateRow
                        key={item.symbol}
                        item={candidate}
                        quote={quotes[item.symbol]}
                        peak={market?.peaks?.[item.symbol]}
                        tradeValue={item.tradeValue}
                        tier={tiers.get(item.symbol)}
                        check={checks[item.symbol]}
                        rules={rules}
                        busy={moving === item.symbol}
                        onSelect={() => onSelect(candidate)}
                        onPlace={(tier) => void place(candidate, tier)}
                      />
                    ) : null
                  })}
                </tbody>
              </table>
              {!candidates.length ? (
                <p className="py-14 text-center text-xs text-muted-foreground">
                  {state.collecting
                    ? '오늘 조회순위 1~5위에 든 종목이 여기에 쌓입니다.'
                    : '후보군 수집이 중지되어 있습니다.'}
                </p>
              ) : (
                !candidateRows.length && (
                  <p className="py-14 text-center text-xs text-muted-foreground">
                    필터에 맞는 종목이 없습니다.
                  </p>
                )
              )}
            </div>
            <footer className="border-t px-6 py-3 text-[10px] leading-5 text-muted-foreground">
              {state.rankingCheckedAt
                ? `순위 수신 ${receivedTime(state.rankingCheckedAt)}`
                : '순위 수신 대기'}
              {state.rankingSourceAt
                ? ` · 원본 ${state.rankingSourceAt.slice(8, 10)}:${state.rankingSourceAt.slice(10, 12)}:${state.rankingSourceAt.slice(12, 14)}`
                : ''}{' '}
              · {state.collecting ? '수집 중 · 앱 실행 중에만 동작' : '수집 중지'} · 날짜가 바뀌면
              새로 시작합니다. · 3분 최고 거래대금은 1분마다 분봉으로 다시 계산하는 추정치입니다.
            </footer>
          </TabsContent>
          <TabsContent value="global" className="flex min-h-0 flex-col">
            <GlobalMarketPanel />
          </TabsContent>
        </Tabs>
      )}
      {state && opened && (
        <WatchStockDialog
          stock={opened}
          quote={quotes[opened.symbol]}
          stats={market?.stats[opened.symbol]}
          minutes={market?.minutes[opened.symbol]}
          peak={market?.peaks?.[opened.symbol]}
          check={checks[opened.symbol]}
          rules={rules}
          analysis={ready.state?.analyses[opened.symbol]}
          signals={(ready.state?.signals ?? []).filter(
            (signal) => signal.symbol === opened.symbol && signal.time.startsWith(today),
          )}
          moving={moving === opened.symbol}
          open
          onOpenChange={(open) => {
            if (!open) setDetail(undefined)
          }}
          onComment={(text) => command({ type: 'comment', symbol: opened.symbol, text })}
          onSelect={() => onSelect(opened)}
          onRemove={() => void command({ type: 'remove', symbol: opened.symbol })}
          onMove={(tier) => void place(opened, tier)}
          onAnalyze={() => void ready.command({ type: 'analyze', symbol: opened.symbol })}
          onCancelAnalysis={() => void ready.command({ type: 'cancel', symbol: opened.symbol })}
        />
      )}
      {state && (
        <MarketNoteDialog
          note={state.marketNote}
          open={noteOpen}
          onOpenChange={setNoteOpen}
          onSave={(text) => command({ type: 'market-note', text })}
        />
      )}
      <AlertDialog.Root
        open={Boolean(forcing) || resetting}
        onOpenChange={(open) => {
          if (open) return
          setForcing(undefined)
          setResetting(false)
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-[60] bg-black/25 dark:bg-black/55" />
          <AlertDialog.Popup
            initialFocus={cancelRef}
            className="fixed top-1/2 left-1/2 z-[60] w-[min(460px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 text-foreground shadow-xl outline-none"
          >
            <AlertDialog.Title className="text-base font-semibold">
              {forcing
                ? `${forcing.stock.name} — 등록 조건 미충족`
                : '준비된 종목을 모두 내릴까요?'}
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-3 text-[13px] leading-6 break-keep text-muted-foreground">
              {forcing
                ? forcing.check.state === 'pending'
                  ? '일봉을 준비하는 중이라 조건을 아직 확인하지 못했습니다. 그래도 준비된 종목에 등록할까요?'
                  : '아래 조건을 충족하지 못했습니다. 그래도 준비된 종목에 등록할까요?'
                : `준비된 종목 ${readyStocks.length}개를 관찰종목으로 내립니다. 코멘트는 그대로 남고, 특이점 감시와 AI 분석 대상에서 빠집니다.`}
            </AlertDialog.Description>
            {forcing && (
              <ul className="mt-3 space-y-1 rounded-lg bg-muted/60 px-3 py-2 text-xs leading-5">
                {checkLines(forcing.check, rules)
                  .filter((line) => !line.passed)
                  .map((line) => (
                    <li key={line.id}>
                      {line.label}
                      <span className="ml-1.5 text-muted-foreground">{line.text}</span>
                    </li>
                  ))}
              </ul>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Close render={<Button ref={cancelRef} variant="outline" size="sm" />}>
                취소
              </AlertDialog.Close>
              <Button
                size="sm"
                variant={forcing ? 'default' : 'destructive'}
                onClick={() => {
                  if (forcing) void place(forcing.stock, 'ready', true)
                  else void command({ type: 'reset-ready' })
                  setForcing(undefined)
                  setResetting(false)
                }}
              >
                {forcing ? '그래도 등록' : '모두 내리기'}
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </main>
  )
}

function CandidateRow({
  item,
  quote,
  peak,
  tradeValue,
  tier,
  check,
  rules,
  busy,
  onSelect,
  onPlace,
}: {
  item: WatchCandidate
  quote?: StockQuote
  peak?: MinutePeak
  tradeValue: number | null
  tier?: WatchTier
  check?: ReadyCheck
  rules?: ReadyRules
  busy: boolean
  onSelect: () => void
  onPlace: (tier: WatchTier) => void
}) {
  return (
    <tr className="border-b border-border/50 whitespace-nowrap">
      <td className="py-3">
        <button type="button" className="text-left hover:underline" onClick={onSelect}>
          <span className="font-medium">{item.name}</span>
          <span className="mt-1 block text-[10px] text-muted-foreground">{item.symbol}</span>
        </button>
      </td>
      <td className="px-2">
        {item.rank ? (
          <span className="font-medium">{item.rank}위</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
        <span className="mt-1 block text-[10px] text-muted-foreground">최고 {item.bestRank}위</span>
      </td>
      <td className="hidden px-2 text-right @2xl:table-cell">
        {item.hits}회
        <span className="mt-1 block text-[10px] text-muted-foreground">
          {clock(item.firstSeenAt)}~{clock(item.lastSeenAt)}
        </span>
      </td>
      <td className="px-2">
        <QuoteCell quote={quote} />
      </td>
      <td className="hidden px-2 text-right @lg:table-cell">{shortWon(tradeValue)}</td>
      <td className="hidden px-2 @2xl:table-cell">
        <PeakCell peak={peak} />
      </td>
      <td className="pl-2 text-right">
        <span className="inline-flex items-center gap-1.5">
          <EligibilityMark check={check} rules={rules} />
          <TierToggle name={item.name} tier={tier} busy={busy} onChange={onPlace} />
        </span>
      </td>
    </tr>
  )
}
