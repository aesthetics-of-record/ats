import {
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  LoaderCircle,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Star,
  X,
} from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AGENTS } from '../../../shared/agents'
import type {
  NewsAnalysis,
  NewsMessage,
  NewsResult,
  NewsRole,
  NewsState,
  NewsTheme,
  QuoteSnap,
} from '../../../shared/news'
import type { StockQuote } from '../../../shared/stock-cache'
import { brokerNumber, trendClass } from '../lib/market-format'
import { useNews } from '../lib/use-news'
import { useQuotes } from '../lib/use-quotes'
import { useWatchlist } from '../lib/use-watchlist'
import { cn } from '../lib/utils'
import { shortWon } from '../lib/watch-sort'
import { usePreview } from './preview-context'
import { useStockMatcher } from './stock-mentions'
import { Button } from './ui/button'
import { Input } from './ui/input'

type StockRef = { symbol: string; name: string }
type Sort = 'ratio' | 'value' | 'relevance'
type Filter = 'all' | 'analyzed' | 'strong'

const SORTS: { value: Sort; label: string }[] = [
  { value: 'ratio', label: '등락률' },
  { value: 'value', label: '거래대금' },
  { value: 'relevance', label: '연관도' },
]
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'analyzed', label: '분석' },
  { value: 'strong', label: '강도 60+' },
]
const WIDE = 820
const THEME_ROWS = 8

function stored<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key) as T | null
    return value && choices.includes(value) ? value : fallback
  } catch {
    return fallback
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* The choice still applies now. */
  }
}

const kst = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false, ...options })
const clock = (iso: string, seconds = false) =>
  kst(iso, { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })
const dayKey = (iso: string) => kst(iso, { year: 'numeric', month: '2-digit', day: '2-digit' })
const dayLabel = (iso: string) => kst(iso, { month: 'long', day: 'numeric', weekday: 'short' })

