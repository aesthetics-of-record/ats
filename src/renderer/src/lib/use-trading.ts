import { useCallback, useEffect, useRef, useState } from 'react'
import type { TradingState } from '../../../shared/orders'

export function useTrading(symbol: string, enabled: boolean, revision: number) {
  const [data, setData] = useState<TradingState>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => {
    let active = true
    let running = false
    let requested = false
    let timer: ReturnType<typeof setTimeout>
    setData(undefined)
    setError(undefined)
    if (!enabled) return
    async function load() {
      if (!active) return
      if (running) {
        requested = true
        return
      }
      running = true
      setLoading(true)
      try {
        const next = await window.desktop.getTradingState(symbol)
        if (active) {
          setData(next)
          setError(undefined)
        }
      } catch {
        if (active) setError('주문·잔고를 조회하지 못했습니다. 다시 조회해 주세요.')
      } finally {
        running = false
        if (active) setLoading(false)
        if (active && requested) {
          requested = false
          void load()
        }
      }
    }
    async function tick() {
      if (!document.hidden) await load()
      if (active) timer = setTimeout(() => void tick(), 10_000)
    }
    const visible = () => {
      if (!document.hidden) void load()
    }
    refreshRef.current = () => void load()
    document.addEventListener('visibilitychange', visible)
    void tick()
    return () => {
      active = false
      clearTimeout(timer)
      refreshRef.current = () => {}
      document.removeEventListener('visibilitychange', visible)
    }
  }, [symbol, enabled])
  useEffect(() => {
    if (revision > 0) refreshRef.current()
  }, [revision])
  const refresh = useCallback(() => refreshRef.current(), [])
  return { data: data?.symbol === symbol ? data : undefined, error, loading, refresh }
}
