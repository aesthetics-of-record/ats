import { useEffect, useState } from 'react'
import type { StockQuote } from '../../../shared/stock-cache'

/** Last quote seen per code across all hook instances, so a newly selected code shows at once. */
const lastKnown = new Map<string, StockQuote>()

/** Naver cache quotes for the listed codes, refreshed while the panel is open. */
export function useQuotes(symbols: string[]) {
  const [quotes, setQuotes] = useState<Record<string, StockQuote>>({})
  const key = [...new Set(symbols)].sort().join(',')
  useEffect(() => {
    if (!key) {
      setQuotes({})
      return
    }
    let active = true
    const codes = key.split(',')
    const load = async () => {
      const next: Record<string, StockQuote> = {}
      for (let index = 0; index < codes.length; index += 200) {
        const result = await window.desktop
          .getStockQuotes(codes.slice(index, index + 200))
          .catch(() => undefined)
        for (const quote of result?.data ?? []) {
          next[quote.code] = quote
          lastKnown.set(quote.code, quote)
        }
      }
      if (active) setQuotes(next)
    }
    void load()
    const timer = setInterval(() => void load(), 5000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [key])
  const result: Record<string, StockQuote> = {}
  for (const code of key ? key.split(',') : []) {
    const quote = quotes[code] ?? lastKnown.get(code)
    if (quote) result[code] = quote
  }
  return result
}
