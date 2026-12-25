import type { AccountSnapshot } from '../shared/account.ts'
import {
  aggregateMinuteBars,
  type ContextMode,
  type ContextSettings,
  type GlobalMarketItem,
  type GlobalMarketState,
  type MinuteBar,
  type MinuteDetail,
  type MinutePeak,
  type MinuteSize,
  mentionsWatchlist,
  type WatchDailyStats,
} from '../shared/market-context.ts'
import { readyBuyDescription } from '../shared/ready-buy.ts'
import type { StockQuote, StockQuotesResult } from '../shared/stock-cache.ts'
import {
  DEFAULT_TRADING_SETTINGS,
  type TradingSettingsInput,
  tradingRuleLines,
} from '../shared/trading-settings.ts'
import type { WatchState } from '../shared/watchlist.ts'

export interface ContextSources {
  watchlist: () => WatchState | undefined
  quotes: (codes: string[]) => StockQuotesResult | undefined
  stats: () => Record<string, WatchDailyStats>
  minutes: (code: string) => MinuteBar[]
  /** Today's highest 3-minute trade value per code (watchlist and candidates). */
  peaks?: () => Record<string, MinutePeak>
  global: () => GlobalMarketState | undefined
  /** Order rules the app enforces (symbol scope, buy blackout, pyramiding). */
  tradingRules?: () => TradingSettingsInput | undefined
  /** Kiwoom account snapshot refreshed every 10 seconds. */
  account?: () => AccountSnapshot | undefined
  now?: () => number
}
type Section =
  | 'principles'
  | 'marketNote'
  | 'globalMarket'
  | 'stocks'
  | 'candidates'
  | 'holdings'
  | 'trades'
  | 'ranking'
interface Plan {
  sections: Set<Section>
  comments: boolean
  quotes: boolean
  dailyStats: boolean
  minutes: MinuteDetail
  minuteSize: MinuteSize
}

const number = (value: number | null | undefined, digits = 0) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('ko-KR', { maximumFractionDigits: digits })
const signed = (value: number | null | undefined, digits = 2, unit = '%') =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : `${value > 0 ? '+' : ''}${value.toFixed(digits)}${unit}`
function won(value: number | null | undefined) {
  if (value === null || value === undefined) return '—'
  if (Math.abs(value) >= 1e12) return `${(value / 1e12).toFixed(2)}조원`
  if (Math.abs(value) >= 1e8) return `${Math.round(value / 1e8).toLocaleString('ko-KR')}억원`
  return `${number(value)}원`
}
function kst(iso?: string | null, seconds = true) {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hour12: false,
  })
}
const date = (value?: string) =>
  value ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : '—'
const clock = (time: string) => `${time.slice(8, 10)}:${time.slice(10, 12)}`
/** "12.3억원(09:03~09:06)" for a trade-value peak bucket. */
function peakText(peak: MinutePeak) {
  const start = Number(peak.time.slice(8, 10)) * 60 + Number(peak.time.slice(10, 12))
  const end = start + peak.size
  const hhmm = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  return `${won(peak.value)}(${hhmm(start)}~${hhmm(end)})`
}

/** Summary of today's integrated 1-minute bars for prompts. */
export function summarizeMinutes(bars: MinuteBar[]) {
  if (!bars.length) return undefined
  let high = bars[0]
  let low = bars[0]
  let busiest = bars[0]
  let volume = 0
  let weighted = 0
  for (const bar of bars) {
    if (bar.high > high.high) high = bar
    if (bar.low < low.low) low = bar
    if (bar.volume > busiest.volume) busiest = bar
    volume += bar.volume
    weighted += bar.close * bar.volume
  }
  const last = bars[bars.length - 1]
  // Close-to-close change versus the last bar at or before N minutes ago (bars can skip minutes).
  const change = (minutes: number) => {
    const cutoff = shiftMinutes(last.time, -minutes)
    const base = bars.findLast((bar) => bar.time <= cutoff)
    return base?.close ? (last.close / base.close - 1) * 100 : null
  }
  return {
    count: bars.length,
    first: bars[0].time,
    last: last.time,
    forming: !last.complete,
    open: bars[0].open,
    high: { price: high.high, time: high.time },
    low: { price: low.low, time: low.time },
    close: last.close,
    volume,
    vwap: volume ? weighted / volume : null,
    change5: change(5),
    change30: change(30),
    busiest: { time: busiest.time, volume: busiest.volume, close: busiest.close },
  }
}
function shiftMinutes(time: string, minutes: number) {
  const value =
    Date.parse(
      `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}T${time.slice(8, 10)}:${time.slice(10, 12)}:00Z`,
    ) +
    minutes * 60_000
  return new Date(value).toISOString().replace(/\D/g, '').slice(0, 14)
}

