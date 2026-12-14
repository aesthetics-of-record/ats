import { useEffect, useState } from 'react'
import { latestKrxVi, type ViEvent, viAuctionPrice } from './market-format'

/** Auction prices that ended a VI, by day:symbol:release; they never change once known. */
const auctions = new Map<string, number>()

function kstNow() {
  const stamp = new Date(Date.now() + 9 * 3_600_000).toISOString().replace(/\D/g, '')
  return { day: stamp.slice(0, 8), time: stamp.slice(8, 14) }
}

const VI_BODY = {
  mrkt_tp: '000',
  bf_mkrt_tp: '0',
  motn_tp: '0',
  skip_stk: '000000000',
  trde_qty_tp: '0',
  min_trde_qty: '0',
  max_trde_qty: '0',
  trde_prica_tp: '0',
  min_trde_prica: '0',
  max_trde_prica: '0',
  motn_drc: '0',
  stex_tp: '1',
}

/**
 * Today's latest KRX VI of one stock (ka10054, every 20 s while enabled) and, once it has ended,
 * the price of its closing auction (ka10080, read once) — the new static VI reference.
 */
export function useVi(symbol: string, enabled: boolean) {
  const [state, setState] = useState<{ symbol: string; vi?: ViEvent; auction?: number }>()
  useEffect(() => {
    if (!enabled || !/^\d{6}$/.test(symbol)) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      if (document.hidden) return
      const result = await window.desktop
        .queryBroker({
          type: 'api-call',
          apiId: 'ka10054',
          body: { ...VI_BODY, stk_cd: symbol },
          all: false,
        })
        .catch(() => undefined)
      if (!active || !result) return
      const vi = latestKrxVi(result.data, symbol)
      const now = kstNow()
      let auction: number | undefined
      if (vi?.release && vi.time <= now.time && vi.release <= now.time) {
        const key = `${now.day}:${symbol}:${vi.release}`
        auction = auctions.get(key)
        if (auction === undefined) {
          const chart = await window.desktop
            .queryBroker({
              type: 'api-call',
              apiId: 'ka10080',
              body: { stk_cd: symbol, tic_scope: '1', upd_stkpc_tp: '0' },
              all: false,
            })
            .catch(() => undefined)
          auction = chart ? viAuctionPrice(chart.data, now.day, vi.release) : undefined
          if (auction) auctions.set(key, auction)
        }
      }
      if (active) setState({ symbol, vi, auction })
    }
    const tick = async () => {
      await load()
      if (active) timer = setTimeout(() => void tick(), 20_000)
    }
    void tick()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [symbol, enabled])
  return state?.symbol === symbol ? state : undefined
}
