import type {
  GlobalKind,
  GlobalMarketItem,
  GlobalMarketState,
  GlobalRegion,
} from '../shared/market-context.ts'

type Row = Record<string, unknown>
type Fetcher = typeof fetch

/** Display order, Korean names and grouping. Provider codes come from Naver Securities. */
export const GLOBAL_CATALOG: {
  id: string
  name: string
  region: GlobalRegion
  kind: GlobalKind
}[] = [
  { id: 'KOSPI', name: '코스피', region: 'korea', kind: 'index' },
  { id: 'KOSDAQ', name: '코스닥', region: 'korea', kind: 'index' },
  { id: 'KPI200', name: '코스피200', region: 'korea', kind: 'index' },
  { id: 'FUT', name: '코스피200 선물', region: 'korea', kind: 'futures' },
  { id: '.DJI', name: '다우존스', region: 'us', kind: 'index' },
  { id: '.INX', name: 'S&P 500', region: 'us', kind: 'index' },
  { id: '.IXIC', name: '나스닥 종합', region: 'us', kind: 'index' },
  { id: '.NDX', name: '나스닥 100', region: 'us', kind: 'index' },
  { id: '.SOX', name: '필라델피아 반도체', region: 'us', kind: 'index' },
  { id: '.VIX', name: 'VIX', region: 'us', kind: 'index' },
  { id: 'EScv1', name: 'S&P 500 선물', region: 'us', kind: 'futures' },
  { id: 'NQcv1', name: '나스닥 100 선물', region: 'us', kind: 'futures' },
  { id: 'YMcv1', name: '다우 선물', region: 'us', kind: 'futures' },
  { id: 'RTYcv1', name: '러셀 2000 선물', region: 'us', kind: 'futures' },
  { id: '.N225', name: '니케이 225', region: 'asia', kind: 'index' },
  { id: 'SSIcm1', name: '니케이 225 선물', region: 'asia', kind: 'futures' },
  { id: '.SSEC', name: '상해종합', region: 'asia', kind: 'index' },
  { id: 'SFCc1', name: 'China A50 선물', region: 'asia', kind: 'futures' },
  { id: '.HSI', name: '항셍', region: 'asia', kind: 'index' },
  { id: 'HSIc1', name: '항셍 선물', region: 'asia', kind: 'futures' },
  { id: '.TWII', name: '대만 가권', region: 'asia', kind: 'index' },
  { id: '.GDAXI', name: '독일 DAX', region: 'europe', kind: 'index' },
  { id: '.FTSE', name: '영국 FTSE 100', region: 'europe', kind: 'index' },
  { id: '.FCHI', name: '프랑스 CAC 40', region: 'europe', kind: 'index' },
  { id: '.STOXX50E', name: '유로스톡스 50', region: 'europe', kind: 'index' },
  { id: 'FX_USDKRW', name: '원/달러', region: 'macro', kind: 'fx' },
  { id: 'FX_JPYKRW', name: '원/100엔', region: 'macro', kind: 'fx' },
  { id: 'FX_EURKRW', name: '원/유로', region: 'macro', kind: 'fx' },
  { id: '.DXY', name: '달러인덱스', region: 'macro', kind: 'fx' },
  { id: 'CLcv1', name: 'WTI 원유', region: 'macro', kind: 'commodity' },
  { id: 'GCcv1', name: '국제 금', region: 'macro', kind: 'commodity' },
  { id: 'US10YT=RR', name: '미국 국채 10년', region: 'macro', kind: 'rate' },
]
const CATALOG = new Map(GLOBAL_CATALOG.map((item) => [item.id, item]))
const codes = (region: GlobalRegion[], kind: GlobalKind) =>
  GLOBAL_CATALOG.filter((item) => region.includes(item.region) && item.kind === kind)
    .map((item) => item.id)
    .join(',')

export const GLOBAL_SOURCES: { id: string; url: string; rows: (body: unknown) => Row[] }[] = [
  {
    id: 'korea-index',
    url: 'https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ,KPI200',
    rows: (body) => list((body as Row)?.datas),
  },
  {
    id: 'world-index',
    url: `https://polling.finance.naver.com/api/realtime/worldstock/index/${codes(['us', 'asia', 'europe'], 'index')}`,
    rows: (body) => list((body as Row)?.datas),
  },
  {
    id: 'world-futures',
    url: `https://polling.finance.naver.com/api/realtime/worldstock/futures/${codes(['us', 'asia'], 'futures')}`,
    rows: (body) => list((body as Row)?.datas),
  },
  {
    id: 'korea-futures',
    url: 'https://api.stock.naver.com/futures/nation/KOR',
    rows: (body) => list(body),
  },
  {
    id: 'macro',
    url: 'https://api.stock.naver.com/marketindex/majors/part1',
    rows: (body) => [...list((body as Row)?.majors), ...list((body as Row)?.exchange)],
  },
]