const REGION: Record<GlobalMarketItem['region'], string> = {
  korea: '국내',
  us: '미국',
  asia: '아시아',
  europe: '유럽',
  macro: '환율·원자재·금리',
}

/** World indices, futures and macro indicators as one prompt section. */
export function globalMarketText(global: GlobalMarketState) {
  const lines = [`## 세계 시장 지수·선물 (네이버, ${kst(global.updatedAt)} 수신)`]
  for (const region of Object.keys(REGION) as GlobalMarketItem['region'][]) {
    const items = global.items.filter((item) => item.region === region)
    if (!items.length) continue
    lines.push(
      `- ${REGION[region]}: ${items
        .map(
          (item) =>
            `${item.name} ${number(item.price, 4)} (${signed(item.ratio)}${item.status === 'open' ? ', 장중' : item.status === 'closed' ? ', 마감' : ''}${item.delayMinutes ? `, ${item.delayMinutes}분 지연` : ''}, ${kst(item.tradedAt, false)})`,
        )
        .join(' · ')}`,
    )
  }
  if (global.error) lines.push(`- 주의: ${global.error}`)
  return lines.join('\n')
}

/** Builds the reference text the user configured for watchlist questions and chat prompts. */
export class AiContext {
  private sources: ContextSources
  constructor(sources: ContextSources) {
    this.sources = sources
  }
  private now() {
    return this.sources.now?.() ?? Date.now()
  }
  private plan(settings: ContextSettings, watchlist: boolean): Plan {
    const sections = new Set<Section>()
    const include = settings.include
    if (watchlist) {
      if (include.principles) sections.add('principles')
      if (include.marketNote) sections.add('marketNote')
      if (include.globalMarket) sections.add('globalMarket')
      sections.add('stocks')
      if (include.candidates) sections.add('candidates')
      if (include.ranking) sections.add('ranking')
      if (include.holdings) sections.add('holdings')
      if (include.trades) sections.add('trades')
    }
    if (settings.attach.principles && !watchlist) sections.add('principles')
    if (settings.attach.globalMarket && !watchlist) sections.add('globalMarket')
    return {
      sections,
      comments: include.comments,
      quotes: include.quotes,
      dailyStats: include.dailyStats,
      minutes: include.minutes,
      minuteSize: include.minuteSize,
    }
  }

  /** Full watchlist context (CLI/skill) or the always-attached general context. */
  build(mode: ContextMode) {
    const state = this.sources.watchlist()
    if (!state) throw new Error('관심종목 정보가 아직 준비되지 않았습니다.')
    return this.render(state, this.plan(state.context, mode === 'watchlist'), mode)
  }

  /** Attachment for one chat message, or undefined when nothing applies. */
  attachment(message: string) {
    const state = this.sources.watchlist()
    if (!state) return undefined
    const result = this.attach(state, mentionsWatchlist(message, state.stocks))
    return result.labels.length ? result : undefined
  }
  /** What a watchlist question or a general question would receive right now. */
  preview(mode: ContextMode) {
    const state = this.sources.watchlist()
    if (!state) throw new Error('관심종목 정보가 아직 준비되지 않았습니다.')
    return this.attach(state, mode === 'watchlist')
  }
  private attach(state: WatchState, aboutWatchlist: boolean) {
    const watchlist = state.context.attach.watchlistOnMention && aboutWatchlist
    const plan = this.plan(state.context, watchlist)
    // Watchlist questions still receive the always-on items.
    if (state.context.attach.principles) plan.sections.add('principles')
    if (state.context.attach.globalMarket) plan.sections.add('globalMarket')
    return this.render(state, plan, watchlist ? 'watchlist' : 'general')
  }

