import { type ApiOrder, parseApiOrder } from '../../resources/cli/api.mjs'
import { BrokerError } from './broker.ts'
import type { BuyLimit } from './trading-settings.ts'

export type { ApiOrder } from '../../resources/cli/api.mjs'

export interface StockOrder {
  requestId: string
  symbol: string
  side: 'buy' | 'sell'
  venue: 'KRX' | 'NXT' | 'SOR'
  price: string
  quantity: string
}
export interface OrderReceipt {
  status: 'accepted' | 'rejected' | 'unknown'
  orderNumber?: string
  message: string
  apiId?: string
  data?: Record<string, unknown>
  errorCode?: string
}
export function parseNativeOrder(value: unknown): ApiOrder {
  try {
    return parseApiOrder(value)
  } catch (error) {
    throw new BrokerError(
      'INVALID_INPUT',
      error instanceof Error ? error.message : '주문 입력을 확인하세요.',
    )
  }
}
export function parseStockOrder(value: unknown): StockOrder {
  const order = value as StockOrder | undefined
  if (
    !order ||
    typeof order.requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(order.requestId) ||
    typeof order.symbol !== 'string' ||
    !/^[A-Z0-9]{6}$/.test(order.symbol) ||
    !['buy', 'sell'].includes(order.side) ||
    !['KRX', 'NXT', 'SOR'].includes(order.venue) ||
    typeof order.price !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(order.price) ||
    typeof order.quantity !== 'string' ||
    !/^[1-9]\d{0,8}$/.test(order.quantity)
  )
    throw new Error('종목, 거래소, 주문 가격과 수량을 확인해 주세요.')
  return {
    requestId: order.requestId,
    symbol: order.symbol,
    side: order.side,
    venue: order.venue,
    price: order.price,
    quantity: order.quantity,
  }
}

export interface OrderChange {
  kind: 'modify' | 'cancel'
  requestId: string
  symbol: string
  venue: StockOrder['venue']
  originalOrderNumber: string
  quantity: string
  price?: string
}
export type TradeCommand = StockOrder | OrderChange
export interface OpenOrder {
  number: string
  symbol: string
  side: string
  price: string
  quantity: string
  remaining: string
  status: string
  time: string
  venue?: StockOrder['venue']
}
export interface FilledOrder {
  number: string
  side: string
  price: string
  quantity: string
  time: string
  status: string
}
export interface Position {
  quantity: string
  available: string
  average: string
  profit: string
  returnRate: string
  credit: string
}
export interface TradingState {
  symbol: string
  fetchedAt: string
  open?: OpenOrder[]
  fills?: FilledOrder[]
  positions?: Position[]
  /** Pyramiding per-order buy cap at fetch time. */
  buyLimit?: BuyLimit
  /** New orders of this symbol the trading rules block at fetch time, by side. */
  blocked?: Partial<Record<'buy' | 'sell', { code: string; message: string }>>
  errors: { open?: string; fills?: string; positions?: string }
}
export function parseTradeCommand(value: unknown): TradeCommand {
  if (!value || typeof value !== 'object' || !('kind' in value)) return parseStockOrder(value)
  const item = value as OrderChange
  // Reuse numeric and identifier validation; change orders carry no side.
  parseStockOrder({ ...item, side: 'buy', price: item.kind === 'cancel' ? '1' : item.price })
  if (
    !['modify', 'cancel'].includes(item.kind) ||
    typeof item.originalOrderNumber !== 'string' ||
    !/^\d{1,20}$/.test(item.originalOrderNumber)
  )
    throw new Error('원주문번호와 정정·취소 내용을 확인해 주세요.')
  return {
    kind: item.kind,
    requestId: item.requestId,
    symbol: item.symbol,
    venue: item.venue,
    originalOrderNumber: item.originalOrderNumber,
    quantity: item.quantity,
    ...(item.kind === 'modify' ? { price: item.price } : {}),
  }
}
export function orderVenue(row: Record<string, unknown>): StockOrder['venue'] | undefined {
  if (String(row.sor_yn).toUpperCase() === 'Y') return 'SOR'
  for (const value of [row.stex_tp_txt, row.stex_tp]) {
    const venue = String(value).toUpperCase()
    if (['1', 'KRX', '한국거래소'].includes(venue)) return 'KRX'
    if (['2', 'NXT', '넥스트트레이드'].includes(venue)) return 'NXT'
    if (['0', 'SOR', '통합'].includes(venue)) return 'SOR'
  }
  return undefined
}
export function normalizedSymbol(value: unknown) {
  const code = String(value ?? '').replace(/_(AL|NX)$/, '')
  return /^A[A-Z0-9]{6}$/.test(code) ? code.slice(1) : code
}
export function openOrders(rows: Record<string, unknown>[], symbol: string): OpenOrder[] {
  return rows
    .filter(
      (row) =>
        normalizedSymbol(row.stk_cd) === symbol &&
        /^\d+$/.test(String(row.oso_qty)) &&
        BigInt(String(row.oso_qty)) > 0n,
    )
    .map((row) => ({
      number: String(row.ord_no ?? ''),
      symbol,
      side: String(row.io_tp_nm ?? ''),
      price: String(row.ord_pric ?? ''),
      quantity: String(row.ord_qty ?? ''),
      remaining: BigInt(String(row.oso_qty)).toString(),
      status: String(row.ord_stt ?? ''),
      time: String(row.tm ?? ''),
      venue: orderVenue(row),
    }))
}
