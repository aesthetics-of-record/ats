import { useEffect, useState } from 'react'
import { type LiveMarketState, type LiveSelection, liveKey } from '../../../shared/realtime'
export function useLiveMarket(selection: LiveSelection | undefined, enabled: boolean) {
  const [state, setState] = useState<LiveMarketState>()
  const key = selection ? liveKey(selection) : ''
  const symbol = selection?.symbol
  const venue = selection?.venue
  useEffect(() => {
    setState(undefined)
    if (!enabled || !symbol || !venue) return
    let active = true
    let received = false
    const stop = window.desktop.onLiveMarket((next) => {
      if (active && next.key === key) {
        received = true
        setState(next)
      }
    })
    void window.desktop
      .subscribeMarket({ symbol, venue })
      .then((next) => {
        if (active && !received && next?.key === key) setState(next)
      })
      .catch(() => {
        if (active)
          setState({
            key,
            status: 'error',
            error: '실시간 연결을 시작하지 못했습니다.',
            trades: [],
            gap: false,
          })
      })
    return () => {
      active = false
      stop()
      void window.desktop.subscribeMarket(null).catch(() => {})
    }
  }, [key, symbol, venue, enabled])
  return state?.key === key ? state : undefined
}