  private render(state: WatchState, plan: Plan, mode: ContextMode) {
    const generatedAt = new Date(this.now()).toISOString()
    const parts: string[] = []
    const labels: string[] = []
    const data: Record<string, unknown> = { mode, generatedAt, settings: state.context }
    const rules = plan.sections.has('principles')
      ? tradingRuleLines(
          this.sources.tradingRules?.() ?? DEFAULT_TRADING_SETTINGS,
          state.stocks.some((stock) => stock.tier === 'ready'),
        )
      : []
    if (plan.sections.has('principles') && (state.principles.text.trim() || rules.length)) {
      labels.push('매매원칙')
      data.principles = state.principles
      data.tradingRules = rules
      const body = [
        state.principles.text.trim(),
        rules.length
          ? `### 앱이 강제하는 주문 조건 (어기는 주문은 전송 전에 거절됩니다)\n${rules.map((line) => `- ${line}`).join('\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n')
      parts.push(
        `## 매매원칙 (최우선 판단 기준${state.principles.text.trim() ? ` · ${kst(state.principles.updatedAt, false)} 작성` : ''})\n${body}`,
      )
    }
    if (plan.sections.has('marketNote') && state.marketNote.text.trim()) {
      labels.push('시장 메모')
      data.marketNote = state.marketNote
      parts.push(
        `## 내 시장 메모 (${kst(state.marketNote.updatedAt, false)} 작성)\n${state.marketNote.text.trim()}`,
      )
    }
    if (plan.sections.has('globalMarket')) {
      const global = this.sources.global()
      if (global?.items.length) {
        labels.push('세계 시장')
        data.globalMarket = global
        parts.push(this.globalText(global))
      }
    }
    if (plan.sections.has('stocks')) {
      labels.push(`관심종목 ${state.stocks.length}종목`)
      const { text, rows } = this.stocksText(state, plan)
      data.stocks = rows
      parts.push(text)
    }
    if (plan.sections.has('holdings') || plan.sections.has('trades')) {
      const account = this.sources.account?.()
      data.account = account ?? null
      if (plan.sections.has('holdings')) {
        labels.push('보유종목')
        parts.push(this.holdingsText(account))
      }
      if (plan.sections.has('trades')) {
        labels.push('오늘 매매')
        parts.push(this.tradesText(account))
      }
    }
    if (plan.sections.has('ranking')) {
      labels.push('조회순위')
      data.ranking = state.ranking ?? null
      const ranking = state.ranking
      parts.push(
        `## 실시간 종목조회순위 (키움 ka00198 · 30초 구분 · 30초마다 수신${ranking ? ` · ${kst(ranking.checkedAt)} 수신${ranking.sourceAt ? `, 원본 ${clock(ranking.sourceAt)}:${ranking.sourceAt.slice(12, 14)}` : ''}` : ''})\n${
          ranking?.items.length
            ? ranking.items
                .slice(0, 20)
                .map(
                  (item) =>
                    `${item.rank}. ${item.name}(${item.symbol}) ${signed(item.ratio)}${item.rankChange ? ` · 순위 변동 ${item.rankChange > 0 ? '+' : ''}${item.rankChange}` : ''}`,
                )
                .join('\n')
            : '- 아직 수신한 순위가 없습니다(키움 연결과 후보군 수집이 켜져 있어야 합니다).'
        }\n- 조회순위는 관심도이며 매수 신호가 아닙니다.`,
      )
    }
    if (plan.sections.has('candidates')) {
      labels.push('후보군')
      data.candidates = { day: state.candidateDay, items: state.candidates }
      const items = [...state.candidates].sort(
        (a, b) => (a.rank ?? 99) - (b.rank ?? 99) || a.bestRank - b.bestRank,
      )
      const peaks = this.sources.peaks?.() ?? {}
      parts.push(
        `## 오늘 후보군 (키움 실시간 종목조회순위 1~5위에 한 번이라도 든 종목, ${date(state.candidateDay)}, ${items.length}종목)\n${
          items.length
            ? items
                .map(
                  (item) =>
                    `- ${item.name}(${item.symbol}): ${item.rank ? `현재 ${item.rank}위` : '현재 5위 밖'} · 최고 ${item.bestRank}위 · ${item.hits}회 포착 · ${kst(item.firstSeenAt, false)}~${kst(item.lastSeenAt, false)}${peaks[item.symbol] ? ` · 3분 최고 거래대금(추정) ${peakText(peaks[item.symbol])}` : ''}`,
                )
                .join('\n')
            : '- 아직 없음'
        }`,
      )
    }
    const text = parts.length
      ? `<ats-context generated="${kst(generatedAt)} KST" mode="${mode}">\nATS 앱이 사용자 설정에 따라 자동으로 붙인 참고 자료입니다. 사용자의 질문이 아닙니다. 수치는 표시된 시각·지연 기준이며 주문용 실시간 호가가 아닙니다. 매매원칙이 있으면 모든 판단에서 최우선으로 지키세요.\n\n${parts.join('\n\n')}\n</ats-context>`
      : ''
    return { mode, text, labels, chars: text.length, generatedAt, data }
  }

