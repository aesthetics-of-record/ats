import { useEffect, useState } from 'react'
import type { GlobalMarketState, WatchMarketState } from '../../../shared/market-context'

function useRevisioned<T extends { revision: number }>(
  get: () => Promise<T>,
  subscribe: (listener: (state: T) => void) => () => void,
) {
  const [state, setState] = useState<T>()
  useEffect(() => {
    let active = true
    const receive = (next: T) => {
      if (active && next) setState((old) => (!old || next.revision >= old.revision ? next : old))
    }
    const unsubscribe = subscribe(receive)
    void get()
      .then(receive)
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [get, subscribe])
  return state
}

const getWatchMarket = () => window.desktop.getWatchMarket()
const onWatchMarket = (listener: (state: WatchMarketState) => void) =>
  window.desktop.onWatchMarket(listener)
const getGlobalMarket = () => window.desktop.getGlobalMarket()
const onGlobalMarket = (listener: (state: GlobalMarketState) => void) =>
  window.desktop.onGlobalMarket(listener)

/** Watchlist 1-minute collection status and daily records, pushed by the main process. */
export function useWatchMarket() {
  return useRevisioned(getWatchMarket, onWatchMarket)
}
/** World indices, futures and macro indicators refreshed every 5 seconds. */
export function useGlobalMarket() {
  return useRevisioned(getGlobalMarket, onGlobalMarket)
}
