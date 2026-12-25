import { Dialog } from '@base-ui/react/dialog'
import { Check, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  averageLevel,
  brokerNumber,
  orderBookLevels,
  record,
  staticViPrices,
  trendClass,
  viReference,
} from '@/lib/market-format'
import { cn } from '@/lib/utils'
import type { OpenOrder, OrderChange, OrderReceipt, StockOrder } from '../../../shared/orders'
import type { MarketTrade } from '../../../shared/realtime'
import type { StockQuote } from '../../../shared/stock-cache'
import { automaticOrderQuantity } from '../../../shared/trading-settings'
import type { WidgetState } from '../../../shared/widgets'
import { useAccount } from '../lib/use-account'
import { useQuotes } from '../lib/use-quotes'
import { useTodayBars } from '../lib/use-today-bar'
import { useTrading } from '../lib/use-trading'
import { useTradingSettings } from '../lib/use-trading-settings'
import { useVi } from '../lib/use-vi'

type Side = 'buy' | 'sell'
type Pending =
  | { kind: 'order'; order: StockOrder; auto: boolean }
  | { kind: 'cancel'; side: Side; price: string; orders: OpenOrder[] }

const DIGITS = /^[1-9]\d{0,8}$/
const plain = (value: unknown) =>
  String(value ?? '')
    .trim()
    .replace(/^[+-]/, '')
const won = (value: bigint | string | number) => `${brokerNumber(String(value))}원`
const MODE_KEY = 'ats:order-quantity-mode'
type QuantityMode = 'auto' | 'manual'

/** Today's open/high/low marks: a coloured box on the matching price and a legend entry. */
const MARKS = [
  {
    key: 'open',
    label: '시',
    name: '시가',
    text: 'text-emerald-600 dark:text-emerald-400',
    box: 'border-emerald-500',
  },
  {
    key: 'high',
    label: '고',
    name: '고가',
    text: 'text-red-600 dark:text-red-400',
    box: 'border-red-500',
  },
  {
    key: 'low',
    label: '저',
    name: '저가',
    text: 'text-blue-600 dark:text-blue-400',
    box: 'border-blue-500',
  },
] as const

/**
 * Click-trading order book: 10 ask and 10 bid levels. Double-click the left blue column to sell
 * or the right red column to buy at that price. Open orders appear in the same columns.
 */