function list(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('시장 지표 응답 형식이 올바르지 않습니다.')
  return value.filter((row): row is Row => !!row && typeof row === 'object')
}
function number(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.replaceAll(',', '').trim()
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null
  return Number(text)
}
function object(value: unknown): Row {
  return value && typeof value === 'object' ? (value as Row) : {}
}

/** Converts one Naver index/futures/market-indicator row into a catalog item. */
export function parseGlobalRow(row: Row, collectedAt: string): GlobalMarketItem | undefined {
  const id = String(row.reutersCode ?? row.itemCode ?? '')
  const entry = CATALOG.get(id)
  if (!entry) return undefined
  const direction = String(
    object(row.compareToPreviousPrice).code ?? object(row.fluctuationsType).code ?? '',
  )
  const falling = direction === '4' || direction === '5'
  const signed = (value: number | null) => (value !== null && falling && value > 0 ? -value : value)
  const traded = typeof row.localTradedAt === 'string' ? Date.parse(row.localTradedAt) : Number.NaN
  const delay = number(
    row.delayTime ?? object(row.stockExchangeType).delayTime ?? object(row.futuresType).delayTime,
  )
  const status = String(row.marketStatus ?? '').toUpperCase()
  return {
    ...entry,
    price: number(row.closePriceRaw ?? row.closePrice),
    change: signed(
      number(
        row.compareToPreviousClosePriceRaw ?? row.compareToPreviousClosePrice ?? row.fluctuations,
      ),
    ),
    ratio: signed(number(row.fluctuationsRatioRaw ?? row.fluctuationsRatio)),
    status: status === 'OPEN' ? 'open' : status === 'CLOSE' ? 'closed' : 'unknown',
    tradedAt: Number.isFinite(traded) ? new Date(traded).toISOString() : null,
    delayMinutes: delay !== null && delay >= 0 ? delay : 0,
    collectedAt,
  }
}

/** Polls a fixed set of world indices, futures and macro indicators every few seconds. */
export class GlobalMarketService {
  private state: GlobalMarketState
  private items = new Map<string, GlobalMarketItem>()
  private timer?: ReturnType<typeof setInterval>
  private running?: Promise<void>
  private blockedUntil = 0
  private disposed = false
  private controller = new AbortController()
  private fetcher: Fetcher
  private changed: (state: GlobalMarketState) => void
  private now: () => number
  constructor(
    changed: (state: GlobalMarketState) => void,
    fetcher: Fetcher = fetch,
    now: () => number = Date.now,
    intervalMs = 5000,
  ) {
    this.changed = changed
    this.fetcher = fetcher
    this.now = now
    this.state = { revision: 0, intervalMs, items: [] }
  }
  start() {
    this.timer = setInterval(() => void this.refresh(), this.state.intervalMs)
    this.timer.unref()
    void this.refresh()
  }
  snapshot() {
    return structuredClone(this.state)
  }
  refresh(): Promise<void> {
    if (this.running || this.disposed) return this.running ?? Promise.resolve()
    if (this.now() < this.blockedUntil) return Promise.resolve()
    this.running = this.collect().finally(() => {
      this.running = undefined
    })
    return this.running
  }
  private async collect() {
    const collectedAt = new Date(this.now()).toISOString()
    const failures: string[] = []
    await Promise.all(
      GLOBAL_SOURCES.map(async (source) => {
        try {
          const response = await this.fetcher(source.url, {
            headers: { 'User-Agent': 'ATS-Desktop/0.1 MarketIndex' },
            redirect: 'error',
            signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(4000)]),
          })
          if (!response.ok) {
            await response.body?.cancel()
            if (response.status === 403 || response.status === 429)
              this.blockedUntil = Math.max(this.blockedUntil, this.now() + 60_000)
            throw new Error(`HTTP ${response.status}`)
          }
          const text = await response.text()
          if (text.length > 2_000_000) throw new Error('응답이 너무 큽니다.')
          for (const row of source.rows(JSON.parse(text))) {
            const item = parseGlobalRow(row, collectedAt)
            if (item) this.items.set(item.id, item)
          }
        } catch (error) {
          if (!this.controller.signal.aborted)
            failures.push(`${source.id}: ${error instanceof Error ? error.message : '실패'}`)
        }
      }),
    )
    if (this.disposed) return
    this.state.items = GLOBAL_CATALOG.flatMap((entry) => {
      const item = this.items.get(entry.id)
      return item ? [item] : []
    })
    if (failures.length < GLOBAL_SOURCES.length) this.state.updatedAt = collectedAt
    this.state.error = failures.length
      ? `일부 시장 지표를 갱신하지 못했습니다 (${failures.join(', ')}). 이전 값을 유지합니다.`
      : undefined
    this.state.revision++
    this.changed(this.snapshot())
  }
  dispose() {
    this.disposed = true
    clearInterval(this.timer)
    this.controller.abort()
  }
}
