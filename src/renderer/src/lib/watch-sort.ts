/** One watchlist or candidate row with the numbers the list can sort and filter by. */
export interface WatchRow {
  symbol: string
  name: string
  /** Watchlist: when it was added. */
  addedAt?: string
  /** Candidates: latest rank (absent when out of the top 5), best rank, polls seen, first/last seen. */
  rank?: number
  bestRank?: number
  hits?: number
  firstSeenAt?: string
  lastSeenAt?: string
  /** Change versus the previous close, percent. */
  ratio: number | null
  /** Today's trade value (won). */
  tradeValue: number | null
  /** Today's highest 3-minute trade value (won, estimated). */
  peak: number | null
  /** Price versus the all-time high, percent (0 = at the high). */
  fromHigh: number | null
  /** On the watchlist (for candidates). */
  picked?: boolean
  /** Ready list: attention score of the latest AI analysis. */
  score?: number | null
  /** Ready list: when its latest anomaly fired today (ISO). */
  signalAt?: string
  buyStatus?: import('../../../shared/ready-buy').ReadyBuyStatus
}

export type WatchSort =
  | 'default'
  | 'tradeValue'
  | 'peak'
  | 'ratioDesc'
  | 'ratioAsc'
  | 'fromHigh'
  | 'hits'
  | 'lastSeen'
  | 'firstSeen'
  | 'name'
  | 'score'
  | 'signal'
export type WatchFilter =
  | 'all'
  | 'up'
  | 'down'
  | 'unpicked'
  | 'ranked'
  | 'signaled'
  | 'passed'
  | 'unset'

export const WATCH_SORTS: { value: WatchSort; label: string }[] = [
  { value: 'default', label: '등록한 순' },
  { value: 'tradeValue', label: '거래대금 많은 순' },
  { value: 'peak', label: '3분 최고 거래대금 순' },
  { value: 'ratioDesc', label: '등락률 높은 순' },
  { value: 'ratioAsc', label: '등락률 낮은 순' },
  { value: 'fromHigh', label: '역사적 고점에 가까운 순' },
  { value: 'name', label: '이름 순' },
]
export const READY_SORTS: { value: WatchSort; label: string }[] = [
  { value: 'default', label: '등록한 순' },
  { value: 'signal', label: '최근 특이점 순' },
  { value: 'score', label: 'AI 점수 높은 순' },
  { value: 'tradeValue', label: '거래대금 많은 순' },
  { value: 'peak', label: '3분 최고 거래대금 순' },
  { value: 'ratioDesc', label: '등락률 높은 순' },
  { value: 'ratioAsc', label: '등락률 낮은 순' },
  { value: 'fromHigh', label: '역사적 고점에 가까운 순' },
  { value: 'name', label: '이름 순' },
]
export const CANDIDATE_SORTS: { value: WatchSort; label: string }[] = [
  { value: 'default', label: '현재 순위 순' },
  { value: 'tradeValue', label: '거래대금 많은 순' },
  { value: 'peak', label: '3분 최고 거래대금 순' },
  { value: 'ratioDesc', label: '등락률 높은 순' },
  { value: 'ratioAsc', label: '등락률 낮은 순' },
  { value: 'hits', label: '포착 많은 순' },
  { value: 'lastSeen', label: '최근 포착 순' },
  { value: 'firstSeen', label: '먼저 포착된 순' },
  { value: 'name', label: '이름 순' },
]
export const WATCH_FILTERS: { value: WatchFilter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'up', label: '상승 종목만' },
  { value: 'down', label: '하락 종목만' },
]
export const READY_FILTERS: { value: WatchFilter; label: string }[] = [
  ...WATCH_FILTERS,
  { value: 'passed', label: '당일 매수 조건 충족' },
  { value: 'unset', label: '당일 매수 조건 미설정' },
  { value: 'signaled', label: '오늘 특이점 발생' },
]
export const CANDIDATE_FILTERS: { value: WatchFilter; label: string }[] = [
  ...WATCH_FILTERS,
  { value: 'ranked', label: '지금 5위 안만' },
  { value: 'unpicked', label: '관심종목 제외' },
]

