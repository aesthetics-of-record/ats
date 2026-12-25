/** Kiwoom account snapshot refreshed every 10 seconds for AI context. */

export interface AccountSummary {
  /** 추정자산 */
  assets: number | null
  /** 예수금 */
  deposit: number | null
  purchase: number | null
  evaluation: number | null
  profit: number | null
  /** Percent. */
  returnRate: number | null
}
export interface AccountHolding {
  symbol: string
  name: string
  quantity: number
  average: number | null
  price: number | null
  value: number | null
  profit: number | null
  returnRate: number | null
  /** Share of evaluation, percent. */
  weight: number | null
}
export type TradeSide = 'buy' | 'sell' | 'other'
export interface AccountTrade {
  orderNumber: string
  symbol: string
  name: string
  side: TradeSide
  sideText: string
  orderPrice: number | null
  orderQuantity: number | null
  filledPrice: number | null
  filledQuantity: number
  remaining: number | null
  status: string
  time: string
  venue: string
  fee: number | null
  tax: number | null
}
export interface AccountOrder {
  orderNumber: string
  symbol: string
  name: string
  side: TradeSide
  sideText: string
  price: number | null
  quantity: number | null
  remaining: number
  status: string
  time: string
  venue: string
}
export interface AccountSnapshot {
  /** KST trading day of the trades and orders. */
  day: string
  summary?: AccountSummary
  holdings?: AccountHolding[]
  trades?: AccountTrade[]
  openOrders?: AccountOrder[]
  /** Time each part was last refreshed successfully. */
  updated: { holdings?: string; trades?: string; openOrders?: string }
  errors: { holdings?: string; trades?: string; openOrders?: string }
  /** Why collection is idle (no broker connection, etc.). */
  idle?: string
  /** Why the listed trades or orders were left out: they can't be confirmed as today's. */
  priorSession?: string
  /** Order keys Kiwoom last listed on `day`, whichever session they belong to. */
  listed?: string[]
  /** Order keys listed on an earlier day: seen again, they can't be this day's. */
  previous?: string[]
}

/** Kiwoom numeric strings: signed, zero-padded, possibly with commas. */
export function kiwoomNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim().replaceAll(',', '')
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null
  return Number(text)
}
export function kiwoomCode(value: unknown) {
  const code = String(value ?? '').replace(/_(AL|NX)$/, '')
  return /^A[A-Z0-9]{6}$/.test(code) ? code.slice(1) : code
}
export function tradeSide(text: string): TradeSide {
  return text.includes('매수') ? 'buy' : text.includes('매도') ? 'sell' : 'other'
}
const text = (value: unknown) => String(value ?? '').trim()

/** ka01690 response → account summary and holdings. */
export function parseBalance(data: Record<string, unknown>) {
  const rows = Array.isArray(data.day_bal_rt) ? (data.day_bal_rt as Record<string, unknown>[]) : []
  const summary: AccountSummary = {
    assets: kiwoomNumber(data.day_stk_asst),
    deposit: kiwoomNumber(data.dbst_bal),
    purchase: kiwoomNumber(data.tot_buy_amt),
    evaluation: kiwoomNumber(data.tot_evlt_amt),
    profit: kiwoomNumber(data.tot_evltv_prft),
    returnRate: kiwoomNumber(data.tot_prft_rt),
  }
  const holdings: AccountHolding[] = rows
    .map((row) => ({
      symbol: kiwoomCode(row.stk_cd),
      name: text(row.stk_nm) || kiwoomCode(row.stk_cd),
      quantity: kiwoomNumber(row.rmnd_qty) ?? 0,
      average: kiwoomNumber(row.buy_uv),
      price: kiwoomNumber(row.cur_prc) === null ? null : Math.abs(kiwoomNumber(row.cur_prc) ?? 0),
      value: kiwoomNumber(row.evlt_amt),
      profit: kiwoomNumber(row.evltv_prft),
      returnRate: kiwoomNumber(row.prft_rt),
      weight: kiwoomNumber(row.evlt_wght),
    }))
    .filter((row) => /^[A-Z0-9]{6}$/.test(row.symbol) && row.quantity > 0)
  return { summary, holdings }
}

/** ka10076 rows → today's executed orders (cntr_qty > 0). */
export function parseTrades(rows: Record<string, unknown>[]): AccountTrade[] {
  return rows
    .map((row) => {
      const sideText = text(row.io_tp_nm)
      return {
        orderNumber: text(row.ord_no),
        symbol: kiwoomCode(row.stk_cd),
        name: text(row.stk_nm) || kiwoomCode(row.stk_cd),
        side: tradeSide(sideText),
        sideText: sideText.replace(/^[+-]/, ''),
        orderPrice: kiwoomNumber(row.ord_pric),
        orderQuantity: kiwoomNumber(row.ord_qty),
        filledPrice: kiwoomNumber(row.cntr_pric),
        filledQuantity: kiwoomNumber(row.cntr_qty) ?? 0,
        remaining: kiwoomNumber(row.oso_qty),
        status: text(row.ord_stt),
        time: text(row.ord_tm),
        venue: text(row.stex_tp_txt) || text(row.stex_tp),
        fee: kiwoomNumber(row.tdy_trde_cmsn),
        tax: kiwoomNumber(row.tdy_trde_tax),
      }
    })
    .filter((row) => /^[A-Z0-9]{6}$/.test(row.symbol) && row.filledQuantity > 0)
    .sort((a, b) => a.time.localeCompare(b.time))
}

/** ka10075 rows → open orders with remaining quantity. */
export function parseOpenOrders(rows: Record<string, unknown>[]): AccountOrder[] {
  return rows
    .map((row) => {
      const sideText = text(row.io_tp_nm)
      return {
        orderNumber: text(row.ord_no),
        symbol: kiwoomCode(row.stk_cd),
        name: text(row.stk_nm) || kiwoomCode(row.stk_cd),
        side: tradeSide(sideText),
        sideText: sideText.replace(/^[+-]/, ''),
        price: kiwoomNumber(row.ord_pric),
        quantity: kiwoomNumber(row.ord_qty),
        remaining: kiwoomNumber(row.oso_qty) ?? 0,
        status: text(row.ord_stt),
        time: text(row.tm),
        venue: text(row.stex_tp_txt) || text(row.stex_tp),
      }
    })
    .filter((row) => /^[A-Z0-9]{6}$/.test(row.symbol) && row.remaining > 0)
    .sort((a, b) => a.time.localeCompare(b.time))
}