/** Message text without the bare article URL lines (shown separately as the source). */
function body(message: NewsMessage) {
  return message.text
    .split('\n')
    .filter((line) => !/^\s*https?:\/\/\S+\s*$/.test(line))
    .join('\n')
    .trim()
}
function source(message: NewsMessage) {
  if (message.preview?.site) return message.preview.site
  try {
    return message.links[0] ? new URL(message.links[0]).hostname.replace(/^www\./, '') : undefined
  } catch {
    return undefined
  }
}
const ratioText = (value: number | null | undefined) =>
  value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`

function live(code: string, quotes: Record<string, StockQuote>, at?: QuoteSnap): QuoteSnap {
  const quote = quotes[code]
  return quote
    ? { price: quote.price, ratio: quote.ratio, tradeValue: quote.tradeValue }
    : (at ?? { price: null, ratio: null, tradeValue: null })
}

function strengthTone(value: number) {
  return value >= 80
    ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300'
    : value >= 60
      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
      : value >= 40
        ? 'bg-yellow-500/12 text-yellow-700 dark:text-yellow-300'
        : 'bg-muted text-muted-foreground'
}
function strengthLabel(value: number) {
  return value >= 90
    ? '시장 주도급'
    : value >= 70
      ? '급등 재료'
      : value >= 50
        ? '의미 있는 재료'
        : value >= 30
          ? '제한적'
          : '영향 미미'
}
function trendLabel(value: number) {
  return value >= 70 ? '주도 테마' : value >= 50 ? '확산 가능' : value >= 30 ? '단발성' : '비주류'
}
const sentimentTone = {
  호재: 'text-red-600 dark:text-red-400',
  악재: 'text-blue-600 dark:text-blue-400',
  중립: 'text-muted-foreground',
} as const
const roleTone: Record<NewsRole, string> = {
  직접: 'bg-foreground text-background',
  수혜: 'bg-red-500/12 text-red-700 dark:text-red-300',
  테마: 'bg-muted text-foreground/80',
  피해: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
  언급: 'border border-border text-muted-foreground',
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    setWidth(element.getBoundingClientRect().width)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

function useElapsed(since?: string) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!since) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  return since ? Math.max(0, Math.round((now - Date.parse(since)) / 1000)) : 0
}

export function NewsPanel({
  focus,
  onFocused,
  onSelectStock,
  onSettings,
}: {
  /** Post to show, from a clicked notification. */
  focus?: number
  onFocused?: () => void
  onSelectStock: (stock: StockRef) => void
  onSettings: () => void
}) {
  const news = useNews()
  const { state, messages } = news
  const [selectedId, setSelectedId] = useState<number>()
  const [follow, setFollow] = useState(
    () => stored('ats:news-follow', ['on', 'off'], 'on') === 'on',
  )
  const [filter, setFilter] = useState<Filter>(() =>
    stored('ats:news-filter', ['all', 'analyzed', 'strong'], 'all'),
  )
  const [query, setQuery] = useState('')
  const [detailOpen, setDetailOpen] = useState(false)
  const [container, width] = useWidth()
  const wide = width >= WIDE
  const newest = messages.at(-1)?.id

  useEffect(() => {
    if (newest === undefined) return
    if (follow || selectedId === undefined || !messages.some((item) => item.id === selectedId))
      setSelectedId(newest)
  }, [newest, follow, selectedId, messages])

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a focus request or the messages arrive.
  useEffect(() => {
    if (focus === undefined || !state) return
    if (messages.some((item) => item.id === focus)) {
      select(focus)
      requestAnimationFrame(() =>
        container.current
          ?.querySelector(`[data-news-id="${focus}"]`)
          ?.scrollIntoView({ block: 'nearest' }),
      )
    }
    onFocused?.()
  }, [focus, state])

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    return messages.filter((message) => {
      const result = message.analysis?.result
      if (filter === 'analyzed' && !result) return false
      if (filter === 'strong' && (result?.strength ?? 0) < 60) return false
      if (!term) return true
      return `${message.text} ${result?.headline ?? ''} ${result?.stocks.map((item) => item.name).join(' ') ?? ''} ${result?.themes.map((item) => item.name).join(' ') ?? ''}`
        .toLowerCase()
        .includes(term)
    })
  }, [messages, filter, query])

  const feedCodes = useMemo(
    () =>
      visible.flatMap((message) => topStocks(message.analysis?.result).map((stock) => stock.code)),
    [visible],
  )
  const feedQuotes = useQuotes(feedCodes)
  const selected = messages.find((item) => item.id === selectedId)
  const queuePosition = (id: number) => {
    const queued = messages
      .filter((item) => item.analysis?.status === 'queued')
      .map((item) => item.id)
      .sort((a, b) => b - a)
    return queued.indexOf(id) + 1
  }

  function select(id: number) {
    setSelectedId(id)
    const following = id === newest
    setFollow(following)
    remember('ats:news-follow', following ? 'on' : 'off')
    setDetailOpen(true)
  }

  const showFeed = wide || !detailOpen
  const showDetail = wide || detailOpen

  return (
    <main className="flex min-h-0 flex-1 flex-col" aria-label="급등일보">
      <NewsHeader
        state={state}
        onSettings={onSettings}
        onRefresh={() => void news.command({ type: 'refresh' })}
      />
      {(news.error || state?.analyzer.status === 'error') && (
        <div
          role="alert"
          className="flex items-start gap-3 border-b border-destructive/15 bg-destructive/5 px-5 py-2.5 text-xs leading-5 text-destructive"
        >
          <p className="min-w-0 flex-1 whitespace-pre-wrap">
            {news.error || `AI 분석 에이전트: ${state?.analyzer.error ?? '연결 오류'}`}
          </p>
          {news.error ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="오류 닫기"
              onClick={() => news.setError(undefined)}
            >
              <X />
            </Button>
          ) : (
            <Button variant="ghost" size="xs" onClick={onSettings}>
              설정
            </Button>
          )}
        </div>
      )}
      <div ref={container} className="flex min-h-0 flex-1">
        {showFeed && (
          <section
            aria-label="급등일보 메시지"
            className={cn(
              'flex min-h-0 flex-col',
              wide ? 'w-[400px] shrink-0 border-r' : 'min-w-0 flex-1',
            )}
          >
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <fieldset className="flex shrink-0 rounded-lg bg-muted p-0.5">
                <legend className="sr-only">메시지 필터</legend>
                {FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={filter === item.value}
                    onClick={() => {
                      setFilter(item.value)
                      remember('ats:news-filter', item.value)
                    }}
                    className={cn(
                      'rounded-md px-2 py-1 text-[11px] transition-colors',
                      filter === item.value
                        ? 'bg-background font-medium shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </fieldset>
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-2 left-2 size-3.5 text-muted-foreground" />
                <Input
                  aria-label="메시지 검색"
                  placeholder="종목·테마·내용 검색"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setQuery('')
                  }}
                  className="h-7.5 pl-7 text-xs md:text-xs"
                />
              </div>
            </div>
            <Feed
              messages={visible}
              total={messages.length}
              state={state}
              selectedId={selectedId}
              quotes={feedQuotes}
              hasOlder={news.hasOlder && !query && filter === 'all'}
              loadingOlder={news.loadingOlder}
              onOlder={() => void news.loadOlder()}
              onSelect={select}
              onEnable={() => void news.command({ type: 'settings', settings: { enabled: true } })}
            />
            {!follow && newest !== undefined && (
              <button
                type="button"
                onClick={() => select(newest)}
                className="flex items-center justify-center gap-1.5 border-t bg-muted/40 py-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Radio className="size-3" />
                최신 메시지 따라가기
              </button>
            )}
          </section>
        )}
        {showDetail && (
          <section aria-label="뉴스 분석" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            {!wide && (
              <div className="sticky top-0 z-10 border-b bg-background/95 px-3 py-1.5 backdrop-blur">
                <Button variant="ghost" size="sm" onClick={() => setDetailOpen(false)}>
                  <ArrowLeft />
                  메시지 목록
                </Button>
              </div>
            )}
            {selected ? (
              <NewsDetail
                key={`${selected.channel}/${selected.id}`}
                message={selected}
                queuePosition={queuePosition(selected.id)}
                onCommand={(command) => void news.command(command)}
                onSelectStock={onSelectStock}
              />
            ) : (
              <p className="px-6 py-16 text-center text-sm text-muted-foreground">
                메시지를 선택하면 AI 분석과 관련 종목을 볼 수 있습니다.
              </p>
            )}
          </section>
        )}
      </div>
    </main>
  )
}

function NewsHeader({
  state,
  onSettings,
  onRefresh,
}: {
  state?: NewsState
  onSettings: () => void
  onRefresh: () => void
}) {
  const feed = state?.feed
  const analyzer = state?.analyzer
  const settings = state?.settings
  const model = settings && state?.models[settings.agentId]?.options
  const modelName = (category: 'model' | 'thought_level') => {
    const option = model?.find((item) => item.category === category)
    const value = option && settings?.config[option.id]
    return value ? (option.options.find((item) => item.value === value)?.name ?? value) : undefined
  }
  const dot =
    feed?.status === 'live'
      ? 'bg-emerald-500'
      : feed?.status === 'error'
        ? 'bg-red-500'
        : feed?.status === 'starting'
          ? 'bg-amber-400 animate-pulse'
          : 'bg-muted-foreground/40'
  const feedText =
    feed?.status === 'live'
      ? '실시간 수신 · 1초'
      : feed?.status === 'starting'
        ? '채널 연결 중'
        : feed?.status === 'error'
          ? `${feed.error ?? '수신 오류'}${feed.retryAt ? ` · ${clock(feed.retryAt, true)} 재시도` : ''}`
          : '수집 꺼짐'
  const analyzing = analyzer && (analyzer.running > 0 || analyzer.queued > 0)
  return (
    <header className="border-b px-5 pt-3 pb-2.5">
      <div className="flex items-center gap-2.5">
        <h1 className="shrink-0 text-base font-semibold">급등일보</h1>
        <span
          className={cn(
            'flex min-w-0 items-center gap-1.5 text-[11px]',
            feed?.status === 'error' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground',
          )}
          title={feed?.error}
          role="status"
        >
          <span className={cn('size-1.5 shrink-0 rounded-full', dot)} />
          <span className="truncate">{feedText}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="지금 다시 조회"
            title="지금 다시 조회"
            onClick={onRefresh}
          >
            <RefreshCw />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="급등일보 설정"
            title="설정"
            onClick={onSettings}
          >
            <Settings2 />
          </Button>
        </div>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="min-w-0 shrink truncate" title={feed?.title}>
          t.me/{settings?.channel ?? 'FastStockNews'}
        </span>
        {settings && (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onSettings}
              className="flex min-w-0 items-center gap-1 rounded hover:text-foreground"
              title="급등일보 분석 설정"
            >
              <Sparkles className="size-3 shrink-0" />
              <span className="truncate">
                {settings.autoAnalyze
                  ? [
                      'AI 자동 분석',
                      AGENTS[settings.agentId].shortName,
                      modelName('model'),
                      modelName('thought_level'),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'AI 자동 분석 꺼짐'}
              </span>
            </button>
          </>
        )}
        {analyzing && (
          <span className="flex shrink-0 items-center gap-1 text-foreground" role="status">
            <LoaderCircle className="size-3 animate-spin" />
            분석 {analyzer.running}
            {analyzer.queued ? ` · 대기 ${analyzer.queued}` : ''}
          </span>
        )}
      </div>
    </header>
  )
}

/** The leading related stocks of an analysis for the feed: direct ones, then by the AI's order. */
function topStocks(result?: NewsResult) {
  if (!result) return []
  const order: NewsRole[] = ['직접', '수혜', '테마', '피해', '언급']
  return [...result.stocks]
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
    .slice(0, 3)
}

function Feed({
  messages,
  total,
  state,
  selectedId,
  quotes,
  hasOlder,
  loadingOlder,
  onOlder,
  onSelect,
  onEnable,
}: {
  messages: NewsMessage[]
  total: number
  state?: NewsState
  selectedId?: number
  quotes: Record<string, StockQuote>
  hasOlder: boolean
  loadingOlder: boolean
  onOlder: () => void
  onSelect: (id: number) => void
  onEnable: () => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const height = useRef(0)
  const first = messages[0]?.id
  const last = messages.at(-1)?.id
  // Newest at the bottom like the channel: keep following it unless the user scrolled up, and
  // keep the reading position when older messages are prepended.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the first or last message changes.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (atBottom.current) element.scrollTop = element.scrollHeight
    else element.scrollTop += element.scrollHeight - height.current
    height.current = element.scrollHeight
  }, [first, last])
  if (!messages.length)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs leading-6 text-muted-foreground">
        {!state ? (
          '불러오는 중…'
        ) : !state.settings.enabled ? (
          <>
            <p>급등일보 수집이 꺼져 있습니다.</p>
            <Button size="sm" variant="outline" onClick={onEnable}>
              수집 켜기
            </Button>
          </>
        ) : total ? (
          '조건에 맞는 메시지가 없습니다.'
        ) : state.feed.status === 'error' ? (
          state.feed.error
        ) : (
          <span className="flex items-center gap-2">
            <LoaderCircle className="size-3.5 animate-spin" />
            채널 메시지를 불러오는 중…
          </span>
        )}
      </div>
    )
  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-y-auto px-3 pb-3"
      onScroll={(event) => {
        const element = event.currentTarget
        atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
        height.current = element.scrollHeight
      }}
    >
      {hasOlder && (
        <div className="flex justify-center pt-3">
          <Button variant="ghost" size="xs" disabled={loadingOlder} onClick={onOlder}>
            {loadingOlder ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <ChevronDown className="rotate-180" />
            )}
            이전 메시지
          </Button>
        </div>
      )}
      {messages.map((message, index) => {
        const day = dayKey(message.date)
        const divider = index === 0 || dayKey(messages[index - 1].date) !== day
        return (
          <div key={message.id}>
            {divider && (
              <div className="sticky top-0 z-[1] flex justify-center py-2.5">
                <span className="rounded-full bg-muted/90 px-2.5 py-0.5 text-[10px] text-muted-foreground backdrop-blur">
                  {dayLabel(message.date)}
                </span>
              </div>
            )}
            <FeedItem
              message={message}
              selected={message.id === selectedId}
              quotes={quotes}
              onSelect={() => onSelect(message.id)}
            />
          </div>
        )
      })}
    </div>
  )
}

function FeedItem({
  message,
  selected,
  quotes,
  onSelect,
}: {
  message: NewsMessage
  selected: boolean
  quotes: Record<string, StockQuote>
  onSelect: () => void
}) {
  const result = message.analysis?.result
  const stocks = topStocks(result)
  const text = body(message)
  const site = source(message)
  return (
    <button
      type="button"
      data-news-id={message.id}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'mb-1.5 block w-full rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        selected
          ? 'border-foreground/25 bg-muted/70'
          : 'border-border/60 bg-card hover:border-border hover:bg-muted/35',
      )}
    >
      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
        <span className="tabular-nums">{clock(message.date)}</span>
        {site && <span className="truncate">· {site}</span>}
        {message.edited && <span>· 수정됨</span>}
        <span className="ml-auto shrink-0">
          <AnalysisBadge analysis={message.analysis} />
        </span>
      </div>
      {result?.headline && (
        <p className="mt-1.5 line-clamp-1 text-[12.5px] font-semibold leading-5">
          {result.sentiment !== '중립' && (
            <span className={cn('mr-1', sentimentTone[result.sentiment])}>
              {result.sentiment === '호재' ? '▲' : '▼'}
            </span>
          )}
          {result.headline}
        </p>
      )}
      <p
        className={cn(
          'whitespace-pre-line text-[12.5px] leading-5',
          result?.headline ? 'mt-0.5 line-clamp-2 text-muted-foreground' : 'mt-1.5 line-clamp-3',
        )}
      >
        {text || (message.media ? '[사진·미디어]' : message.preview?.title || '(내용 없음)')}
      </p>
      {stocks.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {stocks.map((stock) => {
            const quote = live(stock.code, quotes, stock.at)
            return (
              <span
                key={stock.code}
                className="inline-flex items-center gap-1 rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px]"
              >
                <span className="max-w-24 truncate">{stock.name}</span>
                <span className={cn('tabular-nums font-medium', trendClass(quote.ratio))}>
                  {ratioText(quote.ratio)}
                </span>
              </span>
            )
          })}
          {result && result.stocks.length > stocks.length && (
            <span className="px-1 py-0.5 text-[10.5px] text-muted-foreground">
              +{result.stocks.length - stocks.length}
            </span>
          )}
        </div>
      )}
    </button>
  )
}

function AnalysisBadge({ analysis }: { analysis?: NewsAnalysis }) {
  if (!analysis) return null
  if (analysis.status === 'queued')
    return <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px]">분석 대기</span>
  if (analysis.status === 'running')
    return (
      <span className="flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
        <LoaderCircle className="size-2.5 animate-spin" />
        분석 중
      </span>
    )
  if (analysis.status === 'error' && !analysis.result)
    return (
      <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
        분석 실패
      </span>
    )
  const result = analysis.result
  if (!result) return null
  return (
    <span
      className={cn(
        'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
        strengthTone(result.strength),
      )}
      title={`강도 ${result.strength} · 트렌드성 ${result.trend}`}
    >
      강도 {result.strength}
    </span>
  )
}

/** News text with stock names marked for the shared quote card and links opened in the app. */
function NewsText({ text, onLink }: { text: string; onLink: (url: string) => void }) {
  const matcher = useStockMatcher()
  const parts: ReactNode[] = []
  const pattern = /https?:\/\/[^\s<>"']+/g
  let offset = 0
  const plain = (value: string, key: string) => {
    const matches = matcher?.find(value) ?? []
    let cursor = 0
    for (const match of matches) {
      if (match.start > cursor) parts.push(value.slice(cursor, match.start))
      parts.push(
        <button
          key={`${key}-${match.start}`}
          type="button"
          className="stock-mention inline"
          data-stock-code={match.code}
        >
          {value.slice(match.start, match.end)}
        </button>,
      )
      cursor = match.end
    }
    if (cursor < value.length) parts.push(value.slice(cursor))
  }
  for (const match of text.matchAll(pattern)) {
    plain(text.slice(offset, match.index), `t${offset}`)
    const url = match[0]
    parts.push(
      <button
        key={`u${match.index}`}
        type="button"
        onClick={() => onLink(url)}
        className="break-all text-left text-[12px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
      >
        {url}
      </button>,
    )
    offset = match.index + url.length
  }
  plain(text.slice(offset), `t${offset}`)
  return <p className="whitespace-pre-wrap break-words text-[14px] leading-6">{parts}</p>
}

function NewsDetail({
  message,
  queuePosition,
  onCommand,
  onSelectStock,
}: {
  message: NewsMessage
  queuePosition: number
  onCommand: (command: { type: 'analyze' | 'cancel'; id: number }) => void
  onSelectStock: (stock: StockRef) => void
}) {
  const { open } = usePreview()
  const analysis = message.analysis
  const result = analysis?.result
  const codes = useMemo(
    () => [
      ...(result?.stocks.map((item) => item.code) ?? []),
      ...(result?.themes.flatMap((theme) => theme.stocks.map((item) => item.code)) ?? []),
    ],
    [result],
  )
  const quotes = useQuotes(codes)
  const watch = useWatchlist()
  const watched = new Set(watch.state?.stocks.map((item) => item.symbol))
  const [sort, setSort] = useState<Sort>(() =>
    stored('ats:news-sort', ['ratio', 'value', 'relevance'], 'ratio'),
  )
  const toggleWatch = (stock: StockRef) =>
    void watch.command(
      watched.has(stock.symbol)
        ? { type: 'remove', symbol: stock.symbol }
        : { type: 'add', symbol: stock.symbol, name: stock.name },
    )
  const busy = analysis?.status === 'queued' || analysis?.status === 'running'
  const link = message.links[0] ?? message.preview?.url
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-6 py-5">
      <section aria-label="원문">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span className="tabular-nums">
            {dayLabel(message.date)} {clock(message.date, true)}
          </span>
          {message.edited && <span>· 수정됨</span>}
          {message.forwardedFrom && <span>· 전달: {message.forwardedFrom}</span>}
          <div className="ml-auto flex items-center gap-1">
            {link && (
              <Button variant="ghost" size="xs" onClick={() => open({ kind: 'web', url: link })}>
                <ExternalLink />
                기사
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                open({ kind: 'web', url: `https://t.me/${message.channel}/${message.id}` })
              }
            >
              텔레그램
            </Button>
          </div>
        </div>
        <div className="mt-2 rounded-2xl border bg-card px-4 py-3.5">
          <NewsText
            text={message.text || '(본문 없음)'}
            onLink={(url) => open({ kind: 'web', url })}
          />
          {message.preview && (message.preview.title || message.preview.description) && (
            <button
              type="button"
              onClick={() => {
                const url = message.preview?.url ?? link
                if (url) open({ kind: 'web', url })
              }}
              className="mt-3 block w-full border-l-2 border-foreground/20 pl-3 text-left hover:border-foreground/50"
            >
              {message.preview.site && (
                <span className="block text-[10.5px] text-muted-foreground">
                  {message.preview.site}
                </span>
              )}
              {message.preview.title && (
                <span className="mt-0.5 block text-[12.5px] font-medium leading-5">
                  {message.preview.title}
                </span>
              )}
              {message.preview.description && (
                <span className="mt-0.5 line-clamp-2 block text-[11.5px] leading-5 text-muted-foreground">
                  {message.preview.description}
                </span>
              )}
            </button>
          )}
        </div>
      </section>

      <AnalysisStatus
        analysis={analysis}
        queuePosition={queuePosition}
        onAnalyze={() => onCommand({ type: 'analyze', id: message.id })}
        onCancel={() => onCommand({ type: 'cancel', id: message.id })}
      />

      {result && (
        <>
          <section aria-label="AI 분석">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={cn('font-semibold', sentimentTone[result.sentiment])}>
                {result.sentiment}
              </span>
              <span className="text-muted-foreground">·</span>
              <span>{result.category}</span>
              <span className="text-muted-foreground">·</span>
              <span>{result.freshness}</span>
            </div>
            <h2 className="mt-1.5 text-[18px] font-semibold leading-7 tracking-tight">
              {result.headline}
            </h2>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Meter
                label="강도"
                value={result.strength}
                note={strengthLabel(result.strength)}
                strong
              />
              <Meter label="트렌드성" value={result.trend} note={trendLabel(result.trend)} />
            </div>
            {result.summary && <p className="mt-4 text-[13.5px] leading-6">{result.summary}</p>}
            {result.points.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {result.points.map((point) => (
                  <li key={point} className="flex gap-2 text-[13px] leading-6">
                    <span className="mt-2.5 size-1 shrink-0 rounded-full bg-foreground/50" />
                    {point}
                  </li>
                ))}
              </ul>
            )}
            {result.rationale && (
              <p className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-[12px] leading-5 text-muted-foreground">
                <span className="mr-1.5 font-medium text-foreground/80">판단 근거</span>
                {result.rationale}
              </p>
            )}
          </section>

          <section aria-label="관련 종목">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h3 className="text-[13px] font-semibold">
                관련 종목{' '}
                <span className="font-normal text-muted-foreground">{result.stocks.length}</span>
              </h3>
              <fieldset className="flex rounded-lg bg-muted p-0.5">
                <legend className="sr-only">종목 정렬</legend>
                {SORTS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={sort === item.value}
                    onClick={() => {
                      setSort(item.value)
                      remember('ats:news-sort', item.value)
                    }}
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px]',
                      sort === item.value
                        ? 'bg-background font-medium shadow-xs'
                        : 'text-muted-foreground',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </fieldset>
            </div>
            {result.stocks.length ? (
              <StockTable
                rows={result.stocks.map((stock) => ({
                  code: stock.code,
                  name: stock.name,
                  at: stock.at,
                  badge: (
                    <span
                      className={cn(
                        'shrink-0 whitespace-nowrap rounded px-1 py-px text-[9.5px]',
                        roleTone[stock.role],
                      )}
                    >
                      {stock.role}
                    </span>
                  ),
                  note: stock.reason,
                }))}
                quotes={quotes}
                sort={sort}
                watched={watched}
                onSelect={onSelectStock}
                onWatch={toggleWatch}
              />
            ) : (
              <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                확인된 국내 상장 관련 종목이 없습니다.
              </p>
            )}
          </section>

          {result.themes.length > 0 && (
            <section aria-label="관련 테마" className="space-y-5">
              <h3 className="text-[13px] font-semibold">관련 테마</h3>
              {result.themes.map((theme) => (
                <ThemeBlock
                  key={theme.name}
                  theme={theme}
                  quotes={quotes}
                  sort={sort}
                  watched={watched}
                  onSelect={onSelectStock}
                  onWatch={toggleWatch}
                />
              ))}
            </section>
          )}

          {result.checkpoints.length > 0 && (
            <section aria-label="체크포인트">
              <h3 className="mb-2 text-[13px] font-semibold">체크포인트</h3>
              <ul className="space-y-1.5">
                {result.checkpoints.map((point) => (
                  <li key={point} className="flex gap-2 text-[12.5px] leading-6">
                    <span className="mt-2.5 size-1 shrink-0 rounded-full bg-amber-500" />
                    {point}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {analysis && (analysis.status === 'done' || (analysis.status === 'error' && result)) && (
        <footer className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t pt-3 text-[10.5px] text-muted-foreground">
          <span>
            {[
              AGENTS[analysis.agentId].name,
              analysis.model,
              analysis.effort,
              analysis.startedAt && analysis.finishedAt
                ? `${Math.max(1, Math.round((Date.parse(analysis.finishedAt) - Date.parse(analysis.startedAt)) / 1000))}초`
                : undefined,
              analysis.finishedAt ? `${clock(analysis.finishedAt, true)} 분석` : undefined,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {analysis.notes?.map((note) => (
            <span key={note}>· {note}</span>
          ))}
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto"
            disabled={busy}
            onClick={() => onCommand({ type: 'analyze', id: message.id })}
          >
            <RefreshCw />
            다시 분석
          </Button>
        </footer>
      )}
    </div>
  )
}

function AnalysisStatus({
  analysis,
  queuePosition,
  onAnalyze,
  onCancel,
}: {
  analysis?: NewsAnalysis
  queuePosition: number
  onAnalyze: () => void
  onCancel: () => void
}) {
  const elapsed = useElapsed(analysis?.status === 'running' ? analysis.startedAt : undefined)
  if (!analysis)
    return (
      <div className="flex items-center justify-between gap-4 rounded-2xl border border-dashed px-4 py-4">
        <p className="text-xs leading-5 text-muted-foreground">
          아직 분석하지 않은 메시지입니다. 관련 종목·테마·강도를 AI로 분석합니다.
        </p>
        <Button size="sm" onClick={onAnalyze}>
          <Sparkles />
          AI 분석
        </Button>
      </div>
    )
  if (analysis.status === 'queued' || analysis.status === 'running')
    return (
      <div
        className="flex items-center gap-3 rounded-2xl border bg-muted/30 px-4 py-3.5"
        role="status"
      >
        <LoaderCircle className="size-4 shrink-0 animate-spin text-muted-foreground" />
        <div className="min-w-0 flex-1 text-xs leading-5">
          <p className="font-medium">
            {analysis.status === 'running'
              ? `${AGENTS[analysis.agentId].name}가 분석하고 있습니다 · ${elapsed}초`
              : `분석 대기 중${queuePosition ? ` · ${queuePosition}번째` : ''}`}
          </p>
          <p className="text-muted-foreground">
            {analysis.result
              ? '아래는 이전 분석 결과입니다.'
              : '관련 종목·테마·현재 시세를 함께 정리합니다.'}
          </p>
        </div>
        <Button variant="ghost" size="xs" onClick={onCancel}>
          취소
        </Button>
      </div>
    )
  if (analysis.status === 'error')
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-destructive/25 bg-destructive/5 px-4 py-3.5">
        <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-5 text-destructive">
          분석 실패: {analysis.error}
        </p>
        <Button variant="outline" size="xs" onClick={onAnalyze}>
          다시 분석
        </Button>
      </div>
    )
  return null
}

function Meter({
  label,
  value,
  note,
  strong,
}: {
  label: string
  value: number
  note: string
  strong?: boolean
}) {
  const bar = strong
    ? value >= 80
      ? 'bg-orange-500'
      : value >= 60
        ? 'bg-amber-500'
        : value >= 40
          ? 'bg-yellow-500'
          : 'bg-muted-foreground/40'
    : 'bg-foreground/70'
  return (
    <div className="rounded-xl border px-3.5 py-3">
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] text-muted-foreground">{label}</span>
        <span className="text-[22px] font-semibold leading-none tabular-nums">{value}</span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className={cn('h-full rounded-full', bar)} style={{ width: `${value}%` }} />
      </div>
      <p className="mt-1.5 text-[10.5px] text-muted-foreground">{note}</p>
    </div>
  )
}

interface Row {
  code: string
  name: string
  at?: QuoteSnap
  badge?: ReactNode
  note?: string
}

function arrange(rows: Row[], quotes: Record<string, StockQuote>, sort: Sort) {
  if (sort === 'relevance') return rows
  const key = (row: Row) => {
    const quote = live(row.code, quotes, row.at)
    return sort === 'ratio' ? quote.ratio : quote.tradeValue
  }
  return [...rows].sort(
    (a, b) => (key(b) ?? Number.NEGATIVE_INFINITY) - (key(a) ?? Number.NEGATIVE_INFINITY),
  )
}

function StockTable({
  rows,
  quotes,
  sort,
  watched,
  onSelect,
  onWatch,
}: {
  rows: Row[]
  quotes: Record<string, StockQuote>
  sort: Sort
  watched: Set<string>
  onSelect: (stock: StockRef) => void
  onWatch: (stock: StockRef) => void
}) {
  return (
    <table className="w-full table-fixed border-collapse text-left text-xs tabular-nums">
      <colgroup>
        <col />
        <col className="w-[76px]" />
        <col className="w-[66px]" />
        <col className="w-[62px]" />
        <col className="w-[58px]" />
        <col className="w-8" />
      </colgroup>
      <thead className="text-[10px] whitespace-nowrap text-muted-foreground">
        <tr className="border-b">
          <th className="py-2 font-normal">종목</th>
          <th className="px-2 text-right font-normal">현재가</th>
          <th className="px-2 text-right font-normal">등락률</th>
          <th className="px-2 text-right font-normal">거래대금</th>
          <th className="px-2 text-right font-normal">
            <abbr title="분석이 끝난 시점의 등락률" className="no-underline">
              분석 시
            </abbr>
          </th>
          <th className="w-8 font-normal">
            <span className="sr-only">관심종목</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {arrange(rows, quotes, sort).map((row) => {
          const quote = live(row.code, quotes, row.at)
          const stock = { symbol: row.code, name: row.name }
          const picked = watched.has(row.code)
          return (
            <tr key={row.code} className="border-b border-border/50">
              <td className="py-2 pr-2">
                <button
                  type="button"
                  className="block max-w-full truncate text-left font-medium hover:underline"
                  onClick={() => onSelect(stock)}
                  title="매매 화면에서 열기"
                >
                  {row.name}
                </button>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                  <span className="shrink-0">{row.code}</span>
                  {row.badge}
                  {row.note && (
                    <span className="truncate" title={row.note}>
                      {row.note}
                    </span>
                  )}
                </span>
              </td>
              <td className="px-2 text-right whitespace-nowrap">
                {quote.price == null ? '—' : brokerNumber(quote.price)}
              </td>
              <td
                className={cn(
                  'px-2 text-right font-semibold whitespace-nowrap',
                  trendClass(quote.ratio),
                )}
              >
                {ratioText(quote.ratio)}
              </td>
              <td className="px-2 text-right whitespace-nowrap">{shortWon(quote.tradeValue)}</td>
              <td
                className={cn(
                  'px-2 text-right whitespace-nowrap opacity-70',
                  trendClass(row.at?.ratio),
                )}
              >
                {ratioText(row.at?.ratio)}
              </td>
              <td className="text-right">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={
                    picked ? `${row.name} 관심종목에서 빼기` : `${row.name} 관심종목 추가`
                  }
                  title={picked ? '관심종목에서 빼기' : '관심종목 추가'}
                  aria-pressed={picked}
                  onClick={() => onWatch(stock)}
                >
                  <Star
                    className={cn(
                      'size-3.5',
                      picked ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground',
                    )}
                  />
                </Button>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function ThemeBlock({
  theme,
  quotes,
  sort,
  watched,
  onSelect,
  onWatch,
}: {
  theme: NewsTheme
  quotes: Record<string, StockQuote>
  sort: Sort
  watched: Set<string>
  onSelect: (stock: StockRef) => void
  onWatch: (stock: StockRef) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const ratios = theme.stocks
    .map((stock) => live(stock.code, quotes, stock.at).ratio)
    .filter((value): value is number => value !== null)
  const average = ratios.length
    ? ratios.reduce((sum, value) => sum + value, 0) / ratios.length
    : null
  const rising = ratios.filter((value) => value > 0).length
  const rows: Row[] = theme.stocks.map((stock) => ({
    code: stock.code,
    name: stock.name,
    at: stock.at,
    badge: stock.pick ? (
      <span className="shrink-0 whitespace-nowrap rounded bg-foreground/8 px-1 py-px text-[9.5px] text-foreground/80">
        AI 선정
      </span>
    ) : undefined,
  }))
  const arranged = arrange(rows, quotes, sort)
  const shown = expanded ? arranged : arranged.slice(0, THEME_ROWS)
  return (
    <div className="rounded-2xl border px-4 py-3.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 className="text-[13.5px] font-semibold">#{theme.name}</h4>
        {theme.kiwoom && (
          <span
            className="text-[10px] text-muted-foreground"
            title={`키움 테마 코드 ${theme.kiwoom.code}`}
          >
            키움 테마
          </span>
        )}
        {ratios.length > 0 && (
          <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
            평균{' '}
            <span className={cn('font-semibold', trendClass(average))}>{ratioText(average)}</span> ·
            상승 {rising}/{ratios.length}
          </span>
        )}
      </div>
      {theme.reason && (
        <p className="mt-1 text-[12px] leading-5 text-muted-foreground">{theme.reason}</p>
      )}
      {rows.length > 0 ? (
        <div className="mt-2">
          <StockTable
            rows={shown}
            quotes={quotes}
            sort="relevance"
            watched={watched}
            onSelect={onSelect}
            onWatch={onWatch}
          />
          {arranged.length > THEME_ROWS && (
            <Button
              variant="ghost"
              size="xs"
              className="mt-1.5 text-muted-foreground"
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronDown className={cn(expanded && 'rotate-180')} />
              {expanded ? '접기' : `전체 ${arranged.length}종목 보기`}
            </Button>
          )}
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-muted-foreground">확인된 테마 종목이 없습니다.</p>
      )}
    </div>
  )
}