/** Descending by a number; rows without one go last. */
const desc = (a: number | null | undefined, b: number | null | undefined) =>
  (b ?? Number.NEGATIVE_INFINITY) - (a ?? Number.NEGATIVE_INFINITY) || 0
const asc = (a: number | null | undefined, b: number | null | undefined) =>
  (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY) || 0

function defaultOrder(a: WatchRow, b: WatchRow) {
  // Candidates: current rank, then best rank, then most recently seen. Watchlist: added order.
  if (a.bestRank !== undefined || b.bestRank !== undefined)
    return (
      asc(a.rank ?? 99, b.rank ?? 99) ||
      asc(a.bestRank, b.bestRank) ||
      (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '')
    )
  return (a.addedAt ?? '').localeCompare(b.addedAt ?? '')
}

/** Filtered and sorted copy; ties keep the default order. */
export function arrangeRows(rows: WatchRow[], sort: WatchSort, filter: WatchFilter) {
  const kept = rows.filter((row) =>
    filter === 'up'
      ? (row.ratio ?? 0) > 0
      : filter === 'down'
        ? (row.ratio ?? 0) < 0
        : filter === 'unpicked'
          ? !row.picked
          : filter === 'ranked'
            ? row.rank !== undefined
            : filter === 'signaled'
              ? row.signalAt !== undefined
              : filter === 'passed' || filter === 'unset'
                ? row.buyStatus === filter
                : true,
  )
  const compare = (a: WatchRow, b: WatchRow) => {
    switch (sort) {
      case 'tradeValue':
        return desc(a.tradeValue, b.tradeValue)
      case 'peak':
        return desc(a.peak, b.peak)
      case 'ratioDesc':
        return desc(a.ratio, b.ratio)
      case 'ratioAsc':
        return asc(a.ratio, b.ratio)
      case 'fromHigh':
        return desc(a.fromHigh, b.fromHigh)
      case 'hits':
        return desc(a.hits, b.hits)
      case 'lastSeen':
        return (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '')
      case 'firstSeen':
        return (a.firstSeenAt ?? '￿').localeCompare(b.firstSeenAt ?? '￿')
      case 'name':
        return a.name.localeCompare(b.name, 'ko')
      case 'score':
        return desc(a.score, b.score)
      case 'signal':
        return (b.signalAt ?? '').localeCompare(a.signalAt ?? '')
      default:
        return 0
    }
  }
  return kept.sort((a, b) => compare(a, b) || defaultOrder(a, b))
}

/** Saved sort and filter of one list; unknown values fall back to the defaults. */
export function readArrangement(
  text: string | null,
  sorts: { value: WatchSort }[],
  filters: { value: WatchFilter }[],
): { sort: WatchSort; filter: WatchFilter } {
  let value: { sort?: unknown; filter?: unknown } = {}
  try {
    value = JSON.parse(text ?? '{}') ?? {}
  } catch {
    // Damaged value: defaults.
  }
  return {
    sort: sorts.some((item) => item.value === value.sort) ? (value.sort as WatchSort) : 'default',
    filter: filters.some((item) => item.value === value.filter)
      ? (value.filter as WatchFilter)
      : 'all',
  }
}

/** "12.3억" / "4,560만" / "980" won, short for table cells. */
export function shortWon(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}조`
  if (value >= 1e8)
    return `${(value / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: value >= 1e10 ? 0 : 1 })}억`
  if (value >= 1e4) return `${Math.round(value / 1e4).toLocaleString('ko-KR')}만`
  return Math.round(value).toLocaleString('ko-KR')
}

/** "09:03~09:06" for a peak bucket starting at YYYYMMDDHHmm. */
export function peakRange(time: string, size: number) {
  const start = Number(time.slice(8, 10)) * 60 + Number(time.slice(10, 12))
  const clock = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  return `${clock(start)}~${clock(start + size)}`
}