export function ClickOrderBook({
  value,
  state,
  fetchedAt,
  disabled,
  trades = [],
  sidebarQuotes,
  status,
}: {
  status?: string
  sidebarQuotes?: Record<string, StockQuote>
  value: unknown
  state: WidgetState
  fetchedAt: string
  disabled: boolean
  trades?: MarketTrade[]
}) {
  const data = record(value)
  const rows = orderBookLevels(data)
  const [revision, setRevision] = useState(0)
  const trading = useTrading(state.symbol, !disabled, revision)
  const { state: settings, error: settingsError } = useTradingSettings()
  const strategy = settings?.pyramiding
  const { refresh } = trading
  const previousPercent = useRef<number | undefined>(undefined)
  const percent = strategy?.enabled ? strategy.maxBuyPercent : 0
  useEffect(() => {
    if (!strategy) return
    if (previousPercent.current !== undefined && previousPercent.current !== percent) refresh()
    previousPercent.current = percent
  }, [strategy, percent, refresh])
  const standaloneQuotes = useQuotes(sidebarQuotes ? [] : [state.symbol])
  const quote = (sidebarQuotes ?? standaloneQuotes)[state.symbol]
  const bars = useTodayBars(state.symbol)
  const today = bars[state.venue === 'SOR' ? 'KRX_NXT' : state.venue]
  // ETF/ETN follow different VI rules; only stocks get VI prices.
  const fund = /ETF|ETN/.test(quote?.market ?? '')
  const vi = useVi(state.symbol, !disabled && Boolean(quote) && !fund)
  const account = useAccount()
  const holding = account?.holdings?.find((item) => item.symbol === state.symbol)
  const [mode, setMode] = useState<QuantityMode>(() =>
    localStorage.getItem(MODE_KEY) === 'manual' ? 'manual' : 'auto',
  )
  const auto = mode === 'auto' && strategy?.enabled === true
  const [manualQuantity, setManualQuantity] = useState('1')
  const [selection, setSelection] = useState<{ price: string; tick: string }>()
  const [pending, setPending] = useState<Pending>()
  const [receipt, setReceipt] = useState<OrderReceipt>()
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string }>()
  const [sending, setSending] = useState(false)
  const lock = useRef(false)

  const last = trades[0]?.price ? plain(trades[0].price) : quote?.price ? String(quote.price) : ''
  // Preview a clicked level until the next trade. Submissions always use their own row.
  const tick = `${trades[0]?.id ?? ''}:${last}`
  const selected = selection?.tick === tick ? selection.price : ''
  const setSelected = (price: string) => setSelection({ price, tick })
  const base = quote?.price != null && quote.change != null ? quote.price - quote.change : undefined
  const maxRemaining = Math.max(1, ...rows.map((row) => Math.abs(Number(row.quantity)) || 0))
  const limit = trading.data?.buyLimit
  const maxAmount = limit?.enabled && limit.maxAmount ? BigInt(limit.maxAmount) : undefined
  const maxQuantity = (price: string) =>
    maxAmount !== undefined && DIGITS.test(price) ? maxAmount / BigInt(price) : undefined

  function quantityAt(price: string) {
    const updated = Date.parse(account?.updated.holdings ?? '')
    if (
      !strategy?.enabled ||
      !limit?.enabled ||
      limit.percent !== strategy.maxBuyPercent ||
      disabled ||
      trading.error ||
      account?.idle ||
      account?.errors.holdings ||
      !Number.isFinite(updated) ||
      Date.now() - updated > 30_000
    )
      return ''
    return automaticOrderQuantity(account?.summary?.assets, limit.percent, maxAmount, price)
  }

  // My open orders by side and price.
  const mine = new Map<string, OpenOrder[]>()
  for (const order of trading.data?.open ?? []) {
    const side: Side | undefined = order.side.includes('매수')
      ? 'buy'
      : order.side.includes('매도')
        ? 'sell'
        : undefined
    if (!side) continue
    const key = `${side}:${plain(order.price)}`
    mine.set(key, [...(mine.get(key) ?? []), order])
  }
  const marks = MARKS.map((mark) => ({ ...mark, value: today?.[mark.key] ?? null }))
  const average = averageLevel(
    rows.map((row) => Number(plain(row.price))),
    holding?.average,
  )
  const openQuantity = (side: Side, price: string) =>
    (mine.get(`${side}:${price}`) ?? []).reduce((sum, order) => sum + BigInt(order.remaining), 0n)
  const toneOf = (price: number | null | undefined) =>
    base === undefined || !price || price === base
      ? 'text-foreground'
      : price > base
        ? 'text-red-600 dark:text-red-400'
        : 'text-blue-600 dark:text-blue-400'

  // Top-right (beside the asks): today's open/high/low, previous close, static VI prices, my cost.
  const now = kstClock()
  const event = vi?.vi && vi.vi.time <= now ? vi.vi : undefined
  const reference = viReference({
    previousClose: base,
    krxOpen: bars.KRX?.open,
    vi: event,
    auction: vi?.auction,
    now,
  })
  const viPrices = reference.state === 'ready' ? staticViPrices(reference.price) : undefined
  const viTitle =
    reference.state === 'ready'
      ? `정적 VI 발동가 · 기준가 ${brokerNumber(reference.price)}원(${VI_BASIS[reference.basis]})의 ±10%`
      : reference.state === 'active'
        ? 'VI 발동 중 · 해제되면 단일가 체결가가 새 기준가가 됩니다'
        : reference.state === 'pending'
          ? 'VI 해제 후 단일가 체결가를 확인하는 중입니다'
          : '기준가를 아직 확인하지 못했습니다'
  const viValue = (price?: number) =>
    price ? brokerNumber(price) : reference.state === 'pending' ? '확인 중' : '—'
  const info: (InfoItem | undefined)[] = [
    ...marks.map((mark) => ({
      key: mark.key,
      label: mark.label,
      labelClass: mark.text,
      value: mark.value === null ? '—' : brokerNumber(mark.value),
      valueClass: toneOf(mark.value),
      title: `오늘 ${mark.name}`,
    })),
    {
      key: 'close',
      label: '전일',
      value: base ? brokerNumber(base) : '—',
      title: '전일종가(기준가)',
    },
    undefined,
    ...(fund
      ? [undefined, undefined, undefined]
      : [
          {
            key: 'vi-up',
            label: 'VI↑',
            labelClass: 'text-red-600 dark:text-red-400',
            value: viValue(viPrices?.up),
            title: viTitle,
          },
          {
            key: 'vi-down',
            label: 'VI↓',
            labelClass: 'text-blue-600 dark:text-blue-400',
            value: viValue(viPrices?.down),
            title: viTitle,
          },
          event && {
            key: 'vi-event',
            label: 'VI',
            labelClass: 'text-amber-600 dark:text-amber-400',
            value:
              event.release && event.release <= now
                ? `해제 ${clock(event.release)}`
                : `발동 ${clock(event.time)}`,
            title: `${event.kind || ''} VI ${clock(event.time, true)} 발동 · 발동가 ${brokerNumber(event.price)}원${event.release && event.release <= now ? ` · ${clock(event.release, true)} 해제` : ''}`,
          },
        ]),
    undefined,
    holding?.average
      ? {
          key: 'average',
          label: '평단',
          labelClass: 'text-amber-600 dark:text-amber-400',
          value: `${brokerNumber(Math.round(holding.average))}${average.position === 'above' ? '↑' : average.position === 'below' ? '↓' : ''}`,
          title:
            average.position === 'inside'
              ? `평단가 ${brokerNumber(holding.average)}원 · 가장 가까운 호가에 점으로 표시`
              : `평단가 ${brokerNumber(holding.average)}원 · 보이는 호가 범위 밖`,
        }
      : undefined,
  ]

  function fail(text: string) {
    setNotice({ tone: 'error', text })
  }
  function request(side: Side, price: string) {
    setSelected(price)
    setNotice(undefined)
    if (!settings) return fail(settingsError ?? '주문 설정을 확인 중입니다.')
    const quantity = auto ? quantityAt(price) : manualQuantity
    if (auto && !quantity)
      return fail('최신 추정자산과 피라미딩 한도를 확인한 뒤 다시 시도해 주세요.')
    if (auto && quantity === '0')
      return fail('이 가격에서 자동 수량이 0주입니다. 추정자산과 피라미딩 비율을 확인해 주세요.')
    if (!DIGITS.test(quantity)) return fail('주문 수량을 1주 이상 입력해 주세요.')
    // The main process also re-checks the current buy conditions immediately before sending.
    const blocked = trading.data?.blocked?.[side]
    if (blocked && blocked.code !== 'BUY_OUTSIDE_WINDOW') return fail(blocked.message)
    if (disabled || Date.now() - Date.parse(fetchedAt) > 30_000)
      return fail('실시간 호가가 연결된 뒤 다시 주문해 주세요.')
    if (side === 'buy' && limit?.enabled) {
      if (maxAmount === undefined)
        return fail(
          `피라미딩 한도를 확인하지 못했습니다. ${limit.error ?? '잠시 후 다시 시도해 주세요.'}`,
        )
      const amount = BigInt(price) * BigInt(quantity)
      if (amount > maxAmount)
        return fail(
          `피라미딩 한도 초과 · 1회 최대 ${won(maxAmount)}(${limit.percent}%) · 이 가격 최대 ${brokerNumber(String(maxQuantity(price) ?? 0n))}주`,
        )
    }
    const order: StockOrder = {
      requestId: crypto.randomUUID(),
      symbol: state.symbol,
      side,
      venue: state.venue,
      price,
      quantity,
    }
    setReceipt(undefined)
    if (settings?.confirmOrders === false) void send({ kind: 'order', order, auto })
    else setPending({ kind: 'order', order, auto })
  }
  function requestCancel(side: Side, price: string) {
    const orders = (mine.get(`${side}:${price}`) ?? []).filter((order) => order.venue)
    if (!orders.length) return
    setNotice(undefined)
    setReceipt(undefined)
    const action: Pending = { kind: 'cancel', side, price, orders }
    if (settings?.confirmOrders === false) void send(action)
    else setPending(action)
  }
  async function send(action: Pending) {
    if (lock.current) return
    lock.current = true
    setSending(true)
    try {
      if (action.kind === 'order') {
        if (action.auto && action.order.side === 'buy') {
          const available = quantityAt(action.order.price)
          if (!available || BigInt(available) < BigInt(action.order.quantity)) {
            setPending(undefined)
            return fail('자동 수량이 변경되었습니다. 수량 확인 후 다시 주문해 주세요.')
          }
        }
        const result = await window.desktop.submitOrder(action.order).catch(
          (cause): OrderReceipt => ({
            status: 'rejected',
            message:
              cause instanceof Error
                ? cause.message.replace(
                    /^Error invoking remote method '[^']+': (?:Error|BrokerError): /,
                    '',
                  )
                : '주문 결과를 확인하지 못했습니다. 미체결 내역을 확인해 주세요.',
          }),
        )
        setReceipt(result)
        const label = `${action.order.side === 'buy' ? '매수' : '매도'} ${brokerNumber(action.order.quantity)}주 @ ${brokerNumber(action.order.price)}`
        setNotice({
          tone: result.status === 'accepted' ? 'ok' : 'error',
          text:
            result.status === 'accepted'
              ? `${label} 접수${result.orderNumber ? ` · ${result.orderNumber}` : ''}`
              : `${label} ${result.status === 'rejected' ? '거절' : '확인 필요'} · ${result.message}`,
        })
      } else {
        let failed = 0
        for (const order of action.orders) {
          const command: OrderChange = {
            kind: 'cancel',
            requestId: crypto.randomUUID(),
            symbol: state.symbol,
            venue: order.venue as OrderChange['venue'],
            originalOrderNumber: order.number,
            quantity: order.remaining,
          }
          const result = await window.desktop.submitOrder(command).catch(() => undefined)
          if (result?.status !== 'accepted') failed++
        }
        const text = `${brokerNumber(action.price)}원 ${action.side === 'buy' ? '매수' : '매도'} 미체결 ${action.orders.length}건 취소 요청`
        setReceipt({
          status: failed ? 'unknown' : 'accepted',
          message: failed ? `${failed}건은 접수를 확인하지 못했습니다.` : '취소가 접수되었습니다.',
        })
        setNotice({
          tone: failed ? 'error' : 'ok',
          text: failed ? `${text} · ${failed}건 확인 필요` : text,
        })
      }
    } finally {
      lock.current = false
      setSending(false)
      setRevision((value) => value + 1)
      if (settings?.confirmOrders === false) setPending(undefined)
    }
  }

  const current = Number(last)
  const change = base && current ? ((current - base) / base) * 100 : quote?.ratio
  const displayPrice = selected || last
  const quantity = auto ? quantityAt(displayPrice) : manualQuantity
  const autoHint = !strategy?.enabled
    ? '피라미딩 전략을 켜면 사용할 수 있습니다.'
    : !quantity
      ? '최신 추정자산과 피라미딩 한도, 현재가를 확인해 주세요.'
      : `${won(displayPrice)} 기준 · 전체 추정자산의 ${Number(Math.max(0, strategy.maxBuyPercent - 1).toFixed(1))}% 이내`
  return (
    <section aria-label="클릭 호가 주문" className="text-[11px] leading-4 tabular-nums">
      <div className="market-quote flex h-8 items-center gap-1.5 whitespace-nowrap">
        {sidebarQuotes ? (
          <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
            호가
            <span
              role="img"
              aria-label={status}
              title={status}
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                status === '실시간' ? 'bg-emerald-500' : 'bg-amber-500',
              )}
            />
            <span className={cn('text-[13px]', trendClass(change))}>{brokerNumber(last)}</span>
            <span className={cn('truncate text-[11px] font-medium', trendClass(change))}>
              {status !== '실시간'
                ? status
                : change == null
                  ? '—'
                  : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`}
            </span>
          </h3>
        ) : (
          <span className="text-muted-foreground">수량</span>
        )}
        <label
          className="ml-auto flex h-[22px] shrink-0 items-center gap-1 rounded-md border border-input px-1.5 focus-within:border-ring"
          title={auto ? autoHint : undefined}
        >
          <input
            id={`click-quantity-${state.symbol}`}
            aria-label="주문 수량"
            value={settings ? quantity : ''}
            placeholder="—"
            readOnly={auto || !settings}
            inputMode="numeric"
            onChange={(event) =>
              setManualQuantity(event.target.value.replace(/\D/g, '').slice(0, 9))
            }
            onFocus={(event) => event.target.select()}
            className="w-[62px] bg-transparent text-right text-xs font-medium tabular-nums outline-none"
          />
          <span className="text-[10px] text-muted-foreground">주</span>
        </label>
        <fieldset
          aria-label="수량 입력 방식"
          className="flex h-[22px] shrink-0 rounded-md bg-muted p-0.5 text-[10px] font-medium"
        >
          {(['auto', 'manual'] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={auto === (key === 'auto')}
              disabled={!settings || (key === 'auto' && !strategy?.enabled)}
              title={key === 'auto' ? autoHint : '수량 직접 입력'}
              onClick={() => {
                setMode(key)
                localStorage.setItem(MODE_KEY, key)
                setNotice(undefined)
              }}
              className="rounded-[4px] px-1.5 text-muted-foreground transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm disabled:opacity-40"
            >
              {key === 'auto' ? '자동' : '수동'}
            </button>
          ))}
        </fieldset>
      </div>
      <div
        className={cn(
          'overflow-hidden rounded-md border border-border/70',
          sidebarQuotes
            ? '[--levels:42px_minmax(0,1fr)_74px_minmax(0,1fr)_42px]'
            : '[--levels:48px_1fr_80px_1fr_48px]',
        )}
      >
        <div className="market-book-caption grid grid-cols-(--levels) border-b bg-muted/35 py-0.5 text-center text-[10px] text-muted-foreground">
          <span className="text-blue-600 dark:text-blue-400">매도</span>
          <span>잔량</span>
          <span>호가</span>
          <span>잔량</span>
          <span className="text-red-600 dark:text-red-400">매수</span>
        </div>
        <fieldset aria-label="10단 호가" className="m-0 min-w-0 border-0 p-0">
          {rows.map((row, index) => {
            const price = plain(row.price)
            const usable = DIGITS.test(price)
            const ask = row.side === 'ask'
            const width = `${Math.min(100, ((Math.abs(Number(row.quantity)) || 0) / maxRemaining) * 100)}%`
            const priceNumber = Number(price)
            const hits = usable ? marks.filter((mark) => mark.value === priceNumber) : []
            const atAverage = usable && average.price === priceNumber
            const tone = usable ? toneOf(priceNumber) : 'text-foreground'
            return (
              <div
                key={`${row.side}-${row.level}`}
                className={cn(
                  'market-level group grid grid-cols-(--levels)',
                  sidebarQuotes ? 'h-[18px]' : 'h-[22px]',
                  !ask && row.level === 1 && 'border-t border-border',
                  selected === price && usable && 'bg-muted/70',
                )}
              >
                <ClickCell
                  side="sell"
                  price={price}
                  usable={usable && !sending}
                  open={usable ? openQuantity('sell', price) : 0n}
                  onSelect={() => usable && setSelected(price)}
                  onOrder={() => request('sell', price)}
                  onCancel={() => requestCancel('sell', price)}
                />
                {ask ? (
                  <div className="relative flex items-center justify-end px-1.5">
                    <span
                      className="absolute inset-y-[3px] right-0 bg-blue-500/30 dark:bg-blue-400/40"
                      style={{ width }}
                    />
                    <span className="relative">{brokerNumber(row.quantity, true)}</span>
                  </div>
                ) : (
                  // Bottom-left: the latest trades, newest on top.
                  <div className="@container/trade flex min-w-0 items-center px-1.5">
                    <TradeCell
                      trade={trades[index - 10]}
                      waiting={index === 10 && !trades.length}
                    />
                  </div>
                )}
                <button
                  type="button"
                  disabled={!usable}
                  onClick={() => setSelected(price)}
                  aria-label={`${brokerNumber(price)}원 선택${hits.map((mark) => ` · ${mark.name}`).join('')}${atAverage ? ' · 평단가' : ''}`}
                  data-marks={hits.map((mark) => mark.key).join(' ') || undefined}
                  className={cn(
                    'relative border-x border-border/40 text-center font-semibold outline-offset-[-2px]',
                    ask ? 'bg-blue-500/[0.04]' : 'bg-red-500/[0.04]',
                    tone,
                    usable && price === last && 'ring-1 ring-inset ring-foreground/70',
                  )}
                >
                  {/* Nested boxes when one price is several of open/high/low. */}
                  {hits.map((mark, index) => (
                    <span
                      key={mark.key}
                      aria-hidden="true"
                      className={cn('pointer-events-none absolute rounded-[3px] border', mark.box)}
                      style={{ inset: 2 + index * 2 }}
                    />
                  ))}
                  {usable ? brokerNumber(price) : '—'}
                  {atAverage && (
                    <span
                      data-average-dot
                      aria-hidden="true"
                      title={`평단가 ${brokerNumber(holding?.average ?? '')}원`}
                      className="pointer-events-none absolute top-1/2 right-1 size-1.5 -translate-y-1/2 rounded-full bg-amber-500"
                    />
                  )}
                </button>
                {ask ? (
                  <div className="flex min-w-0 items-center px-1">
                    <InfoCell item={info[index]} />
                  </div>
                ) : (
                  <div className="relative flex items-center px-1.5">
                    <span
                      className="absolute inset-y-[3px] left-0 bg-red-500/30 dark:bg-red-400/40"
                      style={{ width }}
                    />
                    <span className="relative">{brokerNumber(row.quantity, true)}</span>
                  </div>
                )}
                <ClickCell
                  side="buy"
                  price={price}
                  usable={usable && !sending}
                  open={usable ? openQuantity('buy', price) : 0n}
                  onSelect={() => usable && setSelected(price)}
                  onOrder={() => request('buy', price)}
                  onCancel={() => requestCancel('buy', price)}
                />
              </div>
            )
          })}
        </fieldset>
        <div className="market-book-caption grid grid-cols-(--levels) border-t bg-muted/25 py-0.5 text-[10px]">
          <span />
          <span className="pr-1.5 text-right text-blue-600 dark:text-blue-400">
            {brokerNumber(data.tot_sel_req, true)}
          </span>
          <span className="text-center text-muted-foreground">총잔량</span>
          <span className="pl-1.5 text-red-600 dark:text-red-400">
            {brokerNumber(data.tot_buy_req, true)}
          </span>
          <span />
        </div>
      </div>

      {notice && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'mt-1.5 rounded-md px-2 py-1.5 text-[11px] leading-4',
            notice.tone === 'error'
              ? 'bg-destructive/8 text-destructive'
              : 'bg-muted text-foreground',
          )}
        >
          {notice.text}
        </p>
      )}
      {settingsError && (
        <p role="alert" className="mt-1 text-destructive">
          {settingsError}
        </p>
      )}
      {trading.error && <p className="mt-1 text-[10px] text-destructive">{trading.error}</p>}
      {(trading.data?.blocked?.buy || trading.data?.blocked?.sell) && (
        <p
          data-testid="order-rules"
          className="mt-1 text-[10px] leading-4 text-amber-700 dark:text-amber-400"
        >
          {[
            trading.data.blocked.buy &&
              `매수 불가 · ${trading.data.blocked.buy.message.replace(/^매매원칙 위반: /, '')}`,
            trading.data.blocked.sell &&
              `매도 불가 · ${trading.data.blocked.sell.message.replace(/^매매원칙 위반: /, '')}`,
          ]
            .filter(Boolean)
            .join(' / ')}
        </p>
      )}

      <Dialog.Root
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open && !lock.current) setPending(undefined)
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px]" />
          <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[min(340px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border bg-background p-5 shadow-xl">
            {pending && (
              <ConfirmBody
                pending={pending}
                name={state.name || state.symbol}
                venue={state.venue === 'SOR' ? '통합' : state.venue}
                receipt={receipt}
                sending={sending}
                onConfirm={() => void send(pending)}
              />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
}

const VI_BASIS = { auction: 'VI 단일가', open: 'KRX 시가', close: '전일종가' } as const
/** KST HHmmss now. */
function kstClock() {
  return new Date(Date.now() + 9 * 3_600_000).toISOString().slice(11, 19).replaceAll(':', '')
}
/** HHmmss as HH:MM (or HH:MM:SS). */
function clock(time: string, seconds = false) {
  return `${time.slice(0, 2)}:${time.slice(2, 4)}${seconds ? `:${time.slice(4, 6)}` : ''}`
}

type InfoItem = {
  key: string
  label: string
  labelClass?: string
  value: string
  valueClass?: string
  title?: string
}
function InfoCell({ item }: { item?: InfoItem }) {
  if (!item) return null
  return (
    <span
      data-info={item.key}
      title={item.title}
      className="flex w-full min-w-0 items-baseline justify-between gap-0.5 text-[10px] whitespace-nowrap"
    >
      <span className={cn('shrink-0', item.labelClass ?? 'text-muted-foreground')}>
        {item.label}
      </span>
      {/* 7-digit prices step down a size to stay on one line. */}
      <span
        className={cn(
          'min-w-0 overflow-hidden',
          item.value.length > 7 ? 'text-[10px]' : 'text-[11px]',
          item.valueClass,
        )}
      >
        {item.value}
      </span>
    </span>
  )
}

function TradeCell({ trade, waiting }: { trade?: MarketTrade; waiting: boolean }) {
  if (!trade)
    return waiting ? (
      <span className="w-full text-center text-[10px] text-muted-foreground">체결 대기</span>
    ) : null
  const side = trade.direction === 'buy' ? '매수' : trade.direction === 'sell' ? '매도' : ''
  return (
    <span
      data-trade={trade.direction}
      title={`${clock(trade.time, true)} · ${brokerNumber(trade.price)}원 · ${brokerNumber(trade.quantity)}주${side ? ` ${side}체결` : ''}`}
      className="flex w-full min-w-0 items-baseline justify-between gap-1 whitespace-nowrap"
    >
      {/* The price only where it fits next to the size. */}
      <span className="hidden text-[10px] text-muted-foreground @min-[84px]/trade:inline">
        {brokerNumber(trade.price)}
      </span>
      <span
        className={cn(
          'ml-auto',
          trade.direction === 'buy'
            ? 'text-red-600 dark:text-red-400'
            : trade.direction === 'sell'
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-foreground',
        )}
      >
        {brokerNumber(trade.quantity)}
      </span>
    </span>
  )
}

function ClickCell({
  side,
  price,
  usable,
  open,
  onSelect,
  onOrder,
  onCancel,
}: {
  side: Side
  price: string
  usable: boolean
  open: bigint
  onSelect: () => void
  onOrder: () => void
  onCancel: () => void
}) {
  const buy = side === 'buy'
  return (
    <div
      className={cn(
        'relative flex items-center justify-center',
        buy ? 'bg-red-500/[0.07]' : 'bg-blue-500/[0.07]',
      )}
    >
      <button
        type="button"
        disabled={!usable}
        aria-label={`${brokerNumber(price)}원 ${buy ? '매수' : '매도'} (더블클릭)`}
        title={`더블클릭: ${brokerNumber(price)}원 ${buy ? '매수' : '매도'}`}
        onClick={onSelect}
        onDoubleClick={onOrder}
        className={cn(
          'absolute inset-0 transition-colors outline-offset-[-2px] select-none disabled:cursor-default',
          buy ? 'hover:bg-red-500/20' : 'hover:bg-blue-500/20',
        )}
      />
      {open > 0n ? (
        <span
          className={cn(
            'pointer-events-none relative rounded-sm px-1 text-[10px] font-semibold text-white',
            buy ? 'bg-red-600' : 'bg-blue-600',
          )}
        >
          {brokerNumber(open.toString())}
        </span>
      ) : (
        <span
          className={cn(
            'pointer-events-none relative text-[10px] font-medium opacity-0 group-hover:opacity-60',
            buy ? 'text-red-600 dark:text-red-400' : 'text-blue-600 dark:text-blue-400',
          )}
        >
          {buy ? '매수' : '매도'}
        </span>
      )}
      {open > 0n && (
        <button
          type="button"
          aria-label={`${brokerNumber(price)}원 ${buy ? '매수' : '매도'} 미체결 취소`}
          title="미체결 취소"
          onClick={onCancel}
          className="absolute top-0 right-0 hidden size-3.5 items-center justify-center rounded-bl-sm bg-foreground/70 text-background group-hover:flex"
        >
          <X className="size-2.5" />
        </button>
      )}
    </div>
  )
}

function ConfirmBody({
  pending,
  name,
  venue,
  receipt,
  sending,
  onConfirm,
}: {
  pending: Pending
  name: string
  venue: string
  receipt?: OrderReceipt
  sending: boolean
  onConfirm: () => void
}) {
  const order = pending.kind === 'order' ? pending.order : undefined
  const buy = order ? order.side === 'buy' : pending.kind === 'cancel' && pending.side === 'buy'
  const title = order ? `${buy ? '매수' : '매도'} 주문` : `${buy ? '매수' : '매도'} 미체결 취소`
  return (
    <>
      <Dialog.Title className="text-base font-semibold">
        {receipt
          ? receipt.status === 'accepted'
            ? '접수되었습니다'
            : receipt.status === 'rejected'
              ? '거절되었습니다'
              : '접수 확인 필요'
          : title}
      </Dialog.Title>
      <Dialog.Description className="mt-0.5 text-xs text-muted-foreground">
        실전 계좌 · {venue} · 지정가
      </Dialog.Description>
      {!sending && (
        <Dialog.Close
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-3 right-3"
              aria-label="주문 확인창 닫기"
            />
          }
        >
          <X className="size-4" />
        </Dialog.Close>
      )}
      <p className="mt-4 text-sm font-semibold">{name}</p>
      <dl className="my-4 space-y-2 text-sm tabular-nums">
        {order ? (
          <>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">가격</dt>
              <dd>{won(order.price)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">수량</dt>
              <dd>{brokerNumber(order.quantity)}주</dd>
            </div>
            <div className="flex justify-between border-t pt-2">
              <dt className="text-muted-foreground">금액</dt>
              <dd className="font-semibold">{won(BigInt(order.price) * BigInt(order.quantity))}</dd>
            </div>
          </>
        ) : (
          pending.kind === 'cancel' && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{won(pending.price)}</dt>
              <dd>
                {pending.orders.length}건 ·{' '}
                {brokerNumber(
                  pending.orders.reduce((sum, item) => sum + BigInt(item.remaining), 0n).toString(),
                )}
                주
              </dd>
            </div>
          )
        )}
      </dl>
      {receipt ? (
        <div role="status" className="space-y-3 text-xs leading-5">
          <p>{receipt.message}</p>
          {receipt.orderNumber && (
            <p className="flex items-center gap-1 font-medium">
              <Check className="size-3.5" />
              주문번호 {receipt.orderNumber}
            </p>
          )}
          <Dialog.Close render={<Button className="w-full" variant="outline" />}>닫기</Dialog.Close>
        </div>
      ) : (
        <Button
          disabled={sending}
          onClick={onConfirm}
          className={cn(
            'w-full text-white',
            buy ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700',
          )}
        >
          {sending ? (
            <>
              <LoaderCircle className="size-4 animate-spin" />
              전송 중…
            </>
          ) : (
            title
          )}
        </Button>
      )}
    </>
  )
}
