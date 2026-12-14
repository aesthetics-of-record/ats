import type { StockOrder } from './orders.ts'
export interface LiveSelection {
  symbol: string
  venue: StockOrder['venue']
}
export interface MarketTrade {
  id: number
  time: string
  price: string
  quantity: string
  direction: 'buy' | 'sell' | 'neutral'
  exchange?: string
}
export interface LiveMarketState {
  key: string
  status: 'connecting' | 'connected' | 'reconnecting' | 'error' | 'idle'
  error?: string
  book?: Record<string, string>
  bookReceivedAt?: string
  trades: MarketTrade[]
  gap: boolean
}
export function liveKey(selection: LiveSelection) {
  return (
    selection.symbol + (selection.venue === 'SOR' ? '_AL' : selection.venue === 'NXT' ? '_NX' : '')
  )
}
export function parseLiveSelection(value: unknown): LiveSelection | null {
  if (value === null) return null
  const item = value as LiveSelection
  if (
    !item ||
    typeof item.symbol !== 'string' ||
    !/^[A-Z0-9]{6}$/.test(item.symbol) ||
    !['KRX', 'NXT', 'SOR'].includes(item.venue)
  )
    throw new Error('실시간 조회 종목을 확인해 주세요.')
  return { symbol: item.symbol, venue: item.venue }
}
export function decodeBook(values: Record<string, unknown>) {
  const book: Record<string, string> = {}
  const put = (name: string, fid: number) => {
    const raw = values[String(fid)]
    if (typeof raw === 'string' && /^[+-]?\d+$/.test(raw.trim())) book[name] = raw.trim()
  }
  put('bid_req_base_tm', 21)
  put('tot_sel_req', 121)
  put('tot_buy_req', 125)
  for (let level = 1; level <= 10; level++) {
    const ask = level === 1 ? 'sel_fpr' : `sel_${level}th_pre`
    const bid = level === 1 ? 'buy_fpr' : `buy_${level}th_pre`
    put(`${ask}_bid`, 40 + level)
    put(`${ask}_req`, 60 + level)
    put(`${bid}_bid`, 50 + level)
    put(`${bid}_req`, 70 + level)
  }
  return book
}
export function decodeTrade(values: Record<string, unknown>, id: number): MarketTrade | undefined {
  const price = String(values['10'] ?? '').trim()
  const size = String(values['15'] ?? '').trim()
  const time = String(values['20'] ?? '')
  if (!/^[+-]?\d+$/.test(price) || !/^[+-]?\d+$/.test(size) || !/^\d{6}$/.test(time)) return
  const quantity = size.replace(/^[+-]/, '')
  if (BigInt(quantity) === 0n || BigInt(price.replace(/^[+-]/, '')) === 0n) return
  return {
    id,
    time,
    price: price.replace(/^[+-]/, ''),
    quantity,
    direction: size.startsWith('+') ? 'buy' : size.startsWith('-') ? 'sell' : 'neutral',
    exchange: typeof values['9081'] === 'string' ? values['9081'] : undefined,
  }
}