  private globalText(global: GlobalMarketState) {
    return globalMarketText(global)
  }

  private stocksText(state: WatchState, plan: Plan) {
    const codes = state.stocks.map((stock) => stock.symbol)
    const quotes = new Map<string, StockQuote>()
    let quoteNote: string | undefined
    if (plan.quotes && codes.length) {
      for (let index = 0; index < codes.length; index += 200) {
        const result = this.sources.quotes(codes.slice(index, index + 200))
        if (!result?.enabled) quoteNote = '시세 캐시가 꺼져 있어 현재 시세가 없습니다.'
        else if (result.stale) quoteNote = '시세 캐시가 오래되었습니다(stale).'
        for (const quote of result?.data ?? []) quotes.set(quote.code, quote)
      }
    }
    const stats = plan.dailyStats ? this.sources.stats() : {}
    const peaks = plan.minutes !== 'off' ? (this.sources.peaks?.() ?? {}) : {}
    const rows: Record<string, unknown>[] = []
    // Ready stocks (cleared for trading) come first.
    const ordered = [
      ...state.stocks.filter((stock) => stock.tier === 'ready'),
      ...state.stocks.filter((stock) => stock.tier !== 'ready'),
    ]
    const readyCount = ordered.filter((stock) => stock.tier === 'ready').length
    const blocks = ordered.map((stock) => {
      const row: Record<string, unknown> = {
        symbol: stock.symbol,
        name: stock.name,
        tier: stock.tier,
      }
      const lines = [
        `### ${stock.name} (${stock.symbol}) · ${stock.tier === 'ready' ? '준비된 종목' : '관찰종목'}`,
      ]
      if (stock.tier === 'ready' && plan.sections.has('principles')) {
        row.rationaleVerdict = stock.rationale?.verdict ?? null
        lines.push(
          `- 오늘의 명분: ${stock.rationale?.verdict ?? '미작성'} (O로 저장해야 매수 가능, 알림은 별도)`,
        )
        row.buyLimits = stock.buyLimits ?? null
        lines.push(`- 당일 매수 조건: ${readyBuyDescription(stock.buyLimits)}`)
      }
      if (plan.comments) {
        row.comment = stock.comment
        lines.push(
          `- 내 코멘트: ${stock.comment.trim() ? stock.comment.trim().replace(/\n+/g, ' / ') : '(없음)'}`,
        )
      }
      const quote = quotes.get(stock.symbol)
      if (plan.quotes) {
        row.quote = quote ?? null
        lines.push(
          quote
            ? `- 현재 시세(네이버 캐시, 거래량·대금 ${quote.volumeBasis === 'KRX_NXT' ? '통합' : 'KRX'}): ${number(quote.price)}원 ${signed(quote.ratio)} · 거래량 ${number(quote.volume)}주 · 거래대금 ${won(quote.tradeValue)} · 시총 ${won(quote.marketCap)} · ${kst(quote.quoteAt)}`
            : `- 현재 시세: 없음${quoteNote ? ` (${quoteNote})` : ''}`,
        )
      }
      if (plan.dailyStats) {
        const item = stats[stock.symbol]
        row.dailyStats = item ?? null
        lines.push(this.statsLine(item, quote))
      }
      if (plan.minutes !== 'off') {
        const bars = this.sources.minutes(stock.symbol)
        const summary = summarizeMinutes(bars)
        // Listed bars use the configured size; the summary keeps 1-minute precision.
        const grouped =
          plan.minutes === 'summary' ? [] : aggregateMinuteBars(bars, plan.minuteSize, this.now())
        const shown =
          plan.minutes === 'recent30' ? grouped.slice(-30) : plan.minutes === 'all' ? grouped : []
        row.minutes = {
          summary: summary ?? null,
          ...(plan.minutes === 'summary' ? {} : { size: plan.minuteSize, bars: shown }),
        }
        const peak = peaks[stock.symbol]
        row.peak = peak ?? null
        if (peak)
          lines.push(`- 당일 3분봉 최고 거래대금(추정, 1분봉 거래량×평균가 합): ${peakText(peak)}`)
        lines.push(
          summary
            ? `- 당일 분봉 요약(1분봉 KRX+NXT 합성 ${summary.count}개 기준, ${clock(summary.first)}~${clock(summary.last)}${summary.forming ? ', 마지막 봉 형성 중' : ''}): 시가 ${number(summary.open)} · 고가 ${number(summary.high.price)}(${clock(summary.high.time)}) · 저가 ${number(summary.low.price)}(${clock(summary.low.time)}) · 현재 ${number(summary.close)} · 누적 ${number(summary.volume)}주 · 근사 VWAP ${number(summary.vwap)} · 5분 ${signed(summary.change5)} · 30분 ${signed(summary.change30)} · 최대 거래량 봉 ${clock(summary.busiest.time)} ${number(summary.busiest.volume)}주`
            : '- 당일 분봉: 아직 없음',
        )
        if (shown.length)
          lines.push(
            `  ${plan.minuteSize}분봉${plan.minutes === 'recent30' ? ` 최근 ${shown.length}개` : ` 당일 전체 ${shown.length}개`}(시각=봉 시작) 시가 고가 저가 종가 거래량\n${shown
              .map(
                (bar) =>
                  `  ${clock(bar.time)} ${bar.open} ${bar.high} ${bar.low} ${bar.close} ${bar.volume}${bar.complete ? '' : ' (형성 중)'}`,
              )
              .join('\n')}`,
          )
      }
      rows.push(row)
      return lines.join('\n')
    })
    return {
      rows,
      text: `## 관심종목 (${state.stocks.length}종목, 사용자가 직접 선택 · 준비된 종목 ${readyCount} · 관찰종목 ${state.stocks.length - readyCount})\n- 준비된 종목은 등록 후 당일 매수 조건을 별도로 확인하는 종목, 관찰종목은 지켜보는 종목입니다.\n${blocks.length ? blocks.join('\n\n') : '- 등록된 관심종목이 없습니다.'}`,
    }
  }

