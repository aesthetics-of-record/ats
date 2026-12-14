import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { SettingRow, SettingsGroup, SettingsSwitch } from '@/components/settings-layout'
import type { StockCacheState, StockQuoteResult } from '../../../shared/stock-cache'
import { StockMatcher } from '../../../shared/stock-mentions'

const MatcherContext = createContext<StockMatcher | null>(null)
const CacheContext = createContext<{
  state?: StockCacheState
  toggle: (enabled: boolean) => Promise<void>
}>({ toggle: async () => {} })
export const useStockMatcher = () => useContext(MatcherContext)
type Anchor = { element: HTMLElement; code: string; name: string }
const tooltipId = 'stock-quote-tooltip'

export function StockMentionsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StockCacheState>()
  const [anchor, setAnchor] = useState<Anchor>()
  const receive = useCallback((next: StockCacheState) => {
    setState((previous) =>
      previous && previous.revision > next.revision
        ? previous
        : {
            ...next,
            symbols:
              previous?.indexRevision === next.indexRevision && previous.enabled === next.enabled
                ? previous.symbols
                : next.symbols,
          },
    )
  }, [])
  useEffect(() => {
    let mounted = true
    const listener = (next: StockCacheState) => {
      if (mounted) receive(next)
    }
    const unsubscribe = window.desktop.onStockCache(listener)
    void window.desktop
      .getStockCache()
      .then(listener)
      .catch(() => {})
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [receive])
  const toggle = useCallback(
    async (enabled: boolean) => {
      receive(await window.desktop.setStockCacheEnabled(enabled))
    },
    [receive],
  )
  const symbols = state?.symbols
  const matcher = useMemo(
    () => (state?.enabled && symbols?.length ? new StockMatcher(symbols) : null),
    [state?.enabled, symbols],
  )
  const context = useMemo(() => ({ state, toggle }), [state, toggle])

  // One delegated listener and one tooltip for the entire conversation, irrespective
  // of how many names are present. Rendering a name never initiates an IPC request.
  useEffect(() => {
    if (!matcher) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: HTMLElement | undefined
    let observer: MutationObserver | undefined
    const target = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>('.stock-mention[data-stock-code]') : null
    const close = () => {
      clearTimeout(timer)
      observer?.disconnect()
      observer = undefined
      current = undefined
      setAnchor(undefined)
    }
    const show = (element: HTMLElement, immediate = false) => {
      if (current === element) return
      close()
      current = element
      const open = () => {
        const code = element.dataset.stockCode
        if (!element.isConnected || !code) return
        setAnchor({ element, code, name: element.textContent ?? '' })
        const parent = element.closest('.chat-markdown')
        if (parent) {
          observer = new MutationObserver(() => {
            if (!element.isConnected || element.dataset.stockCode !== code) close()
          })
          observer.observe(parent, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-stock-code'],
          })
        }
      }
      if (immediate) open()
      else timer = setTimeout(open, 220)
    }
    const over = (event: PointerEvent) => {
      const element = target(event.target)
      if (element) show(element)
    }
    const out = (event: PointerEvent) => {
      if (
        current &&
        !(event.relatedTarget instanceof Node && current.contains(event.relatedTarget)) &&
        document.activeElement !== current
      )
        close()
    }
    const focus = (event: FocusEvent) => {
      const element = target(event.target)
      if (element) show(element, true)
    }
    const blur = (event: FocusEvent) => {
      if (target(event.target)) close()
    }
    const click = (event: MouseEvent) => {
      const element = target(event.target)
      if (element) show(element, true)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
      if (event.key === 'Enter' || event.key === ' ') {
        const element = target(event.target)
        if (element) {
          event.preventDefault()
          show(element, true)
        }
      }
    }
    const scroll = () => {
      if (current && document.activeElement === current)
        setAnchor((previous) => (previous ? { ...previous } : previous))
      else close()
    }
    document.addEventListener('pointerover', over)
    document.addEventListener('pointerout', out)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', blur)
    document.addEventListener('click', click)
    document.addEventListener('keydown', key)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      close()
      document.removeEventListener('pointerover', over)
      document.removeEventListener('pointerout', out)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', blur)
      document.removeEventListener('click', click)
      document.removeEventListener('keydown', key)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [matcher])
  return (
    <CacheContext.Provider value={context}>
      <MatcherContext.Provider value={matcher}>
        {children}
        {anchor &&
          state?.enabled &&
          createPortal(
            <StockQuoteCard key={anchor.code} anchor={anchor} state={state} />,
            document.body,
          )}
      </MatcherContext.Provider>
    </CacheContext.Provider>
  )
}

