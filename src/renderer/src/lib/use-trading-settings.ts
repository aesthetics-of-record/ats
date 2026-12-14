import { useEffect, useState } from 'react'
import type { TradingSettings, TradingSettingsInput } from '../../../shared/trading-settings'

/** Strategy rules (pyramiding cap, order confirmation) shared by settings and the order book. */
export function useTradingSettings() {
  const [state, setState] = useState<TradingSettings>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    const receive = (next: TradingSettings) => {
      if (active) setState((old) => (!old || next.revision >= old.revision ? next : old))
    }
    const unsubscribe = window.desktop.onTradingSettings(receive)
    void window.desktop
      .getTradingSettings()
      .then(receive)
      .catch(() => setError('주문 조건을 불러오지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  async function save(value: TradingSettingsInput) {
    setError(undefined)
    try {
      setState(await window.desktop.setTradingSettings(value))
      return true
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : '주문 조건을 저장하지 못했습니다.',
      )
      return false
    }
  }
  return { state, error, save }
}