  private holdingsText(account: AccountSnapshot | undefined) {
    const lines = [
      `## 내 계좌 · 보유종목 (키움 ka01690 · 10초마다 갱신 · ${kst(account?.updated.holdings)} 기준)`,
    ]
    if (!account?.updated.holdings) {
      lines.push(`- 계좌 정보가 아직 없습니다${account?.idle ? ` (${account.idle})` : ''}.`)
      return lines.join('\n')
    }
    const summary = account.summary
    if (summary)
      lines.push(
        `- 추정자산 ${won(summary.assets)} · 예수금 ${won(summary.deposit)} · 총매입 ${won(summary.purchase)} · 총평가 ${won(summary.evaluation)} · 평가손익 ${number(summary.profit)}원(${signed(summary.returnRate)})`,
      )
    for (const item of account.holdings ?? [])
      lines.push(
        `- ${item.name}(${item.symbol}) ${number(item.quantity)}주 · 평균 ${number(item.average)} · 현재 ${number(item.price)} · 평가 ${won(item.value)} · 손익 ${number(item.profit)}원(${signed(item.returnRate)})${item.weight !== null ? ` · 비중 ${item.weight}%` : ''}`,
      )
    if (!account.holdings?.length) lines.push('- 보유종목 없음')
    if (account.errors.holdings)
      lines.push(`- 주의: 최근 갱신 실패(${account.errors.holdings}), 위는 마지막 성공 값입니다.`)
    return lines.join('\n')
  }