const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 1 })
const display = (value: number | null | undefined) => (value == null ? '—' : number.format(value))
const won = (value: number | null) => (value == null ? '—' : `${compact.format(value)}원`)
function time(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '기준 시각 미제공'
  return `${new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} KST`
}
function quoteTime(value?: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '기준 시각 미제공'
  return `${new Date(value).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} KST`
}

function StockQuoteCard({ anchor, state }: { anchor: Anchor; state: StockCacheState }) {
  const [result, setResult] = useState<StockQuoteResult>()
  const [failed, setFailed] = useState(false)
  const hasRead = useRef(false)
  const card = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({
    top: 0,
    left: 0,
    visibility: 'hidden' as 'hidden' | 'visible',
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: updatedAt invalidates cached data even when start/end notifications are batched.
  useEffect(() => {
    // Keep the existing card/data while collection is running. Read again once it finishes.
    if (state.refreshing && hasRead.current) return
    let cancelled = false
    setFailed(false)
    void window.desktop
      .getStockQuote(anchor.code)
      .then((value) => {
        if (!cancelled) {
          hasRead.current = true
          setResult(value)
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [anchor.code, state.updatedAt, state.refreshing])
  useEffect(() => {
    anchor.element.setAttribute('aria-describedby', tooltipId)
    return () => anchor.element.removeAttribute('aria-describedby')
  }, [anchor.element])
  useLayoutEffect(() => {
    const element = card.current
    if (!element) return
    const reposition = () => {
      if (!anchor.element.isConnected) return
      const rect = anchor.element.getBoundingClientRect()
      const { width, height } = element.getBoundingClientRect()
      const top =
        rect.bottom + 10 + height <= window.innerHeight - 12
          ? rect.bottom + 10
          : Math.max(12, rect.top - height - 10)
      setPosition({
        top,
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        visibility: 'visible',
      })
    }
    reposition()
    const observer = new ResizeObserver(reposition)
    observer.observe(element)
    return () => observer.disconnect()
  }, [anchor])
  const quote = result?.quote
  const direction = quote?.change ?? quote?.ratio ?? 0
  const color =
    direction > 0
      ? 'text-red-600 dark:text-red-400'
      : direction < 0
        ? 'text-blue-600 dark:text-blue-400'
        : 'text-foreground'
  const stale =
    state.error ||
    (quote?.collectedAt &&
      Date.now() - Date.parse(quote.collectedAt) > state.intervalSeconds * 1000 * 1.5)
  return (
    <div
      ref={card}
      role="tooltip"
      id={tooltipId}
      style={position}
      className="pointer-events-none fixed z-[100] w-76 max-w-[calc(100vw-24px)] rounded-xl border border-border/80 bg-popover p-4 text-popover-foreground shadow-lg"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-sm font-semibold">{quote?.name ?? anchor.name}</span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{anchor.code}</span>
      </div>
      {quote ? (
        <>
          <p className="mt-1 text-[11px] text-muted-foreground">{quote.market}</p>
          <p className={`mt-3 text-[25px] font-semibold tracking-tight tabular-nums ${color}`}>
            {display(quote.price)}
            <span className="ml-1 text-xs font-normal">원</span>
          </p>
          <p className={`mt-0.5 text-xs tabular-nums ${color}`}>
            {direction > 0 ? '+' : ''}
            {display(quote.change)}원{' '}
            <span className="ml-1.5">
              ({(quote.ratio ?? 0) > 0 ? '+' : ''}
              {display(quote.ratio)}%)
            </span>
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3 text-xs">
            {[
              [
                'volume',
                `거래량 · ${quote.volumeBasis === 'KRX_NXT' ? '통합' : quote.volumeBasis === 'KRX' ? 'KRX' : '기준 미확인'}`,
                quote.volume == null ? '—' : `${display(quote.volume)}주`,
              ],
              [
                'turnover',
                `거래대금 · ${quote.tradeValueBasis === 'KRX_NXT' ? '통합' : quote.tradeValueBasis === 'KRX' ? 'KRX' : '기준 미확인'}`,
                won(quote.tradeValue),
              ],
              ['marketCap', '시가총액', won(quote.marketCap)],
            ].map(([id, label, value]) => (
              <div key={id}>
                <dt className="truncate text-[11px] text-muted-foreground">{label}</dt>
                <dd className="mt-1 truncate font-medium tabular-nums">{value}</dd>
              </div>
            ))}
            <div
              className={quote.afterHours?.price != null ? '' : 'invisible'}
              aria-hidden={quote.afterHours?.price == null}
            >
              <dt className="text-[11px] text-muted-foreground">시간외</dt>
              <dd className="mt-1 font-medium tabular-nums">
                {display(quote.afterHours?.price)}원
              </dd>
            </div>
          </dl>
          <p
            className={`mt-4 border-t pt-3 text-[10px] leading-4 tabular-nums ${stale ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}`}
            title={stale ? '갱신이 지연되어 이전 정보를 표시합니다.' : undefined}
          >
            시세 {quoteTime(quote.quoteAt)}
          </p>
        </>
      ) : (
        <p className="mt-3 text-xs leading-6 text-muted-foreground">
          {failed
            ? '저장된 정보를 불러오지 못했습니다.'
            : !result
              ? '불러오는 중…'
              : state.refreshing
                ? '종목 정보를 처음 수집하고 있습니다. 잠시 후 다시 확인해 주세요.'
                : state.error
                  ? '정보를 갱신하지 못했습니다. 다음 갱신 때 다시 확인합니다.'
                  : '네이버에서 제공하는 시세 정보가 없습니다.'}
        </p>
      )}
    </div>
  )
}

export function StockMentionSettings() {
  const { state, toggle } = useContext(CacheContext)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  return (
    <SettingsGroup title="채팅">
      <SettingRow
        label="답변 속 종목 정보"
        htmlFor="stock-mentions-enabled"
        description="종목명에 마우스를 올리면 시세와 기본 정보를 표시합니다."
      >
        <SettingsSwitch
          id="stock-mentions-enabled"
          checked={state?.enabled ?? false}
          disabled={!state || busy}
          onCheckedChange={(enabled) => {
            setBusy(true)
            setError(undefined)
            void toggle(enabled)
              .catch(() => setError('설정을 저장하지 못했습니다.'))
              .finally(() => setBusy(false))
          }}
        />
      </SettingRow>
      <div className="px-5 py-3 text-[11px] leading-5 text-muted-foreground">
        {state?.enabled
          ? `${state.count.toLocaleString()}종목 · 마지막 갱신 ${state.updatedAt ? time(state.updatedAt) : '—'}`
          : '끄면 자동 수집과 종목명 매칭을 모두 중지합니다.'}
      </div>
      {(error || (state?.enabled && state.error)) && (
        <p role="status" className="px-5 py-3 text-xs text-amber-700 dark:text-amber-400">
          {error ?? state?.error}
        </p>
      )}
    </SettingsGroup>
  )
}
