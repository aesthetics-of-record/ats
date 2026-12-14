import { useEffect, useRef, useState } from 'react'
import type { BrokerQuery, BrokerResult, BrokerState } from '../../../shared/broker'
import type { WidgetState } from '../../../shared/widgets'

export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error|BrokerError): /, '')
    : '조회하지 못했습니다.'
}
export function useWidgetState() {
  const [state, setState] = useState<WidgetState>()
  useEffect(() => {
    let active = true
    const receive = (next: WidgetState) => {
      if (active)
        setState((previous) => (!previous || next.revision >= previous.revision ? next : previous))
    }
    const unsubscribe = window.desktop.onWidgetState(receive)
    void window.desktop
      .getWidgetState()
      .then(receive)
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return state
}
export function useConnection() {
  const [state, setState] = useState<BrokerState>()
  useEffect(() => {
    let active = true
    const receive = (next: BrokerState) => {
      if (active) setState(next)
    }
    const unsubscribe = window.desktop.onBrokerState(receive)
    void window.desktop
      .getBrokerState()
      .then(receive)
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return state
}
export function useMarketQuery(
  query: BrokerQuery | undefined,
  enabled: boolean,
  interval: number,
  paused: boolean,
) {
  const [storedResult, setResult] = useState<{ key: string; value: BrokerResult }>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const refresh = useRef<() => void>(() => {})
  const key = query ? JSON.stringify(query) : ''
  useEffect(() => {
    let active = true
    let running = false
    let failed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setResult(undefined)
    setError(undefined)
    setLoading(false)
    if (!key || !enabled) return
    async function load(manual = false) {
      if (!active || running || (document.hidden && !manual)) return
      running = true
      setLoading(true)
      try {
        const next = await window.desktop.queryBroker(JSON.parse(key) as BrokerQuery)
        if (active) {
          setResult({ key, value: next })
          setError(undefined)
          failed = false
        }
      } catch (cause) {
        if (active) {
          setError(errorText(cause))
          failed = true
        }
      } finally {
        running = false
        if (active) setLoading(false)
      }
    }
    async function tick() {
      await load()
      if (active && !paused)
        timer = setTimeout(() => void tick(), failed ? Math.max(interval, 30_000) : interval)
    }
    const visible = () => {
      if (!document.hidden && !paused) void load()
    }
    refresh.current = () => {
      void load(true)
    }
    document.addEventListener('visibilitychange', visible)
    void tick()
    return () => {
      active = false
      clearTimeout(timer)
      refresh.current = () => {}
      document.removeEventListener('visibilitychange', visible)
    }
  }, [key, enabled, interval, paused])
  return {
    result: storedResult?.key === key ? storedResult.value : undefined,
    error,
    loading,
    refresh: () => refresh.current(),
  }
}
