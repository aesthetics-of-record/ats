import { useEffect, useState } from 'react'
import type { DailyBar, HistorySeries } from '../../../shared/daily-bars'

/** Today's open/high/low/close of one code by series (KRX, NXT, KRX_NXT) from the stored quotes. */
export function useTodayBars(code: string) {
  const [bars, setBars] = useState<Partial<Record<HistorySeries, DailyBar>>>({})
  useEffect(() => {
    let active = true
    setBars({})
    const load = async () => {
      const result = await window.desktop
        .getDailyBars({ kind: 'today', code })
        .catch(() => undefined)
      if (!active || !result) return
      const next: Partial<Record<HistorySeries, DailyBar>> = {}
      for (const row of result.data) if (row.code === code) next[row.series as HistorySeries] = row
      setBars(next)
    }
    void load()
    const timer = setInterval(() => void load(), 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [code])
  return bars
}