  private tradesText(account: AccountSnapshot | undefined) {
    const time = (value: string) =>
      /^\d{6}$/.test(value)
        ? `${value.slice(0, 2)}:${value.slice(2, 4)}:${value.slice(4, 6)}`
        : value
    const lines = [
      `## 오늘 매매 (키움 체결 ka10076·미체결 ka10075 · 10초마다 갱신 · 체결 ${kst(account?.updated.trades)}, 미체결 ${kst(account?.updated.openOrders)} 기준)`,
    ]
    if (!account?.updated.trades && !account?.updated.openOrders) {
      const reason = account?.idle ?? account?.priorSession
      lines.push(`- 매매 정보가 아직 없습니다${reason ? ` (${reason})` : ''}.`)
      return lines.join('\n')
    }
    if (account.priorSession) lines.push(`- 참고: ${account.priorSession}`)
    const trades = account.trades ?? []
    const totals = new Map<
      string,
      { name: string; buy: number; buyAmount: number; sell: number; sellAmount: number }
    >()
    for (const trade of trades) {
      const row = totals.get(trade.symbol) ?? {
        name: trade.name,
        buy: 0,
        buyAmount: 0,
        sell: 0,
        sellAmount: 0,
      }
      const amount = (trade.filledPrice ?? 0) * trade.filledQuantity
      if (trade.side === 'buy') {
        row.buy += trade.filledQuantity
        row.buyAmount += amount
      } else if (trade.side === 'sell') {
        row.sell += trade.filledQuantity
        row.sellAmount += amount
      }
      totals.set(trade.symbol, row)
    }
    for (const [symbol, row] of totals)
      lines.push(
        `- 합계 ${row.name}(${symbol}): 매수 ${number(row.buy)}주 ${won(row.buyAmount)} · 매도 ${number(row.sell)}주 ${won(row.sellAmount)}`,
      )
    for (const trade of trades.slice(-100))
      lines.push(
        `- 체결 ${time(trade.time)} ${trade.sideText || trade.side} ${trade.name}(${trade.symbol}) ${number(trade.filledQuantity)}주 @${number(trade.filledPrice)} (주문 ${number(trade.orderPrice)}×${number(trade.orderQuantity)}, ${trade.status}${trade.venue ? `, ${trade.venue}` : ''})`,
      )
    if (trades.length > 100) lines.push(`- … 이전 체결 ${trades.length - 100}건 생략`)
    if (!trades.length) lines.push('- 오늘 체결 없음')
    for (const order of account.openOrders ?? [])
      lines.push(
        `- 미체결 ${time(order.time)} ${order.sideText || order.side} ${order.name}(${order.symbol}) 잔량 ${number(order.remaining)}주 @${number(order.price)} (주문 ${number(order.quantity)}주, ${order.status}${order.venue ? `, ${order.venue}` : ''})`,
      )
    if (account.updated.openOrders && !account.openOrders?.length) lines.push('- 미체결 없음')
    for (const [part, label] of [
      ['trades', '체결'],
      ['openOrders', '미체결'],
    ] as const)
      if (account.errors[part])
        lines.push(
          `- 주의: ${label} 최근 갱신 실패(${account.errors[part]}), 마지막 성공 값입니다.`,
        )
    return lines.join('\n')
  }

  private statsLine(item: WatchDailyStats | undefined, quote?: StockQuote) {
    if (item?.state !== 'ready')
      return `- 일봉 기록: ${item?.state === 'empty' ? '일봉 없음' : item?.state === 'error' ? `계산 실패(${item.error})` : '일봉 준비 중'}`
    const price = quote?.price ?? item.today?.close ?? null
    const ath = item.allTimeHigh
    const volume = item.maxVolume3y
    const gain = item.maxGain3y
    return `- 일봉 기록(통합 KRX+NXT 합성 일봉, ${date(item.firstDate)}~${date(item.lastDate)}${item.includesToday ? ', 오늘 잠정 포함' : ''}, 수정주가 여부 미확인, ${kst(item.computedAt, false)} 계산): 역사적 최고가 ${ath ? `${number(ath.price)}원(${date(ath.date)}${price && ath.price ? `, 현재가 대비 ${signed((price / ath.price - 1) * 100)}` : ''})` : '—'} · 3년 최고 거래량 ${volume ? `${number(volume.volume)}주(${date(volume.date)}${item.today?.volume && volume.volume ? `, 오늘 ${((item.today.volume / volume.volume) * 100).toFixed(1)}% 수준` : ''})` : '—'} · 3년 최고 상승률 ${gain ? `${signed(gain.ratio)}(${date(gain.date)}, ${number(gain.previousClose)}→${number(gain.close)})` : '—'}`
  }
}
